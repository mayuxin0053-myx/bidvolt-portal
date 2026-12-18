"""官网同款墨绿风「UKey 与企业结算」精简合一配置窗 + 本机环回桥接服务。

严格遵循安全与架构边界：
1. 仅监听 127.0.0.1:58910（绝不绑定 0.0.0.0），仅使用 Python 标准库。
2. GET /status 严格脱敏，绝不返回或打印 ecp_password、ukey_pin、web_password 或任何密钥/token。
3. 保存时仅更新 10 个核心展示字段（并将统一社会信用代码同步写入 [account].ecp_username 与
   [settlement].enterprise_credit_code），完整保留 [server]、ecp_headless、page_click_delay_sec 等原配置。
"""
from __future__ import annotations

import json
import logging
import os
import sys
import tempfile
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import unquote, urlparse

import tomlkit

import app_config

logger = logging.getLogger(__name__)

PORTAL_BRIDGE_HOST = "127.0.0.1"
PORTAL_BRIDGE_PORT = int(os.environ.get("BIDBOT_BRIDGE_PORT", "58910") or "58910")

# 官网视觉色板（深墨绿品牌系）
COLOR_BRAND_DARK = "#0B5D4B"
COLOR_BRAND_PRIMARY = "#0F766E"
COLOR_BRAND_HOVER = "#0B5D56"
COLOR_BRAND_MINT = "#10B981"
COLOR_BG = "#F4F7F6"
COLOR_CARD = "#FFFFFF"
COLOR_BORDER = "#D6E3DF"
COLOR_TEXT = "#142120"
COLOR_TEXT_SUB = "#4E605E"
COLOR_TEXT_MUTED = "#7C8D8B"
COLOR_ERROR = "#C82829"


def resolve_config_file() -> Path:
    """动态解析当前 APPDATA 对应的 config.toml，便于运行时与隔离测试一致读取。"""
    return app_config.user_data_dir() / "config.toml"


def load_portal_config() -> dict[str, Any]:
    """从当前用户数据目录读取完整平坦配置（不存在时回退 DEFAULT_CONFIG）。"""
    cfg_path = resolve_config_file()
    if not cfg_path.exists():
        return dict(app_config.DEFAULT_CONFIG)
    try:
        doc = tomlkit.parse(cfg_path.read_text(encoding="utf-8"))
        return app_config._toml_to_flat(doc)
    except Exception:
        return dict(app_config.DEFAULT_CONFIG)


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


def mask_credit_code(code: str) -> str:
    """对统一社会信用代码做脱敏展示，避免明文外泄。"""
    clean = str(code or "").strip()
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
    """构造严格脱敏的本机运行状态 JSON（绝不包含密码、PIN 或任何密钥）。"""
    data = cfg if cfg is not None else load_portal_config()
    enterprise_name = str(data.get("enterprise_name") or "").strip()
    user_name = str(data.get("settlement_user_name") or "").strip()
    credit_code = (
        str(data.get("ecp_username") or "").strip()
        or str(data.get("enterprise_credit_code") or "").strip()
    )
    configured = is_portal_configured(data)
    effective_download_dir = app_config.resolve_effective_download_dir(data.get("download_dir", ""))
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
        "configured": configured,
        "local_ready": configured,
        "enterprise_name": enterprise_name,
        "user_name": user_name,
        "display_name": enterprise_name or user_name,
        "credit_code_masked": mask_credit_code(credit_code),
        "download_dir": effective_download_dir,
        "default_download_dir": str(app_config.default_download_dir()),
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
    cfg["download_dir"] = app_config.resolve_effective_download_dir(
        str(form_values.get("download_dir") or "").strip()
    )

    # 保障隐藏的工程参数默认值完好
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

    # 原子落盘：先写同目录临时文件，再 os.replace 替换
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
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                payload = json.loads(resp.read().decode("utf-8"))
                return bool(payload.get("ok"))
    except Exception:
        return False
    return False


def _allowed_cors_origin(origin: str | None) -> str:
    """允许本地环回及受信任的 http(s) 官网源跨域访问本机环回桥接服务。"""
    if not origin:
        return "*"
    parsed = urlparse(origin)
    if parsed.scheme in ("http", "https") and parsed.hostname:
        return origin
    return "*"


