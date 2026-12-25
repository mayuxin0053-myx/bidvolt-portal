"""官网同款墨绿风「UKey 与企业结算」精简合一配置窗 + 本机环回桥接服务（v1.1.3）。

严格遵循安全与架构边界：
1. 仅监听 127.0.0.1:58910（绝不绑定 0.0.0.0），仅使用 Python 标准库；
2. 收紧来源白名单：拒绝 `*`、`null`、陌生浏览器 Origin（返回 403 ORIGIN_DENIED），校验 Host；
   正确处理 OPTIONS 预检、`Vary`、`Access-Control-Allow-Headers: Content-Type, X-BidVolt-Bridge, X-Filename`
   及合法请求带 `Access-Control-Request-Private-Network: true` 时回 `Access-Control-Allow-Private-Network: true`；
   全部响应带 `Cache-Control: no-store`；
3. 完整保留 v1.0.9 全部接口（/status、/status?contact=1、/health、/tasks、/tasks/{id}、/extract-local、
   /open-settings、/open-folder、/signing/check、/signing/ensure）与 1.0.8 安全目录校验；
4. 新增工作台登录与后台静默送标回环接口（均强制校验 `X-BidVolt-Bridge: 1` 及 P/W 分权）：
   - GET  /portal/credit-code       (P，仅限受信官网 Origin + X-BidVolt-Bridge: 1，返回经 GB 32100 校验的完整 18 位信用代码)
   - GET  /workbench/session        (P/W)
   - POST /workbench/login          (P)
   - POST /workbench/refresh-origin (P)
   - POST /workbench/session/sync   (W，校验 Origin == body.workbench_url)
   - POST /workbench/logout         (P/W)
   - POST /workbench/sso-ticket     (P)
   - POST /workbench/send-bid       (P)
   - GET  /workbench/send-bid/{id}  (P)
   - POST /archives/cleanup         (P)
5. 设置窗内置「清理原包缓存」入口，方便用户手动清理已归档原包。
"""
from __future__ import annotations

import json
import logging
import os
import sys
import tempfile
import threading
import tkinter as tk
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from typing import Any, Callable
from urllib.parse import unquote, urlparse

import tomlkit
from PIL import Image, ImageDraw, ImageTk

import app_config
import carbon_ui as ui
from local_tasks import ArchiveValidationError, LocalDownloadManager
from signing_precheck import SigningPrecheck
from workbench_bridge import (
    SendBidManager,
    WorkbenchBridgeError,
    WorkbenchSessionManager,
    is_trusted_portal_origin,
    is_trusted_workbench_origin,
)

logger = logging.getLogger(__name__)

PORTAL_BRIDGE_HOST = "127.0.0.1"
PORTAL_BRIDGE_PORT = int(os.environ.get("BIDBOT_BRIDGE_PORT", "58910") or "58910")



def resolve_config_file() -> Path:
    """动态解析当前 APPDATA 对应的 config.toml，便于运行时与隔离测试一致读取。"""
    return app_config.user_data_dir() / "config.toml"


def load_portal_config() -> dict[str, Any]:
    """从当前用户数据目录读取完整平坦配置（不存在时回退默认）。"""
    cfg_path = resolve_config_file()
    if not cfg_path.exists():
        return app_config._toml_to_flat({})
    try:
        doc = tomlkit.parse(cfg_path.read_text(encoding="utf-8"))
        return app_config._toml_to_flat(doc)
    except Exception:
        return app_config._toml_to_flat({})


def is_portal_configured(cfg: dict[str, Any]) -> bool:
    """判断是否已完成官网要求的核心 6 项必填配置。"""
    credit_code = (
        str(cfg.get("ecp_username") or "").strip()
        or str(cfg.get("enterprise_credit_code") or "").strip()
    )
    required = [
        credit_code,
        str(cfg.get("ecp_password") or "").strip(),
        str(cfg.get("ukey_pin") or "").strip(),
        str(cfg.get("enterprise_name") or "").strip(),
        str(cfg.get("settlement_user_name") or "").strip(),
        str(cfg.get("settlement_mobile") or "").strip(),
    ]
    return all(bool(v) for v in required)


_USCC_ALPHABET = "0123456789ABCDEFGHJKLMNPQRTUWXY"


def normalize_valid_credit_code(raw: Any) -> str | None:
    """规范化（去空白转大写）并严格校验 18 位 GB 32100 统一社会信用代码（含末位校验码）。"""
    if not isinstance(raw, str):
        return None
    code = "".join(raw.split()).upper()
    if (
        len(code) != 18
        or code[0] not in "123456789ANY"
        or not (code[1:8].isascii() and code[1:8].isdigit())
        or any(c not in _USCC_ALPHABET for c in code)
    ):
        return None
    total = sum(_USCC_ALPHABET.index(c) * pow(3, i, 31) for i, c in enumerate(code[:17]))
    if code[-1] != _USCC_ALPHABET[-total % 31]:
        return None
    return code


def mask_credit_code(code: str) -> str:
    """对统一社会信用代码做脱敏展示，避免明文外泄。"""
    clean = "".join(str(code or "").split()).upper()
    if not clean:
        return ""
    if len(clean) <= 6:
        return clean[:2] + "*" * max(1, len(clean) - 2)
    return f"{clean[:6]}{'*' * (len(clean) - 10)}{clean[-4:]}"


def build_sanitized_status(
    cfg: dict[str, Any] | None = None,
    *,
    version: str | None = None,
    task_manager: Any | None = None,
) -> dict[str, Any]:
    """构造严格脱敏的本机运行状态 JSON（绝不包含密码、PIN 或任何密钥/helper_token）。"""
    data = cfg if cfg is not None else load_portal_config()
    enterprise_name = str(data.get("enterprise_name") or "").strip()
    user_name = str(data.get("settlement_user_name") or "").strip()
    credit_code = (
        str(data.get("ecp_username") or "").strip()
        or str(data.get("enterprise_credit_code") or "").strip()
    )
    configured = is_portal_configured(data)
    effective_download_dir = app_config.configured_download_dir(data)
    active_count = 0
    completed_count = 0
    if task_manager is not None:
        try:
            active_count, completed_count = task_manager.get_counts()
        except Exception:
            active_count, completed_count = 0, 0
    return {
        "ok": True,
        "running": True,
        "version": version or app_config.APP_VERSION,
        "capabilities": {
            "multi_lot_download": True,
            "multi_lot_send_bid": True,
            "send_bid_dedupe_hint": True,
            "portal_credit_code": True,
        },
        "configured": configured,
        "local_ready": configured,
        "enterprise_name": enterprise_name,
        "user_name": user_name,
        "display_name": enterprise_name or user_name,
        "credit_code_masked": mask_credit_code(credit_code),
        "download_dir": effective_download_dir,
        "default_download_dir": str(app_config.default_download_dir()),
        "workbench_url": str(data.get("workbench_url") or ""),
        "active_task_count": active_count,
        "completed_task_count": completed_count,
    }


