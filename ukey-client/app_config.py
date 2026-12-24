"""集中管理 config.toml 的加载、保存、默认值与路径。

所有模块（desktop_app / console_app / ecp_flow / workbench_bridge / local_tasks）
都通过本模块读取配置，避免多处复制定义。
v1.1.0：
- 完整整合 v1.0.8/1.0.9 安全文件夹校验（FolderError / check_folder / download_dir_mode）；
- 新增顶层独立 `workbench_url = ""`（按 origin 规范化保留端口，绝不覆盖 server.base_url 或写密码）；
- 新增助手专属原包归档目录 `%APPDATA%\\BidCopilot\\archives` 与 30 天保留策略；
- 公网模式下默认隔离旧版 `server.base_url` 轮询回传通道。
"""
from __future__ import annotations

import logging
import os
import re
import stat
import sys
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import tomlkit

logger = logging.getLogger(__name__)


# ─────────────────────────── 路径 ───────────────────────────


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
    """用户数据目录（配置文件、日志、原包归档等），始终可写。"""
    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA", "")
        if appdata:
            return Path(appdata) / "BidCopilot"
        return Path.home() / "AppData" / "Roaming" / "BidCopilot"
    return Path.home() / ".bidcopilot"


def archives_dir() -> Path:
    """助手专属原始标书压缩包归档目录（仅当前用户可访问，不暴露绝对路径给网页）。"""
    return user_data_dir() / "archives"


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
        # KF_FLAG_DONT_VERIFY 仅查询系统设置，避免启动时访问故障路径。
        p_path = ctypes.c_wchar_p()
        try:
            hr = ctypes.windll.shell32.SHGetKnownFolderPath(
                ctypes.byref(guid), 0x4000, None, ctypes.byref(p_path)
            )
            if hr == 0 and p_path.value and Path(p_path.value).is_absolute():
                return Path(p_path.value)
        finally:
            if p_path:
                ctypes.windll.ole32.CoTaskMemFree(p_path)
    except (OSError, AttributeError, ValueError) as exc:
        logger.warning("系统下载位置查询失败 type=%s", type(exc).__name__)
    try:
        import winreg
        key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
            raw, kind = winreg.QueryValueEx(handle, "{374DE290-123F-4565-9164-39C4925E467B}")
            if kind in (winreg.REG_SZ, winreg.REG_EXPAND_SZ):
                path = Path(os.path.expandvars(raw))
                if path.is_absolute():
                    return path
    except OSError as exc:
        logger.warning("系统下载位置未登记 winerror=%s", getattr(exc, "winerror", None))
    return None


_FOLDER_NAME = "弈举招标文件"
_SETTINGS = "请在「助手设置」中选择可写文件夹，保存后重试。"


def default_download_dir() -> Path:
    """查询系统当前位置，不在加载配置、轮询状态或打开设置时创建或探测文件。"""
    return (_windows_downloads_dir() or Path.home() / "Downloads") / _FOLDER_NAME


def resolve_effective_download_dir(raw_value: Any, *, mode: str = "") -> str:
    """旧版会把默认值以绝对路径写入 TOML。新版明确选择的路径不参与迁移。"""
    raw = str(raw_value or "").strip()
    if raw and mode == "custom":
        return raw
    if not raw or mode == "default":
        return str(default_download_dir())
    path = Path(raw)
    if path in (
        Path("download"),
        user_data_dir() / "download",
        app_dir() / "download",
        Path.home() / "Downloads" / _FOLDER_NAME,
    ):
        return str(default_download_dir())
    return raw


def configured_download_dir(cfg: dict[str, Any]) -> str:
    return resolve_effective_download_dir(cfg.get("download_dir"), mode=cfg.get("download_dir_mode", ""))


class FolderError(ValueError):
    """只向界面返回可操作的说明。原始异常及其中的个人路径不写日志。"""

    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


def folder_error(step: str, exc: Exception) -> FolderError:
    number = getattr(exc, "winerror", None)
    logger.warning(
        "目录操作失败 step=%s type=%s winerror=%s errno=%s",
        step,
        type(exc).__name__,
        number,
        getattr(exc, "errno", None),
    )
    suffix = f"（Windows {number}）" if number else ""
    if number == 448:
        return FolderError("UNTRUSTED_MOUNT", "Windows 阻止访问不受信任的装入点（448）。" + _SETTINGS, 403)
    if step == "explorer":
        return FolderError("EXPLORER", f"资源管理器未能打开目录{suffix}。请手动打开或重启资源管理器后重试。", 500)
    if step == "staging":
        return FolderError("STAGING", f"无法写入助手临时目录{suffix}。请检查用户目录权限和磁盘空间后重试。")
    if isinstance(exc, FileNotFoundError) and step == "access":
        return FolderError("MISSING", "目录已移动或不存在。请恢复原目录后重试，或重新下载。", 404)
    if isinstance(exc, (FileExistsError, NotADirectoryError)):
        return FolderError("NOT_DIRECTORY", "该位置存在同名文件，无法作为目录。" + _SETTINGS)
    prefix = {"access": "无法访问保存目录", "create": "无法创建保存目录", "write": "无法写入保存目录"}[step]
    if number in (39, 112) or getattr(exc, "errno", None) == 28:
        return FolderError("FULL", "磁盘空间不足，请释放空间或更换保存目录后重试。")
    if isinstance(exc, PermissionError):
        prefix += "，权限不足"
    return FolderError(step.upper(), f"{prefix}{suffix}。" + _SETTINGS, 403 if isinstance(exc, PermissionError) else 400)