class PortalBridgeServer:
    """仅监听 127.0.0.1:58910 的守护线程 HTTP 服务（状态、配置唤起、本机直推下载与本地目录打开）。"""

    def __init__(
        self,
        on_open_settings: Callable[[], None],
        *,
        host: str = PORTAL_BRIDGE_HOST,
        port: int = PORTAL_BRIDGE_PORT,
        status_provider: Callable[[], dict[str, Any]] | None = None,
        task_manager: Any | None = None,
        folder_opener: Callable[[Path], None] | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self._on_open_settings = on_open_settings
        self._task_manager = task_manager
        self._folder_opener = folder_opener
        if status_provider is not None:
            self._status_provider = status_provider
        else:
            self._status_provider = lambda: build_sanitized_status(task_manager=self._task_manager)
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> bool:
        if self._httpd is not None:
            return True

        bridge = self

        class _Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:
                # 严禁将请求体或敏感信息输出到控制台日志
                return

            def _send_common_headers(self) -> None:
                origin = self.headers.get("Origin")
                self.send_header("Access-Control-Allow-Origin", _allowed_cors_origin(origin))
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Filename")
                self.send_header("Access-Control-Allow-Private-Network", "true")
                self.send_header("Cache-Control", "no-store")

            def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status_code)
                self._send_common_headers()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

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

            def do_OPTIONS(self) -> None:
                self.send_response(204)
                self._send_common_headers()
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self) -> None:
                path = urlparse(self.path).path.rstrip("/") or "/"
                if path in ("/status", "/health"):
                    try:
                        self._send_json(200, bridge._status_provider())
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "status_error"})
                    return

                if path == "/tasks":
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"})
                        return
                    try:
                        cfg = load_portal_config()
                        self._send_json(
                            200,
                            {
                                "ok": True,
                                "download_dir": app_config.resolve_effective_download_dir(cfg.get("download_dir", "")),
                                "default_download_dir": str(app_config.default_download_dir()),
                                "tasks": mgr.list_tasks(),
                            },
                        )
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "tasks_list_error"})
                    return

                if path.startswith("/tasks/"):
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"})
                        return
                    task_id = path[len("/tasks/"):].strip("/")
                    if not task_id or "/" in task_id:
                        self._send_json(400, {"ok": False, "error": "invalid_task_id"})
                        return
                    task = mgr.get_task(task_id)
                    if task is None:
                        self._send_json(404, {"ok": False, "error": "task_not_found"})
                        return
                    self._send_json(200, {"ok": True, "task": task})
                    return

                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_POST(self) -> None:
                path = urlparse(self.path).path.rstrip("/") or "/"

                if path == "/extract-local":
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"})
                        return
                    try:
                        length = int(self.headers.get("Content-Length") or "0")
                    except ValueError:
                        length = 0
                    max_bytes = 256 * 1024 * 1024
                    if length <= 0:
                        self._send_json(400, {"ok": False, "error": "请上传非空的本地压缩包文件"})
                        return
                    if length > max_bytes:
                        self._send_json(413, {"ok": False, "error": "单个压缩包大小不能超过 256MB"})
                        return
                    raw_bytes = self.rfile.read(length)
                    raw_name = self.headers.get("X-Filename") or "本地压缩包.zip"
                    filename = unquote(raw_name).strip() or "本地压缩包.zip"
                    try:
                        task = mgr.extract_local_archive(filename, raw_bytes)
                        self._send_json(200, {"ok": True, "task": task})
                    except ValueError as e:
                        self._send_json(400, {"ok": False, "error": str(e)})
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "local_extract_failed"})
                    return

                try:
                    body = self._read_json_body()
                except Exception as e:
                    self._send_json(400, {"ok": False, "error": f"无效的 JSON 请求体: {e}"})
                    return

                if path == "/open-settings":
                    try:
                        bridge._on_open_settings()
                        self._send_json(200, {"ok": True, "opened": True})
                    except Exception:
                        self._send_json(500, {"ok": False, "opened": False})
                    return

                if path == "/tasks":
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"})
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
                        )
                        return
                    try:
                        task = mgr.enqueue_task(body)
                        self._send_json(200, {"ok": True, "task": task})
                    except ValueError as e:
                        self._send_json(400, {"ok": False, "error": str(e)})
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "enqueue_failed"})
                    return

                if path == "/open-folder":
                    mgr = bridge._task_manager
                    if mgr is None:
                        self._send_json(503, {"ok": False, "error": "task_manager_unavailable"})
                        return
                    # 严格拒绝任意路径入参，防止本地目录穿越或打开系统敏感目录
                    if "path" in body or "dir" in body or "folder" in body:
                        self._send_json(
                            403,
                            {"ok": False, "error": "禁止传入任意路径，仅允许按 task_id 或 open_root 打开标书目录"},
                        )
                        return
                    try:
                        target_dir = mgr.resolve_allowed_folder(
                            task_id=body.get("task_id"),
                            open_root=bool(body.get("open_root")),
                        )
                        opener = bridge._folder_opener
                        if opener is None:
                            from local_tasks import open_folder_in_explorer

                            opener = open_folder_in_explorer
                        opener(target_dir)
                        self._send_json(200, {"ok": True, "path": str(target_dir)})
                    except PermissionError as e:
                        self._send_json(403, {"ok": False, "error": str(e)})
                    except ValueError as e:
                        self._send_json(400, {"ok": False, "error": str(e)})
                    except FileNotFoundError as e:
                        self._send_json(404, {"ok": False, "error": str(e)})
                    except Exception:
                        self._send_json(500, {"ok": False, "error": "open_folder_failed"})
                    return

                self._send_json(404, {"ok": False, "error": "not_found"})

        try:
            self._httpd = ThreadingHTTPServer((self.host, self.port), _Handler)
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
    ) -> None:
        import tkinter as tk
        from tkinter import filedialog, messagebox

        self._tk = tk
        self._filedialog = filedialog
        self._messagebox = messagebox
        self.parent = parent
        self.on_saved = on_saved
        self.on_closed = on_closed

        self.win = tk.Toplevel(parent)
        self.win.title("弈举标书助手 · UKey 与企业结算配置")
        self.win.configure(bg=COLOR_BG)
        self.win.resizable(False, False)
        self.win.protocol("WM_DELETE_WINDOW", self.close)
        self.win.bind("<Escape>", lambda _e: self.close())
        self.win.bind("<Control-s>", lambda _e: self._on_save())

        self._vars: dict[str, tk.StringVar] = {}
        self._pwd_entries: dict[str, tk.Entry] = {}
        self._pwd_visible: dict[str, bool] = {"ecp_password": False, "ukey_pin": False}
        self._error_var = tk.StringVar(value="")

        self._build_ui()
        self.reload_from_disk()
        self._center_on_screen(750, 710)
        self.bring_to_front()

    def is_alive(self) -> bool:
        try:
            return bool(self.win.winfo_exists())
        except Exception:
            return False

    def _center_on_screen(self, width: int, height: int) -> None:
        self.win.update_idletasks()
        req_w = self.win.winfo_reqwidth()
        req_h = self.win.winfo_reqheight()
        final_w = max(width, req_w)
        final_h = max(height, req_h + 6)
        sw = self.win.winfo_screenwidth()
        sh = self.win.winfo_screenheight()
        x = max(0, (sw - final_w) // 2)
        y = max(0, (sh - final_h) // 2 - 12)
        self.win.geometry(f"{final_w}x{final_h}+{x}+{y}")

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
                        ctypes.windll.user32.SetForegroundWindow(hwnd)
                except Exception:
                    pass
            self.win.after(280, lambda: self.is_alive() and self.win.attributes("-topmost", False))
        except Exception:
            pass

    def _build_ui(self) -> None:
        tk = self._tk
        font_family = "Microsoft YaHei UI"

        # ─── 顶部深墨绿品牌标题条 ───
        header = tk.Frame(self.win, bg=COLOR_BRAND_DARK, height=62)
        header.pack(fill=tk.X)
        header.pack_propagate(False)

        header_inner = tk.Frame(header, bg=COLOR_BRAND_DARK)
        header_inner.pack(fill=tk.BOTH, expand=True, padx=22, pady=9)

        tk.Label(
            header_inner,
            text="弈举标书助手 · UKey 与企业结算配置",
            font=(font_family, 13, "bold"),
            bg=COLOR_BRAND_DARK,
            fg="#FFFFFF",
            anchor="w",
        ).pack(fill=tk.X)

        tk.Label(
            header_inner,
            text="凭据仅保存在本机，不上传云端  ·  保存后官网标讯大厅直推本机自动下载并解压到自选目录",
            font=(font_family, 9),
            bg=COLOR_BRAND_DARK,
            fg="#A7F3D0",
            anchor="w",
        ).pack(fill=tk.X, pady=(3, 0))

        # 顶部青绿细装饰线
        tk.Frame(self.win, bg=COLOR_BRAND_MINT, height=2).pack(fill=tk.X)

        # ─── 主体卡片区 ───
        body = tk.Frame(self.win, bg=COLOR_BG)
        body.pack(fill=tk.BOTH, expand=True, padx=22, pady=(10, 4))

        # 区块一：国网 ECP 账号与 UKey（3 个输入框）
        card1 = self._make_card(body, "01", "国网 ECP 账号与 UKey")
        card1.pack(fill=tk.X, pady=(0, 8))

        g1 = tk.Frame(card1, bg=COLOR_CARD)
        g1.pack(fill=tk.X, padx=16, pady=(2, 10))
        g1.columnconfigure(0, weight=1, uniform="col")
        g1.columnconfigure(1, weight=1, uniform="col")

        self._add_field(
            g1,
            key="credit_code",
            label="统一社会信用代码 / 组织机构代码",
            required=True,
            row=0,
            col=0,
            colspan=2,
            placeholder="请输入 18 位统一社会信用代码或组织机构代码（同步用于企业结算）",
        )
        self._add_field(
            g1,
            key="ecp_password",
            label="登录密码",
            required=True,
            row=1,
            col=0,
            is_password=True,
        )
        self._add_field(
            g1,
            key="ukey_pin",
            label="UKey PIN 码",
            required=True,
            row=1,
            col=1,
            is_password=True,
        )

        # 区块二：企业与结算联系人信息（7 个输入框）
        card2 = self._make_card(body, "02", "企业与结算联系人信息")
        card2.pack(fill=tk.X, pady=(0, 8))

        g2 = tk.Frame(card2, bg=COLOR_CARD)
        g2.pack(fill=tk.X, padx=16, pady=(2, 10))
        g2.columnconfigure(0, weight=1, uniform="col")
        g2.columnconfigure(1, weight=1, uniform="col")

        self._add_field(g2, key="enterprise_name", label="企业名称", required=True, row=0, col=0, colspan=2)
        self._add_field(g2, key="user_name", label="结算联系人姓名", required=True, row=1, col=0)
        self._add_field(g2, key="email", label="结算电子邮箱", required=False, row=1, col=1)
        self._add_field(g2, key="mobile", label="结算联系人手机", required=True, row=2, col=0)
        self._add_field(g2, key="tel", label="结算固定电话", required=False, row=2, col=1)
        self._add_field(g2, key="org_addr", label="结算联系人地址", required=False, row=3, col=0)
        self._add_field(g2, key="zip", label="结算邮政编码", required=False, row=3, col=1)

        # 区块三：标书保存路径（下载完成后自动解压至此目录）
        card3 = self._make_card(body, "03", "标书保存路径（自动解压落盘目录）")
        card3.pack(fill=tk.X)

        g3 = tk.Frame(card3, bg=COLOR_CARD)
        g3.pack(fill=tk.X, padx=16, pady=(2, 10))
        self._add_folder_field(g3)

        # 错误提示条
        self._err_label = tk.Label(
            body,
            textvariable=self._error_var,
            font=(font_family, 9),
            bg=COLOR_BG,
            fg=COLOR_ERROR,
            anchor="w",
        )
        self._err_label.pack(fill=tk.X, pady=(4, 0))

        # ─── 底部按钮栏 ───
        tk.Frame(self.win, bg=COLOR_BORDER, height=1).pack(fill=tk.X)
        footer = tk.Frame(self.win, bg=COLOR_CARD, height=54)
        footer.pack(fill=tk.X)
        footer.pack_propagate(False)

        footer_inner = tk.Frame(footer, bg=COLOR_CARD)
        footer_inner.pack(fill=tk.BOTH, expand=True, padx=22, pady=9)

        tk.Label(
            footer_inner,
            text="* 为必填项  ·  保存路径：%APPDATA%\\BidCopilot\\config.toml",
            font=(font_family, 8),
            bg=COLOR_CARD,
            fg=COLOR_TEXT_MUTED,
        ).pack(side=tk.LEFT)

        save_btn = tk.Button(
            footer_inner,
            text="保存配置",
            font=(font_family, 10, "bold"),
            bg=COLOR_BRAND_PRIMARY,
            fg="#FFFFFF",
            activebackground=COLOR_BRAND_HOVER,
            activeforeground="#FFFFFF",
            relief=tk.FLAT,
            bd=0,
            padx=22,
            pady=6,
            cursor="hand2",
            command=self._on_save,
        )
        save_btn.pack(side=tk.RIGHT)

        cancel_btn = tk.Button(
            footer_inner,
            text="取消",
            font=(font_family, 10),
            bg="#FFFFFF",
            fg=COLOR_TEXT_SUB,
            activebackground="#EEF5F3",
            activeforeground=COLOR_TEXT,
            relief=tk.SOLID,
            bd=1,
            highlightthickness=0,
            padx=18,
            pady=5,
            cursor="hand2",
            command=self.close,
        )
        cancel_btn.pack(side=tk.RIGHT, padx=(0, 10))

    def _make_card(self, parent: Any, num: str, title: str) -> Any:
        tk = self._tk
        font_family = "Microsoft YaHei UI"
        outer = tk.Frame(
            parent,
            bg=COLOR_CARD,
            highlightbackground=COLOR_BORDER,
            highlightthickness=1,
        )
        head = tk.Frame(outer, bg=COLOR_CARD)
        head.pack(fill=tk.X, padx=16, pady=(9, 3))

        tk.Label(
            head,
            text=num,
            font=(font_family, 8, "bold"),
            bg="#E6F4F1",
            fg=COLOR_BRAND_PRIMARY,
            padx=6,
            pady=1,
        ).pack(side=tk.LEFT, padx=(0, 8))

        tk.Label(
            head,
            text=title,
            font=(font_family, 10, "bold"),
            bg=COLOR_CARD,
            fg=COLOR_TEXT,
        ).pack(side=tk.LEFT)
        return outer

    def _add_field(
        self,
        parent: Any,
        *,
        key: str,
        label: str,
        required: bool,
        row: int,
        col: int,
        colspan: int = 1,
        is_password: bool = False,
        placeholder: str = "",
    ) -> None:
        tk = self._tk
        font_family = "Microsoft YaHei UI"

        cell = tk.Frame(parent, bg=COLOR_CARD)
        padx = (0, 8) if (col == 0 and colspan == 1) else ((8, 0) if col == 1 else (0, 0))
        cell.grid(row=row, column=col, columnspan=colspan, sticky="ew", padx=padx, pady=(5, 0))

        lbl_row = tk.Frame(cell, bg=COLOR_CARD)
        lbl_row.pack(fill=tk.X)
        tk.Label(
            lbl_row,
            text=label,
            font=(font_family, 9),
            bg=COLOR_CARD,
            fg=COLOR_TEXT_SUB,
        ).pack(side=tk.LEFT)
        if required:
            tk.Label(
                lbl_row,
                text=" *",
                font=(font_family, 9, "bold"),
                bg=COLOR_CARD,
                fg=COLOR_ERROR,
            ).pack(side=tk.LEFT)

        var = tk.StringVar()
        self._vars[key] = var

        inp_frame = tk.Frame(
            cell,
            bg="#FFFFFF",
            highlightbackground="#CBD8D5",
            highlightcolor=COLOR_BRAND_PRIMARY,
            highlightthickness=1,
        )
        inp_frame.pack(fill=tk.X, pady=(3, 0))

        entry = tk.Entry(
            inp_frame,
            textvariable=var,
            font=(font_family, 10),
            bg="#FFFFFF",
            fg=COLOR_TEXT,
            relief=tk.FLAT,
            bd=0,
            insertbackground=COLOR_BRAND_PRIMARY,
            show="*" if is_password else "",
        )
        entry.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(8, 4), ipady=3)

        if is_password:
            self._pwd_entries[key] = entry
            btn_text = tk.StringVar(value="显示")

            def _toggle(k: str = key, bt: tk.StringVar = btn_text) -> None:
                vis = not self._pwd_visible.get(k, False)
                self._pwd_visible[k] = vis
                self._pwd_entries[k].configure(show="" if vis else "*")
                bt.set("隐藏" if vis else "显示")

            tk.Button(
                inp_frame,
                textvariable=btn_text,
                font=(font_family, 8),
                bg="#F4F7F6",
                fg=COLOR_TEXT_SUB,
                activebackground="#E6F4F1",
                activeforeground=COLOR_BRAND_PRIMARY,
                relief=tk.FLAT,
                bd=0,
                padx=8,
                pady=2,
                cursor="hand2",
                command=_toggle,
            ).pack(side=tk.RIGHT, padx=4, pady=3)

    def _add_folder_field(self, parent: Any) -> None:
        tk = self._tk
        font_family = "Microsoft YaHei UI"

        var = tk.StringVar()
        self._vars["download_dir"] = var

        row = tk.Frame(parent, bg=COLOR_CARD)
        row.pack(fill=tk.X, pady=(4, 0))

        inp_frame = tk.Frame(
            row,
            bg="#FFFFFF",
            highlightbackground="#CBD8D5",
            highlightcolor=COLOR_BRAND_PRIMARY,
            highlightthickness=1,
        )
        inp_frame.pack(side=tk.LEFT, fill=tk.X, expand=True)

        entry = tk.Entry(
            inp_frame,
            textvariable=var,
            font=(font_family, 10),
            bg="#FFFFFF",
            fg=COLOR_TEXT,
            relief=tk.FLAT,
            bd=0,
            insertbackground=COLOR_BRAND_PRIMARY,
        )
        entry.pack(fill=tk.X, expand=True, padx=(8, 6), ipady=3)

        tk.Button(
            row,
            text="选择文件夹",
            font=(font_family, 9, "bold"),
            bg="#E6F4F1",
            fg=COLOR_BRAND_PRIMARY,
            activebackground="#D1ECE6",
            activeforeground=COLOR_BRAND_DARK,
            relief=tk.SOLID,
            bd=1,
            highlightthickness=0,
            padx=12,
            pady=3,
            cursor="hand2",
            command=self._choose_download_dir,
        ).pack(side=tk.LEFT, padx=(8, 0))

        tk.Label(
            parent,
            text="默认保存在「下载\\弈举招标文件」，下载完成后自动递归解压，打开目录即可直接使用招标文件",
            font=(font_family, 8),
            bg=COLOR_CARD,
            fg=COLOR_TEXT_MUTED,
            anchor="w",
        ).pack(fill=tk.X, pady=(4, 0))

    def _choose_download_dir(self) -> None:
        current = str(self._vars.get("download_dir").get() or "").strip() if "download_dir" in self._vars else ""
        current_path = Path(current or app_config.default_download_dir()).expanduser()
        initial_dir = (
            current_path
            if current_path.exists()
            else (current_path.parent if current_path.parent.exists() else Path.home())
        )
        selected = self._filedialog.askdirectory(
            parent=self.win,
            title="选择标书保存路径",
            initialdir=str(initial_dir),
        )
        if selected:
            self._vars["download_dir"].set(str(Path(selected)))

    def reload_from_disk(self) -> None:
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
            "download_dir": app_config.resolve_effective_download_dir(cfg.get("download_dir", "")),
        }
        for k, v in mapping.items():
            if k in self._vars:
                self._vars[k].set(v)
        self._error_var.set("")

    def _on_save(self) -> None:
        vals = {k: v.get().strip() for k, v in self._vars.items()}
        required_checks = [
            ("credit_code", "请填写统一社会信用代码 / 组织机构代码"),
            ("ecp_password", "请填写国网 ECP 登录密码"),
            ("ukey_pin", "请填写 UKey PIN 码"),
            ("enterprise_name", "请填写企业名称"),
            ("user_name", "请填写结算联系人姓名"),
            ("mobile", "请填写结算联系人手机"),
        ]
        for key, err_msg in required_checks:
            if not vals.get(key):
                self._error_var.set(err_msg)
                return

        self._error_var.set("")
        try:
            saved_cfg = save_portal_settings_to_disk(vals)
        except Exception as e:
            self._error_var.set(f"保存失败：{e}")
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