def save_portal_settings_to_disk(form_values: dict[str, Any]) -> dict[str, Any]:
    """将精简合一配置窗字段（含标书保存路径）原子写回 config.toml，原样保留其余工程配置。"""
    cfg = load_portal_config()

    credit_code = str(form_values.get("credit_code") or "").strip()
    cfg["ecp_username"] = credit_code
    cfg["enterprise_credit_code"] = credit_code
    cfg["ecp_password"] = str(form_values.get("ecp_password") or "").strip()
    cfg["ukey_pin"] = str(form_values.get("ukey_pin") or "").strip()

    cfg["enterprise_name"] = str(form_values.get("enterprise_name") or "").strip()
    cfg["settlement_user_name"] = str(form_values.get("user_name") or "").strip()
    cfg["settlement_email"] = str(form_values.get("email") or "").strip()
    cfg["settlement_mobile"] = str(form_values.get("mobile") or "").strip()
    cfg["settlement_tel"] = str(form_values.get("tel") or "").strip()
    cfg["settlement_org_addr"] = str(form_values.get("org_addr") or "").strip()
    cfg["settlement_zip"] = str(form_values.get("zip") or "").strip()

    if form_values.get("download_dir_selected"):
        cfg["download_dir_mode"] = "custom"
    app_config.prepare_download_setting(cfg, form_values.get("download_dir", cfg.get("download_dir", "")))

    if not cfg.get("page_click_delay_sec"):
        cfg["page_click_delay_sec"] = 1.0
    if not str(cfg.get("ecp_headless") or "").strip():
        cfg["ecp_headless"] = "true"

    cfg_path = resolve_config_file()
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    if cfg_path.exists():
        try:
            doc = tomlkit.parse(cfg_path.read_text(encoding="utf-8"))
        except Exception:
            doc = tomlkit.document()
    else:
        doc = tomlkit.document()

    app_config._apply_flat_to_toml(doc, cfg)
    serialized = tomlkit.dumps(doc)

    fd, tmp_name = tempfile.mkstemp(prefix=".config_", suffix=".tmp", dir=str(cfg_path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(serialized)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, cfg_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise

    return cfg


def register_bidbot_url_protocol() -> bool:
    """在当前用户 HKCU 注册 bidbot:// 协议（无需管理员权限），支持网页尝试拉起桌面端。"""
    if sys.platform != "win32":
        return False
    try:
        import winreg

        if getattr(sys, "frozen", False):
            cmd = f'"{sys.executable}" "%1"'
        else:
            script = Path(__file__).resolve().parent / "desktop_app.py"
            py_exe = Path(sys.executable)
            pyw = py_exe.with_name("pythonw.exe")
            launcher = str(pyw if pyw.exists() else py_exe)
            cmd = f'"{launcher}" "{script}" "%1"'

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\bidbot") as root_key:
            winreg.SetValueEx(root_key, "", 0, winreg.REG_SZ, "URL:BidVolt BidBot Protocol")
            winreg.SetValueEx(root_key, "URL Protocol", 0, winreg.REG_SZ, "")
        with winreg.CreateKey(
            winreg.HKEY_CURRENT_USER, r"Software\Classes\bidbot\shell\open\command"
        ) as cmd_key:
            winreg.SetValueEx(cmd_key, "", 0, winreg.REG_SZ, cmd)
        return True
    except Exception as e:
        logger.debug("注册 bidbot:// 协议跳过: %s", e)
        return False


def is_bridge_alive(
    host: str = PORTAL_BRIDGE_HOST,
    port: int = PORTAL_BRIDGE_PORT,
    timeout: float = 1.2,
) -> bool:
    """探测本机环回桥接服务是否已在监听且健康。"""
    url = f"http://{host}:{port}/health"
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=timeout) as resp:
            if resp.status == 200:
                payload = json.loads(resp.read().decode("utf-8"))
                return bool(payload.get("ok"))
    except Exception:
        return False
    return False


def try_wake_existing_instance(
    host: str = PORTAL_BRIDGE_HOST,
    port: int = PORTAL_BRIDGE_PORT,
    timeout: float = 1.5,
) -> bool:
    """若已有运行中的 bidbot 实例，则通过环回 POST /open-settings 唤起其配置窗。"""
    url = f"http://{host}:{port}/open-settings"
    req = urllib.request.Request(url, data=b"{}", method="POST")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=timeout) as resp:
            if resp.status == 200:
                payload = json.loads(resp.read().decode("utf-8"))
                return bool(payload.get("ok"))
    except Exception:
        return False
    return False