def valid_filename(name: str) -> bool:
    return bool(
        name
        and not name.endswith((" ", "."))
        and not re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
        and not re.fullmatch(
            r"(?i:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])",
            name.partition(".")[0].rstrip(),
        )
    )


def absolute_folder(raw: str | Path) -> Path:
    path = Path(raw)
    if (
        not path.is_absolute()
        or str(path).startswith(("\\\\?\\", "\\\\.\\"))
        or any(not valid_filename(part) for part in path.parts[1:])
    ):
        raise FolderError("INVALID", "保存路径无效，请选择完整的文件夹路径后重试。")
    return path


def _probe_write(path: Path) -> None:
    probe = Path(tempfile.mkdtemp(prefix=".bidvolt-", dir=path))
    try:
        with tempfile.TemporaryFile(dir=probe) as stream:
            stream.write(b"1")
            stream.flush()
            os.fsync(stream.fileno())
    finally:
        probe.rmdir()


def check_folder(raw: str | Path, *, create: bool = False, write: bool = False) -> Path:
    """不绕过系统装入点检查。逐级建立缺失目录，不跟随能改变目标的链接。"""
    path = absolute_folder(raw)
    step = "access"
    try:
        current = Path(path.anchor)
        for part in path.parts[1:]:
            current /= part
            try:
                entry = current.lstat()
            except FileNotFoundError:
                if not create:
                    raise
                step = "create"
                current.mkdir(exist_ok=True)
                step = "access"
                entry = current.lstat()
            if stat.S_ISLNK(entry.st_mode) or getattr(entry, "st_reparse_tag", 0) & 0x20000000:
                raise FolderError("LINK", "目录经过链接或装入点。" + _SETTINGS, 403)
            if not stat.S_ISDIR(entry.st_mode):
                raise NotADirectoryError()
        if path.resolve(strict=True) != path:
            raise FolderError("LINK", "目录实际位置与选择不一致。" + _SETTINGS, 403)
        with os.scandir(path) as entries:
            next(entries, None)
        if write:
            step = "write"
            _probe_write(path)
        return path
    except (OSError, RuntimeError) as exc:
        raise folder_error(step, exc) from None


def prepare_download_setting(cfg: dict[str, Any], value: str) -> None:
    """保存前验证，空路径跟随系统；保留用户明确选择的旧默认同名目录。"""
    raw = str(value or "").strip()
    previous = cfg.get("download_dir_mode", "")
    default = default_download_dir()
    use_default = not raw or (Path(raw) == default and previous != "custom") or Path(raw) == Path("download")
    path = check_folder(default if use_default else raw, create=True, write=True)
    cfg.update(download_dir=str(path), download_dir_mode="default" if use_default else "custom")


def picker_initial_dir(value: str) -> Path:
    try:
        return check_folder(value or default_download_dir())
    except (FolderError, OSError, RuntimeError):
        return Path.home()


def normalize_workbench_origin(raw_url: Any) -> str:
    """将工作站地址按 origin 规范化（保留非默认端口），拒绝路径/查询/片段/凭据/控制字符/反斜杠。"""
    text = str(raw_url or "").strip()
    if not text:
        return ""
    if any(ch in text for ch in ("\\", "\r", "\n", "\t", " ")) or any(ord(ch) < 32 for ch in text):
        return ""
    try:
        parsed = urlparse(text)
    except Exception:
        return ""
    if parsed.scheme not in ("http", "https"):
        return ""
    if not parsed.hostname or parsed.username or parsed.password:
        return ""
    if parsed.path not in ("", "/") or parsed.params or parsed.query or parsed.fragment:
        return ""
    try:
        port = parsed.port
    except ValueError:
        return ""
    host = parsed.hostname.lower()
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    default_port = 80 if parsed.scheme == "http" else 443
    if port is not None and port != default_port:
        return f"{parsed.scheme}://{host}:{port}"
    return f"{parsed.scheme}://{host}"


def is_legacy_polling_allowed() -> bool:
    """公网模式下强制隔离旧版 server.base_url 轮询与 ZIP 回传通道。"""
    if is_truthy(os.environ.get("BIDBOT_ALLOW_LEGACY_SERVER_POLLING", "false")):
        return True
    return False


CONFIG_FILE: Path = user_data_dir() / "config.toml"


# ─────────────────────────── 版本信息 ───────────────────────────


