"""集中管理 config.toml 的加载、保存、默认值与路径。

所有模块（desktop_app / console_app / ecp_flow）都通过本模块读取配置，
避免多处复制定义。
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

import tomlkit


# ─────────────────────────── 路径 ─────────────────────────--


def app_dir() -> Path:
    """PyInstaller onefile 模式下 __file__ 指向临时解压目录不可写，
    此时改用 exe 所在目录；常规模式下使用项目根目录。"""
    if getattr(sys, "_MEIPASS", None):
        return Path(sys.executable).parent
    return Path(__file__).resolve().parent


def resource_dir() -> Path:
    """PyInstaller 打包资源所在目录（_MEIPASS 临时目录）；
    未打包时与 app_dir() 相同。"""
    if getattr(sys, "_MEIPASS", None):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent


def user_data_dir() -> Path:
    """用户数据目录（配置文件、日志等），始终可写。"""
    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA", "")
        if appdata:
            return Path(appdata) / "BidCopilot"
        return Path.home() / "AppData" / "Roaming" / "BidCopilot"
    else:
        return Path.home() / ".bidcopilot"


def _windows_downloads_dir() -> Path | None:
    """在 Windows 上优先读取系统 KnownFolder Downloads 路径。"""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        class _GUID(ctypes.Structure):
            _fields_ = [
                ("Data1", wintypes.DWORD),
                ("Data2", wintypes.WORD),
                ("Data3", wintypes.WORD),
                ("Data4", ctypes.c_ubyte * 8),
            ]

        # FOLDERID_Downloads = {374DE290-123F-4565-9164-39C4925E467B}
        guid = _GUID(
            0x374DE290,
            0x123F,
            0x4565,
            (ctypes.c_ubyte * 8)(0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B),
        )
        p_path = ctypes.c_wchar_p()
        hr = ctypes.windll.shell32.SHGetKnownFolderPath(
            ctypes.byref(guid), 0, None, ctypes.byref(p_path)
        )
        if hr == 0 and p_path.value:
            val = Path(p_path.value)
            try:
                ctypes.windll.ole32.CoTaskMemFree(p_path)
            except Exception:
                pass
            return val
    except Exception:
        pass
    return None


def default_download_dir() -> Path:
    """默认标书保存与解压根目录：<系统下载目录>/弈举招标文件。"""
    downloads_root = _windows_downloads_dir() or (Path.home() / "Downloads")
    return downloads_root / "弈举招标文件"


def resolve_effective_download_dir(raw_value: Any) -> str:
    """解析生效的标书保存目录：为空或旧默认路径时自动采用 下载\\弈举招标文件，自定义路径严格保留。"""
    raw = str(raw_value or "").strip()
    if not raw:
        return str(default_download_dir())

    norm = raw.replace("\\", "/").rstrip("/").lower()
    legacy_candidates = {
        "./download",
        "download",
        str(user_data_dir() / "download").replace("\\", "/").rstrip("/").lower(),
        str(app_dir() / "download").replace("\\", "/").rstrip("/").lower(),
    }
    if norm in legacy_candidates:
        return str(default_download_dir())
    return raw


CONFIG_FILE: Path = user_data_dir() / "config.toml"


# ─────────────────────────── 版本信息 ───────────────────────────


def _load_version_cfg() -> dict[str, str]:
    """从 version.cfg 读取应用元数据；缺失时返回默认值。"""
    defaults = {
        "app_name_en": "BidCopilot",
        "app_name_cn": "弈举投标助手",
        "version": "0.0.0",
        "publisher": "南京东弈未来科技有限公司",
        "copyright": "Copyright (C) 2026 南京东弈未来科技有限公司",
        "description": "弈举投标助手",
    }
    cfg_path = resource_dir() / "version.cfg"
    if not cfg_path.exists():
        cfg_path = app_dir() / "version.cfg"
    if not cfg_path.exists():
        return defaults
    try:
        import configparser
        cp = configparser.ConfigParser()
        cp.read(str(cfg_path), encoding="utf-8")
        if cp.has_section("BidCopilot"):
            return defaults | {k: cp.get("BidCopilot", k) for k in defaults if cp.has_option("BidCopilot", k)}
    except Exception:
        pass
    return defaults


APP_META: dict[str, str] = _load_version_cfg()
APP_NAME_EN: str = APP_META["app_name_en"]
APP_NAME_CN: str = APP_META["app_name_cn"]
APP_VERSION: str = APP_META["version"]
APP_PUBLISHER: str = APP_META["publisher"]
APP_COPYRIGHT: str = APP_META["copyright"]
APP_DESCRIPTION: str = APP_META["description"]


# ─────────────────────────── 常量 ───────────────────────────


DEFAULT_TASK_ENDPOINT = "/api/bid-download/tasks"
DEFAULT_UPLOAD_ENDPOINT = "/api/bid-download/tasks/callback"
POLL_INTERVAL_SECONDS = 10


# config 字段的默认值（平坦结构，运行时使用）
DEFAULT_CONFIG: dict[str, Any] = {
    # 服务器（纯可选项，本机直连下载不依赖 Web 服务）
    "server_base_url": "",
    "web_username": "",
    "web_password": "",
    # ECP 账号
    "ecp_username": "",
    "ecp_password": "",
    "ukey_pin": "",
    # 运行参数
    "page_click_delay_sec": 1,
    "poll_interval_sec": 10,
    "poll_batch_limit": 20,
    # 下载弹框每批最多勾选的分包数；超过 25 时 ECP 站点单次下载常直接失败
    "popup_batch_max": 25,
    "download_dir": str(default_download_dir()),
    "ecp_headless": "true",
    "minimize_to_tray": "false",
    # 企业基本信息
    "enterprise_credit_code": "",
    "enterprise_name": "",
    # 结算信息
    "settlement_user_name": "",
    "settlement_mobile": "",
    "settlement_org_addr": "",
    "settlement_zip": "",
    "settlement_tel": "",
    "settlement_email": "",
}


# ─────────────────────────── TOML ↔ 平坦 dict 转换 ───────────────────────────


def _toml_to_flat(doc: dict[str, Any]) -> dict[str, Any]:
    """TOML 文档（分组结构）→ 平坦 dict。兼容旧版字段。"""
    server = doc.get("server", {})
    account = doc.get("account", {})
    runtime = doc.get("runtime", {})
    enterprise = doc.get("enterprise", {})
    settlement = doc.get("settlement", {})

    flat = dict(DEFAULT_CONFIG)
    flat.update({
        "server_base_url": server.get("base_url", flat["server_base_url"]),
        "web_username": server.get("web_username", flat["web_username"]),
        "web_password": server.get("web_password", flat["web_password"]),

        "ecp_username": account.get("ecp_username", flat["ecp_username"]),
        "ecp_password": account.get("ecp_password", flat["ecp_password"]),
        "ukey_pin": account.get("ukey_pin", flat["ukey_pin"]),

        "page_click_delay_sec": runtime.get("page_click_delay_sec", flat["page_click_delay_sec"]),
        "poll_interval_sec": runtime.get("poll_interval_sec", flat["poll_interval_sec"]),
        "poll_batch_limit": runtime.get("poll_batch_limit", flat["poll_batch_limit"]),
        "popup_batch_max": runtime.get("popup_batch_max", flat["popup_batch_max"]),
        "download_dir": resolve_effective_download_dir(runtime.get("download_dir", "")),
        "ecp_headless": str(runtime.get("ecp_headless", flat["ecp_headless"])).lower(),
        "minimize_to_tray": str(runtime.get("minimize_to_tray", flat["minimize_to_tray"])).lower(),

        # 企业信息：优先读 [settlement]，回退到旧版 [enterprise]，再回退到 ecp_username
        "enterprise_credit_code": settlement.get(
            "enterprise_credit_code",
            enterprise.get(
                "credit_code",
                account.get("ecp_username", flat["enterprise_credit_code"]),
            ),
        ),
        "enterprise_name": settlement.get(
            "enterprise_name",
            enterprise.get("name", flat["enterprise_name"]),
        ),

        "settlement_user_name": settlement.get("user_name", flat["settlement_user_name"]),
        "settlement_mobile": settlement.get("mobile", flat["settlement_mobile"]),
        "settlement_org_addr": settlement.get("org_addr", flat["settlement_org_addr"]),
        "settlement_zip": settlement.get("zip", flat["settlement_zip"]),
        "settlement_tel": settlement.get("tel", flat["settlement_tel"]),
        "settlement_email": settlement.get("email", flat["settlement_email"]),
    })
    return flat


def _apply_flat_to_toml(doc: tomlkit.TOMLDocument, cfg: dict[str, Any]) -> None:
    """将平坦 dict 的值写回 TOML 文档（保留注释与格式）。"""
    server = doc.setdefault("server", tomlkit.table())
    server["base_url"] = cfg.get("server_base_url", "")
    server["web_username"] = cfg.get("web_username", "")
    server["web_password"] = cfg.get("web_password", "")
    # 清理旧版 endpoint 配置（已改为代码常量）
    if "task_endpoint" in server:
        del server["task_endpoint"]
    if "upload_endpoint" in server:
        del server["upload_endpoint"]
    if "callback_token" in server:
        del server["callback_token"]

    account = doc.setdefault("account", tomlkit.table())
    account["ecp_username"] = cfg.get("ecp_username", "")
    account["ecp_password"] = cfg.get("ecp_password", "")
    account["ukey_pin"] = cfg.get("ukey_pin", "")

    runtime = doc.setdefault("runtime", tomlkit.table())
    runtime["page_click_delay_sec"] = cfg.get("page_click_delay_sec", 1)
    runtime["poll_interval_sec"] = int(cfg.get("poll_interval_sec", 10) or 10)
    runtime["poll_batch_limit"] = int(cfg.get("poll_batch_limit", 20) or 20)
    runtime["popup_batch_max"] = int(cfg.get("popup_batch_max", 20) or 20)
    runtime["download_dir"] = resolve_effective_download_dir(cfg.get("download_dir", ""))
    runtime["ecp_headless"] = str(cfg.get("ecp_headless", "true")).lower() == "true"
    runtime["minimize_to_tray"] = str(cfg.get("minimize_to_tray", "false")).lower() == "true"

    # 清理旧版 [tasks] 段（project_code / subbid_name 已改为服务器任务载荷传入）
    if "tasks" in doc:
        del doc["tasks"]

    # 清理旧版 [enterprise] 段（credit_code / name 已合并进 [settlement]）
    if "enterprise" in doc:
        del doc["enterprise"]

    settlement = doc.setdefault("settlement", tomlkit.table())
    settlement["enterprise_credit_code"] = cfg.get("enterprise_credit_code", "")
    settlement["enterprise_name"] = cfg.get("enterprise_name", "")
    settlement["user_name"] = cfg.get("settlement_user_name", "")
    settlement["mobile"] = cfg.get("settlement_mobile", "")
    settlement["org_addr"] = cfg.get("settlement_org_addr", "")
    settlement["zip"] = cfg.get("settlement_zip", "")
    settlement["tel"] = cfg.get("settlement_tel", "")
    settlement["email"] = cfg.get("settlement_email", "")


# ─────────────────────────── 对外 API ───────────────────────────


def load_config() -> dict[str, Any]:
    """从 CONFIG_FILE 读取配置；失败或不存在时返回默认值。"""
    if not CONFIG_FILE.exists():
        return dict(DEFAULT_CONFIG)
    try:
        doc = tomlkit.parse(CONFIG_FILE.read_text(encoding="utf-8"))
        return _toml_to_flat(doc)
    except Exception:
        return dict(DEFAULT_CONFIG)


def save_config(cfg: dict[str, Any]) -> None:
    """把平坦 dict 写回 CONFIG_FILE，保留原有 TOML 注释与格式。"""
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    if CONFIG_FILE.exists():
        try:
            doc = tomlkit.parse(CONFIG_FILE.read_text(encoding="utf-8"))
        except Exception:
            doc = tomlkit.document()
    else:
        doc = tomlkit.document()

    _apply_flat_to_toml(doc, cfg)
    CONFIG_FILE.write_text(tomlkit.dumps(doc), encoding="utf-8")


def is_truthy(value: Any) -> bool:
    """常见 bool 文本归一化：1/true/yes/on/是 → True。"""
    return str(value or "").strip().lower() in {"1", "true", "yes", "on", "开启", "是"}