class PortalBridgeServer:
    """仅监听 127.0.0.1:58910 的守护线程 HTTP 服务。"""

    def __init__(
        self,
        on_open_settings: Callable[[], None],
        *,
        host: str = PORTAL_BRIDGE_HOST,
        port: int = PORTAL_BRIDGE_PORT,
        status_provider: Callable[[], dict[str, Any]] | None = None,
        task_manager: LocalDownloadManager | None = None,
        folder_opener: Callable[[Path], None] | None = None,
        workbench_session: WorkbenchSessionManager | None = None,
        send_bid_manager: SendBidManager | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self._on_open_settings = on_open_settings
        self._task_manager = task_manager
        self._folder_opener = folder_opener
        self._status_provider = status_provider
        self._signing = SigningPrecheck()
        self._wb_session = workbench_session or WorkbenchSessionManager()
        self._send_bid = (
            send_bid_manager
            if send_bid_manager is not None
            else (SendBidManager(self._wb_session, task_manager) if task_manager is not None else None)
        )
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def workbench_session(self) -> WorkbenchSessionManager:
        return self._wb_session

    def start(self) -> bool:
        if self._httpd is not None:
            return True

        bridge = self

        class _Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:
                # 严禁将请求体、密码、票据或令牌输出到日志
                return

            def _single_header(self, name: str) -> str | None:
                vals = self.headers.get_all(name)
                if not vals:
                    return None
                if len(vals) != 1:
                    return None
                return vals[0].strip()

            def _valid_host(self) -> bool:
                hosts = self.headers.get_all("Host")
                if not hosts or len(hosts) != 1:
                    return False
                h = hosts[0].strip().lower()
                return h in (f"127.0.0.1:{bridge.port}", f"localhost:{bridge.port}")

            def _origin_role(self) -> tuple[str | None, str]:
                """返回 (origin_str_or_None, role: 'none'|'portal'|'workbench'|'denied')。"""
                origins = self.headers.get_all("Origin")
                if not origins:
                    return None, "none"
                if len(origins) != 1:
                    return None, "denied"
                origin = origins[0].strip()
                if not origin or origin in ("*", "null"):
                    return origin, "denied"
                if is_trusted_portal_origin(origin):
                    return origin, "portal"
                active_wb = bridge._wb_session.get_active_workbench_url()
                if is_trusted_workbench_origin(origin, active_wb):
                    return origin, "workbench"
                return origin, "denied"

            def _has_bridge_header(self) -> bool:
                return self._single_header("X-BidVolt-Bridge") == "1"

            def _send_cors_and_security_headers(
                self,
                *,
                allow_origin: str | None = None,
                is_preflight: bool = False,
            ) -> None:
                if allow_origin:
                    self.send_header("Access-Control-Allow-Origin", allow_origin)
                    if is_preflight:
                        self.send_header(
                            "Vary",
                            "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
                        )
                        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                        self.send_header(
                            "Access-Control-Allow-Headers",
                            "Content-Type, X-BidVolt-Bridge, X-Filename",
                        )
                        if (self.headers.get("Access-Control-Request-Private-Network") or "").strip().lower() == "true":
                            self.send_header("Access-Control-Allow-Private-Network", "true")
                    else:
                        self.send_header("Vary", "Origin")
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")

            def _send_json(
                self,
                status_code: int,
                payload: dict[str, Any],
                *,
                allow_origin: str | None = None,
            ) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status_code)
                self._send_cors_and_security_headers(allow_origin=allow_origin, is_preflight=False)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _drain_small_body(self) -> None:
                self.close_connection = True
                try:
                    length = int(self.headers.get("Content-Length") or 0)
                    if 0 < length <= 16384 and not self.headers.get("Transfer-Encoding"):
                        self.connection.settimeout(0.2)
                        self.rfile.read(length)
                except (ValueError, OSError):
                    pass

            def _reject_denied(
                self,
                status: int = 403,
                code: str = "ORIGIN_DENIED",
                message: str = "来源不被允许",
            ) -> None:
                self._drain_small_body()
                self._send_json(status, {"ok": False, "code": code, "message": message, "error": message}, allow_origin=None)

            def _folder_error(self, exc: app_config.FolderError, allow_origin: str | None) -> None:
                self._send_json(exc.status, {"ok": False, "code": exc.code, "error": str(exc)}, allow_origin=allow_origin)

            def _read_json_body(self) -> dict[str, Any]:
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                except ValueError:
                    length = 0
                if length <= 0:
                    return {}
                raw = self.rfile.read(min(length, 262144))
                if not raw:
                    return {}
                parsed = json.loads(raw.decode("utf-8"))
                if not isinstance(parsed, dict):
                    raise ValueError("请求体必须为 JSON 对象")
                return parsed

            def _check_route_origin(
                self,
                path: str,
                method: str,
                *,
                require_origin: bool = False,
                allow_roles: tuple[str, ...] = ("portal",),
                require_bridge_header: bool = False,
            ) -> tuple[bool, str | None, str]:
                if not self._valid_host():
                    self._reject_denied(403, "ORIGIN_DENIED", "非法 Host 请求头")
                    return False, None, "denied"
                origin, role = self._origin_role()
                if role == "denied":
                    self._reject_denied(403, "ORIGIN_DENIED", "拒绝未授权的浏览器来源")
                    return False, None, "denied"
                if role == "none":
                    if require_origin:
                        self._reject_denied(403, "ORIGIN_DENIED", "缺少受信来源 Origin")
                        return False, None, "none"
                    if require_bridge_header and not self._has_bridge_header():
                        self._reject_denied(403, "ORIGIN_DENIED", "缺少必要桥接请求头")
                        return False, None, "none"
                    return True, None, "none"
                if role not in allow_roles:
                    self._reject_denied(403, "ORIGIN_DENIED", "当前来源无权访问该接口")
                    return False, None, role
                if require_bridge_header and not self._has_bridge_header():
                    self._reject_denied(403, "ORIGIN_DENIED", "缺少 X-BidVolt-Bridge: 1 请求头")
                    return False, None, role
                return True, origin, role

            def _route_path(self) -> str:
                path = urlparse(self.path).path.rstrip("/") or "/"
                if path in (
                    "/api/status",
                    "/api/tasks",
                    "/api/workbench/send-bid",
                    "/api/portal/credit-code",
                ) or path.startswith(
                    ("/api/tasks/", "/api/workbench/send-bid/")
                ):
                    return path.removeprefix("/api")
                return path

            def do_OPTIONS(self) -> None:
                if not self._valid_host():
                    self._reject_denied(403, "ORIGIN_DENIED", "非法 Host")
                    return
                origin, role = self._origin_role()
                if role not in ("portal", "workbench") or not origin:
                    self._reject_denied(403, "ORIGIN_DENIED", "拒绝未授权预检来源")
                    return

                path = self._route_path()
                req_method = (self.headers.get("Access-Control-Request-Method") or "").strip().upper()
                if path.startswith("/signing/"):
                    if role != "portal" or req_method != "POST":
                        self._reject_denied(403, "ORIGIN_DENIED", "签章预检不被允许")
                        return
                elif path == "/portal/credit-code":
                    if (
                        role != "portal"
                        or req_method != "GET"
                        or self.path not in ("/portal/credit-code", "/api/portal/credit-code")
                    ):
                        self._reject_denied(403, "ORIGIN_DENIED", "仅允许受信官网读取企业信用代码")
                        return
                elif path == "/workbench/session/sync":
                    if role != "workbench" or req_method != "POST":
                        self._reject_denied(403, "ORIGIN_DENIED", "仅允许受信工作台同步会话")
                        return
                elif path == "/workbench/refresh-origin":
                    if role != "portal" or req_method != "POST":
                        self._reject_denied(403, "ORIGIN_DENIED", "仅允许受信官网更新工作站地址")
                        return
                elif path in ("/workbench/login", "/workbench/sso-ticket", "/workbench/send-bid") or path.startswith("/workbench/send-bid/"):
                    if role != "portal":
                        self._reject_denied(403, "ORIGIN_DENIED", "仅允许受信官网调用该接口")
                        return

                self.send_response(204)
                self._send_cors_and_security_headers(allow_origin=origin, is_preflight=True)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self) -> None:
                path = self._route_path()

                # ── 1) 状态与健康检查（保留非浏览器本地访问，浏览器调用严格校验受信来源） ──
                if path in ("/status", "/health"):
                    ok, allow_origin, role = self._check_route_origin(
                        path, "GET", require_origin=False, allow_roles=("portal", "workbench")
                    )
                    if not ok:
                        return
                    try:
                        if bridge._status_provider is not None:
                            status = bridge._status_provider()
                        else:
                            cfg = load_portal_config()
                            status = build_sanitized_status(cfg, task_manager=bridge._task_manager)
                            if self.path == "/status?contact=1" and role == "portal" and status["configured"]:
                                status["settlement_mobile"] = str(cfg.get("settlement_mobile") or "").strip()
                        self._send_json(200, status, allow_origin=allow_origin)
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "status_error"}, allow_origin=allow_origin)
                    return

                # ── 1b) 受控读取完整 18 位统一社会信用代码（仅限受信官网 Origin + X-BidVolt-Bridge: 1） ──
                if path == "/portal/credit-code":
                    ok, allow_origin, _role = self._check_route_origin(
                        path,
                        "GET",
                        require_origin=True,
                        allow_roles=("portal",),
                        require_bridge_header=True,
                    )
                    if not ok:
                        return
                    if self.path not in ("/portal/credit-code", "/api/portal/credit-code"):
                        self._reject_denied(403, "ORIGIN_DENIED", "非法的请求路径")
                        return
                    try:
                        cfg = load_portal_config()
                        configured = is_portal_configured(cfg)
                        raw_credit_code = (
                            str(cfg.get("ecp_username") or "").strip()
                            or str(cfg.get("enterprise_credit_code") or "").strip()
                        )
                        valid_code = normalize_valid_credit_code(raw_credit_code) if configured else None
                        self._send_json(
                            200,
                            {
                                "ok": True,
                                "configured": configured,
                                "enterprise_name": str(cfg.get("enterprise_name") or "").strip(),
                                "user_name": str(cfg.get("settlement_user_name") or "").strip(),
                                "credit_code_masked": mask_credit_code(raw_credit_code),
                                "credit_code": valid_code,
                            },
                            allow_origin=allow_origin,
                        )
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "credit_code_error"}, allow_origin=allow_origin)
                    return

                # ── 2) 任务列表与单任务详情（兼容旧版外层 + 新增 local_task_id & archives） ──
                if path == "/tasks":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "GET", require_origin=False, allow_roles=("portal",)
                    )
                    if not ok:
                        return
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"}, allow_origin=allow_origin)
                        return
                    try:
                        cfg = load_portal_config()
                        self._send_json(
                            200,
                            {
                                "ok": True,
                                "download_dir": app_config.configured_download_dir(cfg),
                                "default_download_dir": str(app_config.default_download_dir()),
                                "archive_stats": mgr.get_archive_storage_stats(),
                                "tasks": mgr.list_tasks(),
                            },
                            allow_origin=allow_origin,
                        )
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "tasks_list_error"}, allow_origin=allow_origin)
                    return

                if path.startswith("/tasks/"):
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "GET", require_origin=False, allow_roles=("portal",)
                    )
                    if not ok:
                        return
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"}, allow_origin=allow_origin)
                        return
                    task_id = path[len("/tasks/"):].strip("/")
                    if not task_id or "/" in task_id:
                        self._send_json(400, {"ok": False, "error": "invalid_task_id"}, allow_origin=allow_origin)
                        return
                    task = mgr.get_task(task_id)
                    if task is None:
                        self._send_json(404, {"ok": False, "error": "task_not_found"}, allow_origin=allow_origin)
                        return
                    self._send_json(200, {"ok": True, "task": task}, allow_origin=allow_origin)
                    return

                # ── 3) 工作台会话摘要（P/W，必须受信 Origin + X-BidVolt-Bridge: 1，不含 helper_token） ──
                if path == "/workbench/session":
                    ok, allow_origin, _role = self._check_route_origin(
                        path,
                        "GET",
                        require_origin=True,
                        allow_roles=("portal", "workbench"),
                        require_bridge_header=True,
                    )
                    if not ok:
                        return
                    self._send_json(200, bridge._wb_session.get_session_summary(), allow_origin=allow_origin)
                    return

                # ── 4) 查询后台静默送标任务进度（P，必须受信 Origin + X-BidVolt-Bridge: 1） ──
                if path.startswith("/workbench/send-bid/"):
                    ok, allow_origin, _role = self._check_route_origin(
                        path,
                        "GET",
                        require_origin=True,
                        allow_roles=("portal",),
                        require_bridge_header=True,
                    )
                    if not ok:
                        return
                    if bridge._send_bid is None:
                        self._send_json(
                            503,
                            {"code": "SEND_BID_UNAVAILABLE", "message": "送标模块未就绪"},
                            allow_origin=allow_origin,
                        )
                        return
                    job_id = path[len("/workbench/send-bid/"):].strip("/")
                    if not job_id or "/" in job_id:
                        self._send_json(
                            404,
                            {"code": "JOB_NOT_FOUND", "message": "未找到对应的送标任务"},
                            allow_origin=allow_origin,
                        )
                        return
                    job = bridge._send_bid.get_job(job_id)
                    if job is None:
                        self._send_json(
                            404,
                            {"code": "JOB_NOT_FOUND", "message": "未找到对应的送标任务"},
                            allow_origin=allow_origin,
                        )
                        return
                    self._send_json(200, job, allow_origin=allow_origin)
                    return

                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_POST(self) -> None:
                path = self._route_path()

                # ── 1) 优泰签章检测（完整保留 v1.0.9 严格校验与四态响应 + 对齐 X-BidVolt-Bridge: 1） ──
                if self.path in ("/signing/ensure", "/signing/check"):
                    self.close_connection = True
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("portal",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    if (
                        self.headers.get_all("Content-Type") != ["application/json"]
                        or self.headers.get_all("Content-Length") != ["2"]
                        or self.headers.get_all("Transfer-Encoding")
                    ):
                        self._reject_denied(400, "INVALID_REQUEST", "请求格式无效")
                        return
                    if self.rfile.read(2) != b"{}":
                        self._send_json(400, {"ok": False}, allow_origin=allow_origin)
                        return
                    self._send_json(200, bridge._signing.check(self.path == "/signing/ensure"), allow_origin=allow_origin)
                    return

                # ── 2) 工作台登录（P，必须受信官网 Origin + X-BidVolt-Bridge: 1） ──
                if path == "/workbench/login":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("portal",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    try:
                        body = self._read_json_body()
                    except Exception:
                        self._send_json(
                            400, {"code": "INVALID_REQUEST", "message": "无效的 JSON 请求"}, allow_origin=allow_origin
                        )
                        return
                    try:
                        wb_url = str(body.get("workbench_url") or "")
                        uname = str(body.get("username") or "")
                        pwd = str(body.get("password") or "")
                        body["password"] = ""
                        res = bridge._wb_session.login(wb_url, uname, pwd)
                        pwd = ""
                        self._send_json(200, res, allow_origin=allow_origin)
                    except WorkbenchBridgeError as exc:
                        self._send_json(
                            exc.http_status,
                            {"code": exc.code, "message": exc.message},
                            allow_origin=allow_origin,
                        )
                    return

                if path == "/workbench/refresh-origin":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("portal",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    try:
                        body = self._read_json_body()
                    except (ValueError, OSError):
                        self._send_json(
                            400, {"ok": False, "code": "INVALID_REQUEST", "message": "无效的 JSON 请求"},
                            allow_origin=allow_origin,
                        )
                        return
                    try:
                        result = bridge._wb_session.refresh_origin(body.get("workbench_url") or "")
                    except WorkbenchBridgeError as exc:
                        error = {"ok": False, "code": exc.code, "message": exc.message}
                        # 只有已提交的新地址可供重新登录，不能回显请求体中未经核验的地址。
                        if exc.http_status == 401 and exc.workbench_url:
                            error["workbench_url"] = exc.workbench_url
                        self._send_json(exc.http_status, error, allow_origin=allow_origin)
                        return
                    self._send_json(200, result, allow_origin=allow_origin)
                    return

                # ── 3) 工作台反向同步短期授权（W，校验 Origin 与 workbench_url 完全一致 + X-BidVolt-Bridge: 1） ──
                if path == "/workbench/session/sync":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("workbench",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    try:
                        body = self._read_json_body()
                    except Exception:
                        self._send_json(
                            400, {"code": "INVALID_REQUEST", "message": "无效的 JSON 请求"}, allow_origin=allow_origin
                        )
                        return
                    try:
                        res = bridge._wb_session.sync_session(
                            request_origin=allow_origin or "",
                            workbench_url=str(body.get("workbench_url") or ""),
                            helper_token=str(body.get("helper_token") or ""),
                            expires_at=body.get("expires_at"),
                        )
                        body["helper_token"] = ""
                        self._send_json(200, res, allow_origin=allow_origin)
                    except WorkbenchBridgeError as exc:
                        self._send_json(
                            exc.http_status,
                            {"code": exc.code, "message": exc.message},
                            allow_origin=allow_origin,
                        )
                    return

                # ── 4) 双向退出撤权（P/W，必须受信 Origin + X-BidVolt-Bridge: 1） ──
                if path == "/workbench/logout":
                    ok, allow_origin, _role = self._check_route_origin(
                        path,
                        "POST",
                        require_origin=True,
                        allow_roles=("portal", "workbench"),
                        require_bridge_header=True,
                    )
                    if not ok:
                        return
                    try:
                        self._read_json_body()
                    except Exception:
                        pass
                    res = bridge._wb_session.logout()
                    self._send_json(200, res, allow_origin=allow_origin)
                    return

                # ── 5) 补票免登（P，必须受信官网 Origin + X-BidVolt-Bridge: 1） ──
                if path == "/workbench/sso-ticket":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("portal",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    try:
                        self._read_json_body()
                    except Exception:
                        pass
                    try:
                        res = bridge._wb_session.request_sso_ticket()
                        self._send_json(200, res, allow_origin=allow_origin)
                    except WorkbenchBridgeError as exc:
                        self._send_json(
                            exc.http_status,
                            {"code": exc.code, "message": exc.message},
                            allow_origin=allow_origin,
                        )
                    return

                # ── 6) 发起后台分片静默送标（P，必须受信官网 Origin + X-BidVolt-Bridge: 1） ──
                if path == "/workbench/send-bid":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("portal",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    if bridge._send_bid is None:
                        self._send_json(
                            503,
                            {"code": "SEND_BID_UNAVAILABLE", "message": "送标模块未就绪"},
                            allow_origin=allow_origin,
                        )
                        return
                    try:
                        body = self._read_json_body()
                    except Exception:
                        self._send_json(
                            400, {"code": "INVALID_REQUEST", "message": "无效的 JSON 请求"}, allow_origin=allow_origin
                        )
                        return
                    # 严禁接收网页传入本机绝对路径
                    if any(k in body for k in ("file_path", "path", "archive_path", "local_path")):
                        self._send_json(
                            400,
                            {"code": "INVALID_REQUEST", "message": "禁止传入本机文件路径，仅接受原包标识"},
                            allow_origin=allow_origin,
                        )
                        return
                    try:
                        res = bridge._send_bid.enqueue_send_bid(body)
                        self._send_json(202, res, allow_origin=allow_origin)
                    except ArchiveValidationError as exc:
                        self._send_json(
                            exc.http_status,
                            {"code": exc.code, "message": exc.message},
                            allow_origin=allow_origin,
                        )
                    except WorkbenchBridgeError as exc:
                        self._send_json(
                            exc.http_status,
                            {"code": exc.code, "message": exc.message},
                            allow_origin=allow_origin,
                        )
                    return

                # ── 7) 手动触发清理归档原包（P） ──
                if path == "/archives/cleanup":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("portal",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"}, allow_origin=allow_origin)
                        return
                    try:
                        body = self._read_json_body()
                    except Exception:
                        body = {}
                    res = mgr.cleanup_expired_archives(force_all=bool(body.get("force_all", False)))
                    self._send_json(200, res, allow_origin=allow_origin)
                    return

                # ── 8) 既有接口：/extract-local、/tasks、/open-folder（强制受信官网 Origin + X-BidVolt-Bridge: 1） ──
                if path in ("/open-folder", "/tasks", "/extract-local"):
                    self.close_connection = True
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=True, allow_roles=("portal",), require_bridge_header=True
                    )
                    if not ok:
                        return
                    if self.path != path and self.path != "/api/tasks":
                        self._reject_denied(403, "ORIGIN_DENIED", "请从本机官网打开后重试。")
                        return

                    if path == "/extract-local":
                        mgr = bridge._task_manager
                        if mgr is None:
                            self._send_json(503, {"ok": False, "error": "task_manager_unavailable"}, allow_origin=allow_origin)
                            return
                        try:
                            length = int(self.headers.get("Content-Length") or "0")
                        except ValueError:
                            length = 0
                        max_bytes = 256 * 1024 * 1024
                        if length <= 0:
                            self._send_json(400, {"ok": False, "error": "请上传非空的本地压缩包文件"}, allow_origin=allow_origin)
                            return
                        if length > max_bytes:
                            self._send_json(413, {"ok": False, "error": "单个压缩包大小不能超过 256MB"}, allow_origin=allow_origin)
                            return
                        raw_bytes = self.rfile.read(length)
                        raw_name = self.headers.get("X-Filename") or "本地压缩包.zip"
                        filename = unquote(raw_name).strip() or "本地压缩包.zip"
                        try:
                            task = mgr.extract_local_archive(filename, raw_bytes)
                            self._send_json(200, {"ok": True, "task": task}, allow_origin=allow_origin)
                        except app_config.FolderError as exc:
                            self._folder_error(exc, allow_origin)
                        except Exception as exc:
                            logger.warning("本地解压失败 type=%s", type(exc).__name__)
                            self._send_json(
                                400,
                                {"ok": False, "error": "无法解压，请检查文件名和压缩包内容后重试。"},
                                allow_origin=allow_origin,
                            )
                        return

                    try:
                        body = self._read_json_body()
                    except Exception:
                        self._send_json(
                            400, {"ok": False, "error": "请求内容无效，请刷新页面后重试。"}, allow_origin=allow_origin
                        )
                        return

                    if path == "/tasks":
                        mgr = bridge._task_manager
                        if mgr is None:
                            self._send_json(503, {"ok": False, "error": "task_manager_unavailable"}, allow_origin=allow_origin)
                            return
                        allowed = {
                            "notice_id", "project_code", "notice_title", "project_name",
                            "lot_code", "lot_name", "subbid_name", "package_name",
                            "packages", "expected_package_count", "lot_id", "lots",
                        }
                        if body.keys() - allowed:
                            self._send_json(
                                400, {"ok": False, "error": "下载参数无效，请刷新网页后重试。"}, allow_origin=allow_origin
                            )
                            return
                        cfg = load_portal_config()
                        if not is_portal_configured(cfg):
                            self._send_json(
                                400,
                                {
                                    "ok": False,
                                    "code": "NOT_CONFIGURED",
                                    "error": "请先在标书下载助手中完成 UKey 与企业结算配置",
                                },
                                allow_origin=allow_origin,
                            )
                            return
                        try:
                            task = mgr.enqueue_task(body)
                            self._send_json(200, {"ok": True, "task": task}, allow_origin=allow_origin)
                        except app_config.FolderError as exc:
                            self._folder_error(exc, allow_origin)
                        except OSError as exc:
                            self._folder_error(app_config.folder_error("staging", exc), allow_origin)
                        except ValueError as exc:
                            self._send_json(400, {"ok": False, "error": str(exc)}, allow_origin=allow_origin)
                        except Exception as exc:
                            logger.warning("提交本机任务失败 type=%s", type(exc).__name__)
                            self._send_json(
                                400,
                                {"ok": False, "error": "提交失败，请确认项目编号和分包信息后重试。"},
                                allow_origin=allow_origin,
                            )
                        return

                    if path == "/open-folder":
                        mgr = bridge._task_manager
                        if mgr is None:
                            self._send_json(503, {"ok": False, "error": "task_manager_unavailable"}, allow_origin=allow_origin)
                            return
                        root_request = set(body) == {"open_root"} and body["open_root"] is True
                        task_request = set(body) == {"task_id"} and isinstance(body["task_id"], str) and bool(body["task_id"].strip())
                        if not (root_request or task_request):
                            self._send_json(
                                403, {"ok": False, "error": "只能打开本机保存目录或已有任务目录。"}, allow_origin=allow_origin
                            )
                            return
                        try:
                            target_dir = mgr.resolve_allowed_folder(task_id=body.get("task_id"), open_root=root_request)
                        except app_config.FolderError as exc:
                            self._folder_error(exc, allow_origin)
                            return
                        except Exception as exc:
                            self._folder_error(app_config.folder_error("access", exc), allow_origin)
                            return
                        try:
                            from local_tasks import open_folder_in_explorer
                            (bridge._folder_opener or open_folder_in_explorer)(target_dir)
                        except app_config.FolderError as exc:
                            self._folder_error(exc, allow_origin)
                        except Exception as exc:
                            self._folder_error(app_config.folder_error("explorer", exc), allow_origin)
                        else:
                            self._send_json(200, {"ok": True, "path": str(target_dir)}, allow_origin=allow_origin)
                        return

                # ── 9) 唤起设置窗（允许本机单实例唤醒或受信官网调用） ──
                if path == "/open-settings":
                    ok, allow_origin, _role = self._check_route_origin(
                        path, "POST", require_origin=False, allow_roles=("portal",)
                    )
                    if not ok:
                        return
                    try:
                        self._read_json_body()
                    except Exception:
                        pass
                    try:
                        bridge._on_open_settings()
                        self._send_json(200, {"ok": True, "opened": True}, allow_origin=allow_origin)
                    except Exception:
                        self._send_json(500, {"ok": False, "opened": False}, allow_origin=allow_origin)
                    return

                self._send_json(404, {"ok": False, "error": "not_found"})

        try:
            class _SingleInstanceServer(ThreadingHTTPServer):
                allow_reuse_address = False

            self._httpd = _SingleInstanceServer((self.host, self.port), _Handler)
            self._httpd.daemon_threads = True
            self.port = self._httpd.server_address[1]
        except OSError as e:
            logger.warning("本机官网桥接端口 %s:%s 不可用（可能已有实例运行）: %s", self.host, self.port, e)
            self._httpd = None
            return False

        self._thread = threading.Thread(
            target=self._httpd.serve_forever,
            name="PortalBridgeHTTP",
            daemon=True,
        )
        self._thread.start()
        logger.info("本机官网桥接服务已启动: http://%s:%s", self.host, self.port)
        return True

    def stop(self) -> None:
        if self._httpd is not None:
            try:
                self._httpd.shutdown()
                self._httpd.server_close()
            except Exception:
                pass
            self._httpd = None
            self._thread = None


class PortalSettingsDialog:
    """官网同款墨绿风「UKey 与企业结算」精简合一配置窗（含标书保存路径）。"""

    def __init__(
        self,
        parent: Any,
        *,
        on_saved: Callable[[dict[str, Any]], None] | None = None,
        on_closed: Callable[[], None] | None = None,
        task_manager: LocalDownloadManager | None = None,
    ) -> None:
        self._filedialog = filedialog
        self._messagebox = messagebox
        self.parent = parent
        self.on_saved = on_saved
        self.on_closed = on_closed
        self._task_manager = task_manager
        self._selected_directory = ""

        self.win = tk.Toplevel(parent)
        self.win.withdraw()
        self.win.title(f"{app_config.APP_NAME_CN} · 配置")
        ui.apply_window_icon(self.win)
        left, _, right, _ = ui.work_area(self.win)
        self._scale = min(ui.dpi_scale(self.win), (right - left) / 700)
        self.win.configure(bg=ui.BG)
        self.win.resizable(False, False)
        self.win.protocol("WM_DELETE_WINDOW", self.close)
        self.win.bind("<Escape>", lambda _e: self.close())
        self.win.bind("<Control-s>", lambda _e: self._on_save())

        self._vars: dict[str, tk.StringVar] = {}
        self._entries: dict[str, tk.Entry] = {}
        self._boxes: dict[str, tk.Canvas] = {}
        self._eyes: dict[str, tk.Canvas] = {}
        self._hints: dict[str, tk.Label] = {}
        self._glyphs: dict[str, ImageTk.PhotoImage] = {}
        self._invalid: set[str] = set()
        self._required = {
            "credit_code": "请填写统一社会信用代码 / 组织机构代码",
            "ecp_password": "请填写国网 ECP 登录密码",
            "ukey_pin": "请填写 UKey PIN 码",
            "enterprise_name": "请填写企业名称",
            "user_name": "请填写结算联系人姓名",
            "mobile": "请填写结算联系人手机",
        }
        self._pwd_visible: dict[str, bool] = {"ecp_password": False, "ukey_pin": False}
        self._error_var = tk.StringVar(master=self.win, value="")
        self._archive_info_var = tk.StringVar(master=self.win, value="")

        self._build_ui()
        self.reload_from_disk()
        self._center_on_screen()
        self.bring_to_front()

    def is_alive(self) -> bool:
        try:
            return bool(self.win.winfo_exists())
        except Exception:
            return False

    def _px(self, value: int) -> int:
        return round(self._scale * value)

    def _center_on_screen(self) -> None:
        self.win.update_idletasks()
        left, top, right, bottom = ui.work_area(self.win)
        width = min(self._px(680), right - left - self._px(20))
        self._canvas.configure(width=width, height=self._body.winfo_reqheight())
        self.win.update_idletasks()
        height = min(self.win.winfo_reqheight(), bottom - top - self._px(60))
        x = left + (right - left - width) // 2
        y = top + (bottom - top - height - self._px(32)) // 2
        self.win.geometry(f"{width}x{height}+{x}+{y}")

    def bring_to_front(self) -> None:
        """强力置顶聚焦，避免被浏览器窗口压在后面。"""
        try:
            self.win.deiconify()
            self.win.lift()
            self.win.attributes("-topmost", True)
            self.win.focus_force()
            if sys.platform == "win32":
                try:
                    import ctypes
                    hwnd = self.win.winfo_id()
                    if hwnd:
                        top_hwnd = ctypes.windll.user32.GetParent(hwnd) or hwnd
                        ctypes.windll.user32.SetForegroundWindow(top_hwnd)
                except Exception:
                    pass
            self.win.after(280, lambda: self.is_alive() and self.win.attributes("-topmost", False))
        except Exception:
            pass

    def _label(self, parent, text, size=13, color=ui.TEXT, *, bold=False, **options):
        return tk.Label(
            parent, text=text, fg=color, bg=ui.CARD, bd=0, padx=0, pady=0,
            font=(ui.FONT, -self._px(size), "bold" if bold else "normal"), **options,
        )

    def _surface(self, parent, width, height, radius, fill, border, bg=ui.CARD):
        """单层圆角背景。子控件保留原生输入、选区和焦点行为。"""
        box = tk.Canvas(parent, width=self._px(width), height=self._px(height),
                        bg=bg, highlightthickness=0, bd=0)
        box.outline = border
        box.fill = fill

        def redraw(_event=None):
            w, h = box.winfo_width(), box.winfo_height()
            if min(w, h) < 2:
                return
            r = min(self._px(radius), w // 2, h // 2)
            # 高倍采样圆角边缘，细边框在 Windows 的非整数缩放下仍保持平滑。
            scale = 3 if h <= self._px(40) else 2
            image = Image.new("RGB", (w * scale, h * scale), bg)
            draw = ImageDraw.Draw(image)
            draw.rounded_rectangle(
                (0, 0, w * scale - 1, h * scale - 1), r * scale,
                fill=box.fill, outline=box.outline, width=scale,
            )
            if box.outline in (ui.ERROR, ui.BRAND) and box.fill == ui.CARD:
                draw.rounded_rectangle(
                    (scale, scale, (w - 1) * scale - 1, (h - 1) * scale - 1), (r - 1) * scale,
                    outline="#FDE2E2" if box.outline == ui.ERROR else ui.TINT_BORDER, width=scale,
                )
            box.background_image = ImageTk.PhotoImage(
                image.resize((w, h), Image.Resampling.LANCZOS), master=box
            )
            box.delete("surface")
            box.create_image(0, 0, anchor="nw", image=box.background_image, tags="surface")
            box.tag_lower("surface")

        box.bind("<Configure>", redraw)
        box.redraw = redraw
        return box

    def _glyph(self, kind: str) -> ImageTk.PhotoImage:
        if kind in self._glyphs:
            return self._glyphs[kind]
        image = Image.new("RGBA", (96, 96))
        draw = ImageDraw.Draw(image)
        color = ui.SUB if kind.startswith("eye") else ui.BRAND

        def line(*points):
            draw.line([v*4 for v in points], fill=color, width=7, joint="curve")

        if kind == "folder":
            line(3, 20, 3, 5, 10, 5, 12, 8, 21, 8, 21, 20, 3, 20)
            line(3, 11, 21, 11)
        elif kind == "lock":
            draw.arc((32, 9, 64, 49), 180, 360, fill=color, width=7)
            line(8, 7, 8, 10)
            line(16, 7, 16, 10)
            draw.rounded_rectangle((19, 36, 77, 86), 8, outline=color, width=7)
            line(12, 14, 12, 17)
        else:
            line(2, 12, 5, 8, 9, 6, 15, 6, 19, 8, 22, 12, 19, 16, 15, 18, 9, 18, 5, 16, 2, 12)
            draw.ellipse((34, 34, 62, 62), outline=color, width=7)
            if kind == "eye-off":
                line(4, 4, 20, 20)
        size = self._px(18)
        photo = ImageTk.PhotoImage(image.resize((size, size), Image.Resampling.LANCZOS), master=self.win)
        self._glyphs[kind] = photo
        return photo

    def _button(self, parent, text, width, command, *, primary=False, glyph=None):
        px = self._px
        eye = not text
        fill = ui.BRAND if primary else ui.CARD if eye or not glyph else ui.TINT
        border = ui.BRAND if primary else ui.CARD if eye else ui.TINT_BORDER if glyph else ui.BORDER
        height = 32 if eye else 40
        button = self._surface(parent, width, height, 6, fill, border)
        button.configure(cursor="hand2", takefocus=True)
        if glyph:
            button.create_image(px(16 if eye else 23), px(height//2), image=self._glyph(glyph), tags="glyph")
        if text:
            button.create_text(
                px(width//2 + (12 if glyph else 0)), px(height//2), text=text,
                fill=ui.CARD if primary else ui.BRAND if glyph else ui.TEXT,
                font=(ui.FONT, -px(14), "bold" if primary else "normal"),
            )

        def paint(event):
            focused = event.type == tk.EventType.FocusIn or (
                event.type != tk.EventType.FocusOut and self.win.focus_get() == button
            )
            hover = event.type == tk.EventType.Enter
            button.fill = (ui.HOVER if primary else "#DBF1ED") if hover or focused else fill
            button.outline = ui.HOVER if primary and (hover or focused) else ui.BRAND if focused else border
            button.redraw()
            if focused:
                self._reveal(button)

        def click(event):
            if 0 <= event.x < button.winfo_width() and 0 <= event.y < button.winfo_height():
                command()

        for event in ("<Enter>", "<Leave>", "<FocusIn>", "<FocusOut>"):
            button.bind(event, paint)
        button.bind("<ButtonRelease-1>", click)
        for event in ("<Return>", "<space>"):
            button.bind(event, lambda _event: command())
        return button

    def _build_ui(self) -> None:
        px = self._px
        header = tk.Frame(self.win, bg=ui.CARD, padx=px(21), pady=px(12))
        header.pack(fill="x")
        self._logo = ui.logo_photo(self.win, px(34))
        self._label(header, "", image=self._logo).pack(side="left")
        self._label(header, app_config.APP_NAME_CN, 19, bold=True).pack(side="left", padx=px(12))
        tk.Frame(header, bg=ui.BORDER, width=1, height=px(20)).pack(side="left")
        self._label(header, "账号与保存路径配置", 14, ui.SUB).pack(side="left", padx=px(12))
        badge = self._surface(header, 146, 30, 15, ui.TINT, ui.TINT)
        badge.pack(side="right")
        badge.create_image(px(18), px(15), image=self._glyph("lock"))
        badge.create_text(px(82), px(15), text="凭据仅保存在本机", fill=ui.BRAND, font=(ui.FONT, -px(12)))
        tk.Frame(self.win, bg=ui.BORDER, height=1).pack(fill="x")

        viewport = tk.Frame(self.win, bg=ui.BG)
        self._canvas = tk.Canvas(viewport, bd=0, highlightthickness=0, bg=ui.BG)
        self._scrollbar = ttk.Scrollbar(viewport, orient="vertical", command=self._canvas.yview)
        self._canvas.configure(yscrollcommand=self._scrollbar.set, yscrollincrement=px(4))
        self._canvas.pack(side="left", fill="both", expand=True)
        self._body = tk.Frame(self._canvas, bg=ui.BG, padx=px(16), pady=px(12))
        self._body_id = self._canvas.create_window(0, 0, anchor="nw", window=self._body)
        self._body.bind("<Configure>", self._resize_body)
        self._canvas.bind("<Configure>", self._resize_body)
        self.win.bind("<MouseWheel>", lambda e: self._canvas.yview_scroll(-round(e.delta / 10), "units"))

        account = self._make_card("01", "国网 ECP 账号与 UKey")
        self._field(account, "credit_code", "统一社会信用代码 / 组织机构代码", 1,
                    hint="请输入 18 位统一社会信用代码或组织机构代码（同步用于企业结算）")
        self._field(account, "ecp_password", "登录密码", 2, 0)
        self._field(account, "ukey_pin", "UKey PIN 码", 2, 1)
        company = self._make_card("02", "企业与结算联系人信息")
        self._field(company, "enterprise_name", "企业名称", 1)
        self._field(company, "user_name", "结算联系人姓名", 2, 0)
        self._field(company, "email", "结算电子邮箱", 2, 1, "请输入电子邮箱")
        self._field(company, "mobile", "结算联系人手机", 3, 0)
        self._field(company, "tel", "结算固定电话", 3, 1, "请输入固定电话")
        self._field(company, "org_addr", "结算联系人地址", 4, 0, "请输入联系人地址")
        self._field(company, "zip", "结算邮政编码", 4, 1, "请输入邮政编码")
        folder = self._make_card("03", "标书保存路径与原包归档（默认保留 30 天）")
        self._field(folder, "download_dir", "", 1)
        hint = self._label(
            folder, r"留空跟随系统「下载\弈举招标文件」，下载前先归档原包，再自动递归解压到本目录",
            12, ui.SUB, justify="left", anchor="w", wraplength=px(590),
        )
        hint.grid(row=2, column=0, columnspan=2, sticky="ew", pady=(px(8), 0))
        arc_row = tk.Frame(folder, bg=ui.CARD)
        arc_row.grid(row=3, column=0, columnspan=2, sticky="ew", pady=(px(8), 0))
        self._label(arc_row, "", 12, ui.SUB, textvariable=self._archive_info_var, anchor="w").pack(
            side="left", fill="x", expand=True
        )
        self._button(arc_row, "清理原包缓存", 116, self._on_cleanup_archives).pack(side="right", padx=(px(10), 0))

        divider = tk.Frame(self.win, bg=ui.BORDER, height=1)
        footer = tk.Frame(self.win, bg=ui.CARD, padx=px(18), pady=px(11))
        footer.pack(side="bottom", fill="x")
        divider.pack(side="bottom", fill="x")
        self._notice = tk.Frame(footer, bg=ui.CARD)
        self._notice.pack(side="left", fill="x", expand=True)
        self._label(self._notice, "*", 13, ui.ERROR).pack(side="left")
        self._label(self._notice, " 为必填项 · 配置文件：", 12, ui.SUB).pack(side="left")
        self._label(self._notice, r"%APPDATA%\BidCopilot\config.toml", 12, ui.SUB).pack(side="left")
        self._error = self._label(self._notice, "", 13, ui.ERROR, textvariable=self._error_var, anchor="w")
        cancel = self._button(footer, "取消", 68, self.close)
        save = self._button(footer, "保存配置", 100, self._on_save, primary=True)
        save.pack(side="right")
        cancel.pack(side="right", padx=(0, px(10)))
        viewport.pack(fill="both", expand=True)

    def _resize_body(self, _event) -> None:
        canvas = self._canvas
        height = self._body.winfo_reqheight()
        if height > canvas.winfo_height():
            if not self._scrollbar.winfo_manager():
                self._scrollbar.pack(side="right", fill="y", before=canvas)
        elif self._scrollbar.winfo_manager():
            self._scrollbar.pack_forget()
        canvas.itemconfigure(self._body_id, width=canvas.winfo_width())
        canvas.configure(scrollregion=(0, 0, canvas.winfo_width(), height))

    def _reveal(self, widget) -> None:
        if not widget.winfo_ismapped() or not str(widget).startswith(str(self._body)):
            return
        y = widget.winfo_rooty() - self._canvas.winfo_rooty()
        bottom = y + widget.winfo_height() + self._px(8) - self._canvas.winfo_height()
        delta = y - self._px(30) if y < self._px(30) else max(0, bottom)
        if delta:
            self._canvas.yview_moveto((self._canvas.canvasy(0) + delta) / self._body.winfo_height())

    def _make_card(self, number: str, title: str):
        px = self._px
        card = self._surface(self._body, 1, 1, 10, ui.CARD, ui.BORDER, ui.BG)
        card.pack(fill="x", pady=(0 if number == "01" else px(10), 0))
        inner = tk.Frame(card, bg=ui.CARD)
        inner.pack(fill="x", padx=px(16), pady=px(12))
        inner.columnconfigure((0, 1), weight=1, uniform="fields")
        heading = tk.Frame(inner, bg=ui.CARD)
        heading.grid(row=0, column=0, columnspan=2, sticky="w")
        pill = self._surface(heading, 34, 22, 11, ui.BRAND, ui.BRAND)
        pill.pack(side="left", padx=(0, px(9)))
        pill.create_text(px(17), px(11), text=number, fill=ui.CARD, font=(ui.FONT, -px(12), "bold"))
        self._label(heading, title, 15, bold=True).pack(side="left")
        return inner

    def _field(self, parent, key, label, row, column=None, hint="") -> None:
        px = self._px
        cell = tk.Frame(parent, bg=ui.CARD)
        cell.grid(row=row, column=column or 0, columnspan=2 if column is None else 1, sticky="ew",
                  padx=(px(8) if column == 1 else 0, px(8) if column == 0 else 0), pady=(px(9), 0))
        if label:
            caption = tk.Frame(cell, bg=ui.CARD)
            caption.pack(anchor="w", pady=(0, px(4)))
            self._label(caption, label).pack(side="left")
            if key in self._required:
                self._label(caption, " *", 13, ui.ERROR).pack(side="left")
        box = self._surface(cell, 1, 40, 6, ui.CARD, "#CBD8D8")
        box.pack_propagate(False)
        box.pack(side="left", fill="x", expand=True)
        self._vars[key] = var = tk.StringVar(master=self.win)
        secret = key in self._pwd_visible
        font = "Consolas" if key == "download_dir" else ui.FONT
        entry = tk.Entry(
            box, textvariable=var, show="*" if secret else "", width=1,
            bd=0, highlightthickness=0, relief="flat", bg=ui.CARD, fg=ui.TEXT,
            insertbackground=ui.BRAND, selectbackground=ui.TINT_BORDER, selectforeground=ui.TEXT,
            font=(font, -px(14)),
        )
        self._entries[key] = entry
        self._boxes[key] = box
        if secret:
            eye = self._button(box, "", 32, lambda: self._toggle_password(key), glyph="eye-off")
            eye.pack(side="right", padx=(0, px(4)))
            self._eyes[key] = eye
        entry.pack(side="left", fill="x", expand=True, padx=(px(11), px(4 if secret else 11)))
        if hint:
            placeholder = self._label(box, hint, 13, ui.MUTED, cursor="xterm")
            placeholder.bind("<Button-1>", lambda _e: entry.focus_set())
            self._hints[key] = placeholder
        if key == "download_dir":
            chooser = self._button(cell, "选择文件夹", 128, self._choose_download_dir, glyph="folder")
            chooser.pack(side="right", padx=(px(10), 0))
        box.bind("<Button-1>", lambda _e: entry.focus_set())
        entry.bind("<FocusIn>", lambda _e: self._refresh_field(key, focused=True))
        entry.bind("<FocusOut>", lambda _e: self._refresh_field(key, focused=False))
        var.trace_add("write", lambda *_: self._changed(key))

    def _toggle_password(self, key: str) -> None:
        visible = not self._pwd_visible[key]
        self._pwd_visible[key] = visible
        self._entries[key].configure(show="" if visible else "*")
        self._eyes[key].itemconfigure("glyph", image=self._glyph("eye" if visible else "eye-off"))

    def _refresh_field(self, key: str, focused: bool | None = None) -> None:
        box = self._boxes[key]
        if focused is None:
            focused = self.win.focus_get() == self._entries[key]
        if focused:
            self._reveal(self._entries[key])
        outline = ui.ERROR if key in self._invalid else ui.BRAND if focused else "#CBD8D8"
        if box.outline != outline:
            box.outline = outline
            box.redraw()
        if key in self._hints:
            if focused or self._vars[key].get():
                self._hints[key].place_forget()
            else:
                self._hints[key].place(x=self._px(11), rely=0.5, anchor="w")

    def _changed(self, key: str) -> None:
        if key in self._invalid and self._vars[key].get().strip():
            self._invalid.remove(key)
            self._show_error(next((msg for k, msg in self._required.items() if k in self._invalid), ""))
        self._refresh_field(key)

    def _show_error(self, message: str) -> None:
        self._error_var.set(message)
        if message:
            self._error.place(x=0, y=0, relwidth=1, relheight=1)
        else:
            self._error.place_forget()

    def _refresh_archive_info(self) -> None:
        if self._task_manager is not None:
            stats = self._task_manager.get_archive_storage_stats()
            self._archive_info_var.set(
                f"原包归档缓存（保留 {stats['retention_days']} 天）：{stats['count']} 个原包 · {stats['total_size_text']}"
            )
        else:
            self._archive_info_var.set("原包归档默认保留 30 天，到期自动清理")

    def _on_cleanup_archives(self) -> None:
        if self._task_manager is None:
            return
        if not self._messagebox.askyesno(
            "清理原包归档缓存",
            "确定要清理助手归档目录中的所有已留存原始标书压缩包吗？\n\n清理后不影响已解压文件夹，但再次送标需重新下载原包。",
            parent=self.win,
        ):
            return
        res = self._task_manager.cleanup_expired_archives(force_all=True)
        self._refresh_archive_info()
        self._messagebox.showinfo(
            "清理完成",
            f"已清理 {res['removed_files']} 个原包文件，释放 {res['freed_size_text']}。",
            parent=self.win,
        )

    def _choose_download_dir(self) -> None:
        current = str(self._vars.get("download_dir").get() or "").strip() if "download_dir" in self._vars else ""
        initial_dir = app_config.picker_initial_dir(current)
        selected = self._filedialog.askdirectory(
            parent=self.win,
            title="选择标书保存路径",
            initialdir=str(initial_dir),
        )
        if selected:
            self._selected_directory = str(Path(selected))
            self._vars["download_dir"].set(str(Path(selected)))

    def reload_from_disk(self) -> None:
        self._selected_directory = ""
        cfg = load_portal_config()
        credit = (
            str(cfg.get("ecp_username") or "").strip()
            or str(cfg.get("enterprise_credit_code") or "").strip()
        )
        mapping = {
            "credit_code": credit,
            "ecp_password": str(cfg.get("ecp_password") or ""),
            "ukey_pin": str(cfg.get("ukey_pin") or ""),
            "enterprise_name": str(cfg.get("enterprise_name") or ""),
            "user_name": str(cfg.get("settlement_user_name") or ""),
            "email": str(cfg.get("settlement_email") or ""),
            "mobile": str(cfg.get("settlement_mobile") or ""),
            "tel": str(cfg.get("settlement_tel") or ""),
            "org_addr": str(cfg.get("settlement_org_addr") or ""),
            "zip": str(cfg.get("settlement_zip") or ""),
            "download_dir": app_config.configured_download_dir(cfg),
        }
        self._invalid.clear()
        for key, visible in self._pwd_visible.items():
            if visible:
                self._toggle_password(key)
        for k, v in mapping.items():
            if k in self._vars:
                self._vars[k].set(v)
        self._show_error("")
        self._refresh_archive_info()
        self._canvas.yview_moveto(0)

    def _on_save(self) -> None:
        vals = {k: v.get().strip() for k, v in self._vars.items()}
        self._invalid = {key for key in self._required if not vals.get(key)}
        for key in self._required:
            self._refresh_field(key)
        if self._invalid:
            first = next(key for key in self._required if key in self._invalid)
            self._show_error(self._required[first])
            self._entries[first].focus_set()
            self._reveal(self._entries[first])
            return

        self._show_error("")
        try:
            if self._selected_directory and self._selected_directory == vals["download_dir"]:
                vals["download_dir_selected"] = "1"
            saved_cfg = save_portal_settings_to_disk(vals)
        except app_config.FolderError as exc:
            self._show_error(str(exc))
            return
        except Exception as exc:
            logger.warning("保存设置失败 type=%s", type(exc).__name__)
            self._show_error("保存失败，请检查用户目录权限和磁盘空间后重试。")
            return

        if self.on_saved is not None:
            try:
                self.on_saved(saved_cfg)
            except Exception as e:
                logger.warning("刷新主窗配置回调异常: %s", e)

        self._messagebox.showinfo("保存成功", "UKey 与企业结算配置已保存到本机。", parent=self.win)
        self.close()

    def close(self) -> None:
        try:
            if self.is_alive():
                self.win.destroy()
        finally:
            if self.on_closed is not None:
                try:
                    self.on_closed()
                except Exception:
                    pass