def _load_version_cfg() -> dict[str, str]:
    """从 version.cfg 读取应用元数据；缺失时返回默认值。"""
    defaults = {
        "app_name_en": "BidCopilot",
        "app_name_cn": "弈举投标助手",
        "version": "1.1.2",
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
DEFAULT_ARCHIVE_RETENTION_DAYS = 30


# config 字段的默认值（平坦结构，运行时使用）
DEFAULT_CONFIG: dict[str, Any] = {
    # 顶层独立企业内网工作站地址（按 origin 规范化，绝不写密码或覆盖 server.base_url）
    "workbench_url": "",
    # 服务器（历史可选项，公网模式下隔离回传）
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
    "popup_batch_max": 25,
    "download_dir": "",
    "download_dir_mode": "",
    "archive_retention_days": DEFAULT_ARCHIVE_RETENTION_DAYS,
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
    try:
        retention_days = int(runtime.get("archive_retention_days", DEFAULT_ARCHIVE_RETENTION_DAYS) or DEFAULT_ARCHIVE_RETENTION_DAYS)
        if retention_days < 1:
            retention_days = DEFAULT_ARCHIVE_RETENTION_DAYS
    except (TypeError, ValueError):
        retention_days = DEFAULT_ARCHIVE_RETENTION_DAYS

    flat.update({
        "workbench_url": normalize_workbench_origin(doc.get("workbench_url", "")),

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
        "download_dir": configured_download_dir(runtime),
        "download_dir_mode": runtime.get("download_dir_mode", ""),
        "archive_retention_days": retention_days,
        "ecp_headless": str(runtime.get("ecp_headless", flat["ecp_headless"])).lower(),
        "minimize_to_tray": str(runtime.get("minimize_to_tray", flat["minimize_to_tray"])).lower(),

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
    # 顶层独立工作站地址（绝不覆盖 [server].base_url，绝不写密码/令牌）
    doc["workbench_url"] = normalize_workbench_origin(cfg.get("workbench_url", ""))

    server = doc.setdefault("server", tomlkit.table())
    server["base_url"] = cfg.get("server_base_url", "")
    server["web_username"] = cfg.get("web_username", "")
    server["web_password"] = cfg.get("web_password", "")
    for obsolete in ("task_endpoint", "upload_endpoint", "callback_token"):
        if obsolete in server:
            del server[obsolete]

    account = doc.setdefault("account", tomlkit.table())
    account["ecp_username"] = cfg.get("ecp_username", "")
    account["ecp_password"] = cfg.get("ecp_password", "")
    account["ukey_pin"] = cfg.get("ukey_pin", "")

    runtime = doc.setdefault("runtime", tomlkit.table())
    runtime["page_click_delay_sec"] = cfg.get("page_click_delay_sec", 1)
    runtime["poll_interval_sec"] = int(cfg.get("poll_interval_sec", 10) or 10)
    runtime["poll_batch_limit"] = int(cfg.get("poll_batch_limit", 20) or 20)
    runtime["popup_batch_max"] = int(cfg.get("popup_batch_max", 25) or 25)
    runtime["download_dir"] = cfg.get("download_dir", "")
    runtime["download_dir_mode"] = cfg.get("download_dir_mode", "")
    try:
        retention = int(cfg.get("archive_retention_days", DEFAULT_ARCHIVE_RETENTION_DAYS) or DEFAULT_ARCHIVE_RETENTION_DAYS)
    except (TypeError, ValueError):
        retention = DEFAULT_ARCHIVE_RETENTION_DAYS
    runtime["archive_retention_days"] = max(1, retention)
    runtime["ecp_headless"] = str(cfg.get("ecp_headless", "true")).lower() == "true"
    runtime["minimize_to_tray"] = str(cfg.get("minimize_to_tray", "false")).lower() == "true"

    if "tasks" in doc:
        del doc["tasks"]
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
    cfg_path = user_data_dir() / "config.toml"
    if not cfg_path.exists():
        return _toml_to_flat({})
    try:
        doc = tomlkit.parse(cfg_path.read_text(encoding="utf-8"))
        return _toml_to_flat(doc)
    except Exception:
        return _toml_to_flat({})


def save_config(cfg: dict[str, Any]) -> None:
    """把平坦 dict 写回 config.toml，保留原有 TOML 注释与格式。"""
    prepare_download_setting(cfg, cfg.get("download_dir", ""))
    cfg_path = user_data_dir() / "config.toml"
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    if cfg_path.exists():
        try:
            doc = tomlkit.parse(cfg_path.read_text(encoding="utf-8"))
        except Exception:
            doc = tomlkit.document()
    else:
        doc = tomlkit.document()

    _apply_flat_to_toml(doc, cfg)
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


def save_workbench_url_only(workbench_url: str) -> str:
    """仅原子更新 config.toml 顶层 workbench_url，不动其他任何字段或密码。"""
    normalized = normalize_workbench_origin(workbench_url)
    cfg_path = user_data_dir() / "config.toml"
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    if cfg_path.exists():
        try:
            doc = tomlkit.parse(cfg_path.read_text(encoding="utf-8"))
        except Exception:
            doc = tomlkit.document()
    else:
        doc = tomlkit.document()
    doc["workbench_url"] = normalized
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
    return normalized


def is_truthy(value: Any) -> bool:
    """常见 bool 文本归一化：1/true/yes/on/是 → True。"""
    return str(value or "").strip().lower() in {"1", "true", "yes", "on", "开启", "是"}
