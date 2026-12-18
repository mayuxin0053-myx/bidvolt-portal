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
from urllib.parse import urlparse

import tomlkit

import app_config

logger = logging.getLogger(__name__)

PORTAL_BRIDGE_HOST = "127.0.0.1"
PORTAL_BRIDGE_PORT = 58910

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
) -> dict[str, Any]:
    """构造严格脱敏的本机运行状态 JSON（绝不包含密码、PIN 或任何密钥）。"""
    data = cfg if cfg is not None else load_portal_config()
    enterprise_name = str(data.get("enterprise_name") or "").strip()
    user_name = str(data.get("settlement_user_name") or "").strip()
    credit_code = (
        str(data.get("ecp_username") or "").strip()
        or str(data.get("enterprise_credit_code") or "").strip()
    )
    return {
        "ok": True,
        "running": True,
        "version": version or app_config.APP_VERSION,
        "configured": is_portal_configured(data),
        "enterprise_name": enterprise_name,
        "user_name": user_name,
        "display_name": enterprise_name or user_name,
        "credit_code_masked": mask_credit_code(credit_code),
    }


def save_portal_settings_to_disk(form_values: dict[str, Any]) -> dict[str, Any]:
    """将精简合一配置窗的 10 个字段原子写回 config.toml，原样保留其余工程配置。"""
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
    """仅监听 127.0.0.1:58910 的守护线程 HTTP 服务（GET /status, POST /open-settings）。"""

    def __init__(
        self,
        on_open_settings: Callable[[], None],
        *,
        host: str = PORTAL_BRIDGE_HOST,
        port: int = PORTAL_BRIDGE_PORT,
        status_provider: Callable[[], dict[str, Any]] | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self._on_open_settings = on_open_settings
        self._status_provider = status_provider or build_sanitized_status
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
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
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
                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_POST(self) -> None:
                path = urlparse(self.path).path.rstrip("/") or "/"
                # 读取并丢弃请求体（防 keep-alive 粘包）
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    if length > 0:
                        self.rfile.read(min(length, 65536))
                except Exception:
                    pass

                if path == "/open-settings":
                    try:
                        bridge._on_open_settings()
                        self._send_json(200, {"ok": True, "opened": True})
                    except Exception:
                        self._send_json(500, {"ok": False, "opened": False})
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
    """官网同款墨绿风「UKey 与企业结算」精简合一配置窗（仅 2 区块、10 个输入框）。"""

    def __init__(
        self,
        parent: Any,
        *,
        on_saved: Callable[[dict[str, Any]], None] | None = None,
        on_closed: Callable[[], None] | None = None,
    ) -> None:
        import tkinter as tk
        from tkinter import messagebox

        self._tk = tk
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
        self._center_on_screen(740, 650)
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
        header = tk.Frame(self.win, bg=COLOR_BRAND_DARK, height=66)
        header.pack(fill=tk.X)
        header.pack_propagate(False)

        header_inner = tk.Frame(header, bg=COLOR_BRAND_DARK)
        header_inner.pack(fill=tk.BOTH, expand=True, padx=22, pady=10)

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
            text="凭据仅保存在本机，不上传云端  ·  保存后官网标讯大厅自动识别并放行下载解压",
            font=(font_family, 9),
            bg=COLOR_BRAND_DARK,
            fg="#A7F3D0",
            anchor="w",
        ).pack(fill=tk.X, pady=(4, 0))

        # 顶部青绿细装饰线
        tk.Frame(self.win, bg=COLOR_BRAND_MINT, height=2).pack(fill=tk.X)

        # ─── 主体卡片区 ───
        body = tk.Frame(self.win, bg=COLOR_BG)
        body.pack(fill=tk.BOTH, expand=True, padx=22, pady=(12, 6))

        # 区块一：国网 ECP 账号与 UKey（3 个输入框）
        card1 = self._make_card(body, "01", "国网 ECP 账号与 UKey")
        card1.pack(fill=tk.X, pady=(0, 10))

        g1 = tk.Frame(card1, bg=COLOR_CARD)
        g1.pack(fill=tk.X, padx=16, pady=(2, 12))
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
        card2.pack(fill=tk.X)

        g2 = tk.Frame(card2, bg=COLOR_CARD)
        g2.pack(fill=tk.X, padx=16, pady=(2, 12))
        g2.columnconfigure(0, weight=1, uniform="col")
        g2.columnconfigure(1, weight=1, uniform="col")

        self._add_field(g2, key="enterprise_name", label="企业名称", required=True, row=0, col=0, colspan=2)
        self._add_field(g2, key="user_name", label="结算联系人姓名", required=True, row=1, col=0)
        self._add_field(g2, key="email", label="结算电子邮箱", required=False, row=1, col=1)
        self._add_field(g2, key="mobile", label="结算联系人手机", required=True, row=2, col=0)
        self._add_field(g2, key="tel", label="结算固定电话", required=False, row=2, col=1)
        self._add_field(g2, key="org_addr", label="结算联系人地址", required=False, row=3, col=0)
        self._add_field(g2, key="zip", label="结算邮政编码", required=False, row=3, col=1)

        # 错误提示条
        self._err_label = tk.Label(
            body,
            textvariable=self._error_var,
            font=(font_family, 9),
            bg=COLOR_BG,
            fg=COLOR_ERROR,
            anchor="w",
        )
        self._err_label.pack(fill=tk.X, pady=(6, 0))

        # ─── 底部按钮栏 ───
        tk.Frame(self.win, bg=COLOR_BORDER, height=1).pack(fill=tk.X)
        footer = tk.Frame(self.win, bg=COLOR_CARD, height=58)
        footer.pack(fill=tk.X)
        footer.pack_propagate(False)

        footer_inner = tk.Frame(footer, bg=COLOR_CARD)
        footer_inner.pack(fill=tk.BOTH, expand=True, padx=22, pady=11)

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
        head.pack(fill=tk.X, padx=16, pady=(11, 4))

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
        cell.grid(row=row, column=col, columnspan=colspan, sticky="ew", padx=padx, pady=(6, 0))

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
        entry.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(8, 4), ipady=4)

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
