"""弈举投标助手 · 内网工作台会话桥接与后台分片静默送标引擎（纯标准库实现）。

严格遵循王立博 2026-12-21 20:00 升级版三仓交接契约（B1/B2）与机主确认口径：
1. 内存态持有 `helper_token`（上限 30 分钟），绝不落盘、绝不进日志、绝不返回给官网前端；
2. 仅直连可信企业局域网 / 本机可控模拟工作站 origin（禁代理、禁重定向、防 SSRF 到非工作站端口）；
3. 严格区分 P（可信官网）与 W（可信工作台）来源权限；
4. 后台静默送标严格按「点击 1 次去投标 = 创建 1 个写标项目（同分标多原包全部静默传进这 1 个写标项目后统一触发 1 次解析）」执行：
   - 防重键与单包分片标识彻底拆开（防撞车）：
     * 项目/分标批次级 `Idempotency-Key` = sha256(["project", notice_id, lot_code, sorted_archive_sha256s])，
       供建项 `POST /api/projects` 与整批解析 `POST /api/projects/{project_id}/parse` 共用，保证手抖连点/断网重传不重复建项、不重复扣费；
     * 每个原压缩包各自独立计算 `client_file_id` = sha256(["file", archive_sha256, archive_name])（若同批存在同名同哈希则追加序号防撞），
       供 `/api/projects/{project_id}/files/uploads/{init,chunks/{index},complete}` 使用，明确与项目级 `Idempotency-Key` 区分；
   - 所有原包上传完成后，统一触发 1 次 `POST /api/projects/{project_id}/parse`（带批次级 `Idempotency-Key`）；
   - 解析返回 HTTP 402（INSUFFICIENT_CREDITS）时仍静默按送标成功（status=submitted, parse_status=pending_credits）处理，绝不报错；
   - 途中遇 401（SESSION_REVOKED）或 403（PASSWORD_CHANGE_REQUIRED）暂停并保留既有 project_id 与已传完原包状态，重登/改密后自动续传；
5. 项目自动命名规则：
   - 仅 1 个原包时沿用单包规则：有完整分包名直接用分包名；纯序号（如 包01）拼成「项目简称 - 包01」；无分包直接用压缩包去后缀名；
   - 多个原包合并进同一项目时：优先「项目简称 - 分标名（共 N 个包）」或清晰分标/项目简称 + 包数提示，绝不含脏路径，兜底 1-200 字。
"""
from __future__ import annotations

import hashlib
import http.client
import ipaddress
import json
import logging
import os
import re
import socket
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import app_config
from local_tasks import ArchiveValidationError, LocalDownloadManager

logger = logging.getLogger(__name__)

MAX_HELPER_TOKEN_TTL_SEC = 30 * 60
DEFAULT_CHUNK_SIZE = 1024 * 1024  # 1 MiB

# 正式官网 + 本机开发官网 origin 白名单
DEFAULT_TRUSTED_PORTAL_ORIGINS = {
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:8080",
    "http://localhost:8080",
    "https://www.yijutoubiao.com",
    "https://yijutoubiao.com",
}

# 本机模拟/开发允许的工作站回环端口（严禁放行 58910 助手自身、58902 优泰、5173 前端、8080 官网、8090 本地存储、8091 模拟运营）
DEFAULT_LOCAL_WORKBENCH_PORTS = {8000, 8092, 8093, 18080, 18092}
FORBIDDEN_LOCAL_PORTS = {58910, 58902, 5173, 8080, 8090, 8091}

# 纯序号分包名匹配（如：包1、包01、第1包、第02分包、A01包、包A01、01、分包2、标包01）
_PURE_SEQ_PKG_RE = re.compile(
    r"^(?:"
    r"第?\s*[A-Za-z]?\d{1,4}\s*(?:分?包|标包|包件)"
    r"|(?:分?包|标包|包件)\s*[A-Za-z]?\d{1,4}"
    r"|[A-Za-z]?\d{1,4}\s*包"
    r"|包\s*[A-Za-z]?\d{1,4}"
    r"|\d{1,4}"
    r")$",
    re.IGNORECASE,
)


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _fmt_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_utc(value: Any) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def get_trusted_portal_origins() -> set[str]:
    origins = set(DEFAULT_TRUSTED_PORTAL_ORIGINS)
    extra = os.environ.get("BIDBOT_TRUSTED_PORTAL_ORIGINS", "")
    for item in extra.split(","):
        norm = app_config.normalize_workbench_origin(item)
        if norm:
            origins.add(norm)
    return origins


def is_trusted_portal_origin(origin: str | None) -> bool:
    if not origin or origin in ("*", "null"):
        return False
    norm = app_config.normalize_workbench_origin(origin)
    return bool(norm and norm == origin.strip().rstrip("/") and norm in get_trusted_portal_origins())


def _get_allowed_local_workbench_ports() -> set[int]:
    ports = set(DEFAULT_LOCAL_WORKBENCH_PORTS)
    extra = os.environ.get("BIDBOT_ALLOWED_WORKBENCH_PORTS", "")
    for item in extra.split(","):
        try:
            p = int(item.strip())
            if 1024 <= p <= 65535 and p not in FORBIDDEN_LOCAL_PORTS:
                ports.add(p)
        except ValueError:
            pass
    return ports


def _get_extra_trusted_workbench_origins() -> set[str]:
    out: set[str] = set()
    extra = os.environ.get("BIDBOT_TRUSTED_WORKBENCH_ORIGINS", "")
    for item in extra.split(","):
        norm = app_config.normalize_workbench_origin(item)
        if norm:
            out.add(norm)
    return out


_RFC1918_NETS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
)


def _is_rfc1918_ipv4(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return isinstance(ip_obj, ipaddress.IPv4Address) and any(ip_obj in net for net in _RFC1918_NETS)


def validate_workbench_origin(raw_url: Any) -> str:
    """严格校验目标工作站 origin（禁止路径/凭据/反斜杠/公网域名或 FakeIP/非工作站本地端口）。"""
    norm = app_config.normalize_workbench_origin(raw_url)
    if not norm:
        raise WorkbenchBridgeError(400, "INVALID_ORIGIN", "工作站地址格式无效，请填写合法的企业内网工作站地址")

    if norm in _get_extra_trusted_workbench_origins():
        return norm

    parsed = urlparse(norm)
    host = (parsed.hostname or "").lower()
    port = parsed.port or (443 if parsed.scheme == "https" else 80)

    # 1) 本机可控联调端口（仅开发/本机模拟工作站端口）
    if host in ("127.0.0.1", "localhost", "::1"):
        if port in FORBIDDEN_LOCAL_PORTS or port not in _get_allowed_local_workbench_ports():
            raise WorkbenchBridgeError(400, "INVALID_ORIGIN", "不允许连接该本地端口作为工作站地址")
        return norm

    # 2) IP 地址：仅允许严格 RFC1918 私有局域网 IPv4（拒绝公网 IP、198.18 FakeIP、链路本地 169.254.x.x、组播等）
    try:
        ip_obj = ipaddress.ip_address(host.strip("[]"))
        if _is_rfc1918_ipv4(ip_obj):
            return norm
        raise WorkbenchBridgeError(400, "INVALID_ORIGIN", "仅允许连接企业局域网私有地址工作站")
    except ValueError:
        pass

    # 3) 企业内网主机名：仅允许单标签主机名或明确内网后缀（绝不通过 DNS 放行任意公网域名，防 FakeIP/DNS 重绑定）
    if (
        "." not in host
        or host.endswith((".local", ".lan", ".internal", ".corp", ".intranet", ".home.arpa"))
    ):
        return norm

    raise WorkbenchBridgeError(400, "INVALID_ORIGIN", "工作站地址不在受信任的企业局域网范围内")


def is_trusted_workbench_origin(origin: str | None, active_workbench_url: str = "") -> bool:
    if not origin or origin in ("*", "null"):
        return False
    norm = app_config.normalize_workbench_origin(origin)
    if not norm or norm != origin.strip().rstrip("/"):
        return False
    if active_workbench_url and norm == app_config.normalize_workbench_origin(active_workbench_url):
        return True
    try:
        validate_workbench_origin(norm)
        return True
    except WorkbenchBridgeError:
        return False


def _sanitize_name_segment(raw: str) -> str:
    """去除任何潜在脏路径分隔符与多余空白，仅保留干净可读片段。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    if "/" in text or "\\" in text:
        text = Path(text.replace("\\", "/")).name
    text = re.sub(r"[\\/:*?\"<>|]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _short_project_name(notice_title: str, lot_name: str = "") -> str:
    """从标名或公告标题提炼简洁可读的项目简称（用于 `项目简称 - 包01` 或多包合并命名）。"""
    source = _sanitize_name_segment(lot_name) or _sanitize_name_segment(notice_title)
    if not source:
        return "投标项目"
    # 去掉常见公告后缀及重复的包数括号提示以更简洁
    cleaned = re.sub(r"[（(]\s*(?:含|共)\s*\d+\s*个原?包\s*[）)]$", "", source).strip()
    cleaned = re.sub(r"(?:公开)?(?:招标|采购|竞争性谈判|询价)(?:公告|文件)$", "", cleaned).strip(" -—_：:（）()")
    if not cleaned:
        cleaned = source
    if len(cleaned) > 48:
        cleaned = cleaned[:48].rstrip(" -—_：:")
    return cleaned


def is_pure_sequence_package_name(package_name: str) -> bool:
    text = str(package_name or "").strip()
    if not text:
        return False
    return bool(_PURE_SEQ_PKG_RE.fullmatch(text))


def build_bid_project_name(
    *,
    notice_title: str = "",
    lot_name: str = "",
    package_name: str = "",
    archive_name: str = "",
    archive_names: list[str] | None = None,
    archive_count: int | None = None,
) -> str:
    """生成写标项目名称（安全兜底 1-200 字，不含脏路径）：
    1. 仅 1 个原包时沿用单包规则：
       - 有完整具体分包名（非纯序号）→ 直接用分包名；
       - 仅有纯序号（如 包1/包01/第1包/A01包）→ 拼成 `项目简称 - 包01`；
       - 无分包信息 → 直接使用原始压缩包名称（去掉末尾压缩包后缀）。
    2. 多个原包合并进同一项目时：
       - 同时有公告标题与分标名 → `项目简称 - 分标名（共 N 个包）`（若标题已包含分标名则不重复拼接）；
       - 仅有分标名或项目简称 → `{名称}（共 N 个包）`；
       - 均缺失时回退首包名去后缀 + `（共 N 个包）`。
    """
    names = [_sanitize_name_segment(n) for n in (archive_names or []) if _sanitize_name_segment(n)]
    raw_archive = _sanitize_name_segment(archive_name) or (names[0] if names else "")
    count = archive_count if archive_count is not None else max(1, len(names) if names else (1 if raw_archive else 1))
    lot = _sanitize_name_segment(lot_name)
    title = _sanitize_name_segment(notice_title)
    pkg = _sanitize_name_segment(package_name)

    if count > 1:
        short_notice = _short_project_name(title, "") if title else ""
        if short_notice and lot:
            if lot in short_notice:
                base = short_notice
            elif short_notice in lot:
                base = lot
            else:
                base = f"{short_notice} - {lot}"
        elif lot:
            base = lot
        elif short_notice:
            base = short_notice
        elif raw_archive:
            base = re.sub(r"\.(?:tar\.gz|zip|rar|7z|tgz)$", "", raw_archive, flags=re.IGNORECASE).strip()
        else:
            base = "投标项目"
        suffix = f"（共 {count} 个包）"
        max_base_len = 200 - len(suffix)
        if len(base) > max_base_len:
            base = base[:max_base_len].rstrip(" -—_：:")
        result = f"{base or '投标项目'}{suffix}"
    elif pkg:
        if is_pure_sequence_package_name(pkg):
            short = _short_project_name(title, lot)
            result = f"{short} - {pkg}"
        else:
            result = pkg
    elif raw_archive:
        result = re.sub(r"\.(?:tar\.gz|zip|rar|7z|tgz)$", "", raw_archive, flags=re.IGNORECASE).strip()
    else:
        result = lot or title or "投标项目"

    result = re.sub(r"\s+", " ", result).strip()
    if not result:
        result = "投标项目"
    if len(result) > 200:
        result = result[:200].rstrip()
    return result


def build_project_idempotency_key(
    notice_id: str,
    lot_code: str,
    archive_sha256s: list[str],
) -> str:
    """项目/分标批次级 Idempotency-Key（对齐博哥 20:00 升级版 B2）：
    由 `["project", notice_id, lot_code, sorted_archive_sha256s]` 计算 64 位小写 SHA-256。
    建项 `POST /api/projects` 与整批解析 `POST /api/projects/{project_id}/parse` 共用此键，
    明确与单原包 `client_file_id` 拆开防撞车。
    """
    sorted_hashes = sorted(str(s or "").strip().lower() for s in archive_sha256s if str(s or "").strip())
    payload = [
        "project",
        str(notice_id or "").strip(),
        str(lot_code or "").strip(),
        sorted_hashes,
    ]
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest().lower()


def build_archive_client_file_id(
    archive_sha256: str,
    archive_name: str = "",
    occurrence: int = 0,
) -> str:
    """单个原压缩包的独立 client_file_id（对齐博哥 20:00 升级版 B2）：
    按该单个原包的 SHA-256 与文件名确定性计算 64 位小写 SHA-256（满足 [A-Za-z0-9_-]{1,64}），
    通过独立域前缀 `"file"` 确保与项目级 `Idempotency-Key` 永不撞车，且同项目多原包互不相同。
    """
    clean_name = _sanitize_name_segment(archive_name)
    payload: list[Any] = [
        "file",
        str(archive_sha256 or "").strip().lower(),
        clean_name,
    ]
    if occurrence > 0:
        payload.append(int(occurrence))
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest().lower()


def build_idempotency_key(
    notice_id: str,
    lot_code: str,
    package_name: str,
    archive_sha256: str,
) -> str:
    """兼容别名：按单包摘要生成项目级 Idempotency-Key（保留兼容旧调用方）。"""
    _ = package_name
    return build_project_idempotency_key(notice_id, lot_code, [archive_sha256])


class WorkbenchBridgeError(Exception):
    def __init__(self, http_status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.http_status = http_status
        self.code = code
        self.message = message


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise WorkbenchBridgeError(502, "REDIRECT_BLOCKED", "工作站返回异常重定向，已拒绝连接")


def _http_request_json(
    method: str,
    url: str,
    *,
    json_body: dict[str, Any] | None = None,
    raw_body: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
) -> tuple[int, dict[str, Any]]:
    """直连工作站 HTTP(S) 请求：禁用系统代理、禁止重定向、不打印凭据。"""
    req_headers: dict[str, str] = {"Accept": "application/json"}
    if headers:
        req_headers.update(headers)

    data: bytes | None = None
    if json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    elif raw_body is not None:
        data = raw_body
        req_headers.setdefault("Content-Type", "application/octet-stream")

    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        _NoRedirectHandler(),
    )
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with opener.open(req, timeout=timeout) as resp:
            status = int(getattr(resp, "status", 200))
            body_bytes = resp.read(4 * 1024 * 1024)
            if not body_bytes:
                return status, {}
            try:
                parsed = json.loads(body_bytes.decode("utf-8"))
                return status, parsed if isinstance(parsed, dict) else {"data": parsed}
            except ValueError:
                return status, {}
    except WorkbenchBridgeError:
        raise
    except urllib.error.HTTPError as exc:
        status = int(exc.code)
        try:
            err_bytes = exc.read(1024 * 1024)
            parsed = json.loads(err_bytes.decode("utf-8")) if err_bytes else {}
            if not isinstance(parsed, dict):
                parsed = {}
        except Exception:
            parsed = {}
        return status, parsed
    except (socket.timeout, TimeoutError):
        raise WorkbenchBridgeError(504, "WORKBENCH_TIMEOUT", "连接企业内网工作站超时，请确认已接入企业网络")
    except (urllib.error.URLError, http.client.HTTPException, OSError):
        raise WorkbenchBridgeError(504, "WORKBENCH_UNREACHABLE", "无法连接企业内网工作站，请检查企业网络连接")


def _extract_error(status: int, payload: dict[str, Any], default_code: str, default_msg: str) -> WorkbenchBridgeError:
    code = str(payload.get("code") or "").strip()
    msg = str(payload.get("message") or "").strip()
    detail = payload.get("detail")
    if isinstance(detail, dict):
        code = code or str(detail.get("code") or "").strip()
        msg = msg or str(detail.get("message") or "").strip()
    elif isinstance(detail, str) and not msg:
        msg = detail.strip()
    return WorkbenchBridgeError(status, code or default_code, msg or default_msg)


class WorkbenchSessionManager:
    """内存态工作台会话管理器：helper_token 仅驻留内存，上限 30 分钟，绝不落盘、绝不返回官网。"""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._authenticated: bool = False
        self._workbench_url: str = ""
        self._user: dict[str, Any] | None = None
        self._must_change_password: bool = False
        self._expires_at: datetime | None = None
        self._helper_token: str = ""
        self._epoch: int = 0

    def _clear_locked(self) -> None:
        self._authenticated = False
        self._user = None
        self._must_change_password = False
        self._expires_at = None
        self._helper_token = ""

    def _check_expiry_locked(self) -> None:
        if self._authenticated and self._expires_at is not None and _now_utc() >= self._expires_at:
            self._clear_locked()

    def get_active_workbench_url(self) -> str:
        with self._lock:
            self._check_expiry_locked()
            if self._workbench_url:
                return self._workbench_url
        cfg = app_config.load_config()
        return str(cfg.get("workbench_url") or "")

    def get_session_summary(self) -> dict[str, Any]:
        """返回给 P/W 的会话摘要（严禁包含 helper_token）。"""
        with self._lock:
            self._check_expiry_locked()
            if not self._authenticated or not self._helper_token:
                saved_url = self._workbench_url or str(app_config.load_config().get("workbench_url") or "")
                return {
                    "authenticated": False,
                    "workbench_url": saved_url,
                    "user": None,
                    "must_change_password": False,
                    "expires_at": None,
                }
            return {
                "authenticated": True,
                "workbench_url": self._workbench_url,
                "user": dict(self._user) if self._user else None,
                "must_change_password": bool(self._must_change_password),
                "expires_at": _fmt_utc(self._expires_at) if self._expires_at else None,
            }

    def snapshot_credentials(self) -> tuple[str, str, dict[str, Any], bool, int]:
        """仅供内部后台送标线程读取当前内存令牌与 epoch。"""
        with self._lock:
            self._check_expiry_locked()
            if not self._authenticated or not self._helper_token or not self._workbench_url or not self._user:
                raise WorkbenchBridgeError(401, "SESSION_REVOKED", "工作台未登录或会话已失效，请重新登录")
            return (
                self._workbench_url,
                self._helper_token,
                dict(self._user),
                bool(self._must_change_password),
                self._epoch,
            )

    def invalidate_if_epoch(self, epoch: int) -> None:
        """旧请求迟到的 401 不可清除新会话。"""
        with self._lock:
            if self._epoch == epoch:
                self._clear_locked()

    def _cap_expiry(self, raw_expires_at: Any) -> datetime:
        max_exp = _now_utc() + timedelta(seconds=MAX_HELPER_TOKEN_TTL_SEC)
        parsed = _parse_utc(raw_expires_at)
        if parsed is None or parsed > max_exp:
            return max_exp
        return parsed

    def login(self, workbench_url: str, username: str, password: str) -> dict[str, Any]:
        """P POST /workbench/login：直连工作站验密，内存存 helper_token，返回摘要 + sso_ticket（不含 helper_token）。"""
        origin = validate_workbench_origin(workbench_url)
        uname = str(username or "").strip()
        pwd = str(password or "")
        if not uname or not pwd:
            raise WorkbenchBridgeError(400, "INVALID_REQUEST", "请输入账号和密码")

        try:
            status, data = _http_request_json(
                "POST",
                f"{origin}/api/auth/helper-login",
                json_body={"username": uname, "password": pwd},
                timeout=12.0,
            )
        finally:
            # 立即清除局部变量引用，绝不记录或落盘密码
            pwd = ""

        if status != 200:
            if status == 401:
                raise _extract_error(401, data, "INVALID_CREDENTIALS", "账号或密码错误")
            if status == 403:
                raise _extract_error(403, data, "FORBIDDEN", "当前账号暂无法登录工作台")
            raise _extract_error(status, data, "LOGIN_FAILED", "工作台登录失败，请稍后重试")

        helper_token = str(data.get("helper_token") or "").strip()
        sso_ticket = str(data.get("sso_ticket") or "").strip()
        user = data.get("user")
        if not helper_token or not isinstance(user, dict) or not user.get("username"):
            raise WorkbenchBridgeError(502, "INVALID_WORKBENCH_RESPONSE", "工作站返回登录凭证无效")

        must_change = bool(data.get("must_change_password", False))
        expires_at = self._cap_expiry(data.get("expires_at"))
        ticket_ttl = int(data.get("ticket_expires_in") or 30)

        with self._lock:
            self._epoch += 1
            self._authenticated = True
            self._workbench_url = origin
            self._user = {"id": user.get("id"), "username": str(user.get("username"))}
            self._must_change_password = must_change
            self._expires_at = expires_at
            self._helper_token = helper_token

        try:
            app_config.save_workbench_url_only(origin)
        except Exception:
            logger.warning("保存 workbench_url 到 config.toml 失败")

        summary = self.get_session_summary()
        summary["sso_ticket"] = sso_ticket
        summary["ticket_expires_in"] = ticket_ttl
        return summary

    def sync_session(self, request_origin: str, workbench_url: str, helper_token: str, expires_at: Any = None) -> dict[str, Any]:
        """W POST /workbench/session/sync：校验 Origin 与 workbench_url 一致，再调 GET /api/auth/me 验真。"""
        origin = validate_workbench_origin(workbench_url)
        norm_req_origin = app_config.normalize_workbench_origin(request_origin)
        if not norm_req_origin or norm_req_origin != origin:
            raise WorkbenchBridgeError(403, "ORIGIN_DENIED", "来源与工作站地址不一致，拒绝同步")

        token = str(helper_token or "").strip()
        if not token:
            raise WorkbenchBridgeError(400, "INVALID_REQUEST", "缺少工作台会话令牌")

        status, data = _http_request_json(
            "GET",
            f"{origin}/api/auth/me",
            headers={"X-Helper-Token": token},
            timeout=8.0,
        )
        if status != 200:
            raise _extract_error(status if status in (401, 403) else 401, data, "SESSION_REVOKED", "工作台令牌核验失败")

        user = data.get("user") if isinstance(data.get("user"), dict) else data
        if not isinstance(user, dict) or not user.get("username"):
            raise WorkbenchBridgeError(502, "INVALID_WORKBENCH_RESPONSE", "工作站返回用户信息无效")

        must_change = bool(data.get("must_change_password", False))
        exp = self._cap_expiry(expires_at or data.get("expires_at"))

        with self._lock:
            self._epoch += 1
            self._authenticated = True
            self._workbench_url = origin
            self._user = {"id": user.get("id"), "username": str(user.get("username"))}
            self._must_change_password = must_change
            self._expires_at = exp
            self._helper_token = token

        try:
            app_config.save_workbench_url_only(origin)
        except Exception:
            pass

        return {"authenticated": True}

    def request_sso_ticket(self) -> dict[str, Any]:
        """P POST /workbench/sso-ticket：凭有效内存 helper_token 换取 30 秒一次性门票。"""
        origin, token, _user, _must_change, epoch = self.snapshot_credentials()
        status, data = _http_request_json(
            "POST",
            f"{origin}/api/auth/sso-ticket",
            json_body={},
            headers={"X-Helper-Token": token},
            timeout=10.0,
        )
        if status == 401:
            self.invalidate_if_epoch(epoch)
            raise _extract_error(401, data, "SESSION_REVOKED", "会话已失效，请重新登录")
        if status != 200:
            raise _extract_error(status, data, "SSO_TICKET_FAILED", "获取免登门票失败")
        ticket = str(data.get("sso_ticket") or "").strip()
        if not ticket:
            raise WorkbenchBridgeError(502, "INVALID_WORKBENCH_RESPONSE", "工作站未返回有效免登门票")
        return {
            "sso_ticket": ticket,
            "ticket_expires_in": int(data.get("ticket_expires_in") or 30),
            "workbench_url": origin,
        }

    def logout(self) -> dict[str, Any]:
        """P/W POST /workbench/logout：通知目标工作站撤权并清空内存会话（幂等）。"""
        with self._lock:
            origin = self._workbench_url
            token = self._helper_token
            self._epoch += 1
            self._clear_locked()

        if origin and token:
            try:
                _http_request_json(
                    "POST",
                    f"{origin}/api/auth/logout",
                    json_body={},
                    headers={"X-Helper-Token": token},
                    timeout=5.0,
                )
            except Exception:
                pass
        return {"authenticated": False}


class SendBidManager:
    """后台分片静默送标调度器：严格按「点击 1 次去投标 = 创建 1 个写标项目，同分标多原包全部静默传进这 1 个项目后统一触发 1 次解析」。

    - 建项与整批解析共用项目/分标批次级 `Idempotency-Key`；
    - 每个原包分片上传使用各自独立的 `client_file_id`（与项目级 `Idempotency-Key` 明确拆开防撞车）；
    - 解析返回 HTTP 402（INSUFFICIENT_CREDITS）静默按 submitted / parse_status=pending_credits 结束，绝不报错。
    """

    def __init__(
        self,
        session_mgr: WorkbenchSessionManager,
        task_manager: LocalDownloadManager,
    ) -> None:
        self._session_mgr = session_mgr
        self._task_manager = task_manager
        self._lock = threading.RLock()
        self._jobs: dict[str, dict[str, Any]] = {}
        # (workbench_url, user_id, project_idempotency_key) -> job_id，用于本机并发防重与断点续传
        self._dedupe_index: dict[tuple[str, str, str], str] = {}

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(str(job_id or "").strip())
            if not job:
                return None
            archives = job.get("archives") or []
            archives_public = [
                {
                    "archive_id": it["archive_id"],
                    "archive_name": it["archive_name"],
                    "client_file_id": it["client_file_id"],
                    "file_id": it.get("file_id"),
                    "size": int(it["size"]),
                    "sha256": it["sha256"],
                    "status": it["status"],
                }
                for it in archives
            ]
            uploaded_count = sum(1 for it in archives if it["status"] == "uploaded")
            pid = job.get("project_id")
            return {
                "job_id": job["job_id"],
                "status": job["status"],
                "progress": job["progress"],
                "project_id": pid,
                "project_name": job["project_name"],
                "project_url": f"/projects/{pid}/tender" if pid else None,
                "run_id": job.get("run_id"),
                "parse_status": job.get("parse_status") or "pending",
                "idempotency_key": job["project_idempotency_key"],
                "project_count": 1,
                "completed_count": 1 if job["status"] == "submitted" else 0,
                "archive_count": len(archives),
                "uploaded_count": uploaded_count,
                "archives": archives_public,
                "error": job["error"],
                "workbench_url": job["workbench_url"],
            }

    def enqueue_send_bid(self, payload: dict[str, Any]) -> dict[str, Any]:
        origin, _token, user, must_change, epoch = self._session_mgr.snapshot_credentials()
        if must_change:
            raise WorkbenchBridgeError(403, "PASSWORD_CHANGE_REQUIRED", "首次登录需先在工作台修改密码后再送标")

        local_task_id = str(payload.get("local_task_id") or "").strip()
        raw_archive_ids = payload.get("archive_ids")
        archive_ids: list[str] = []
        if isinstance(raw_archive_ids, list):
            archive_ids = [str(x).strip() for x in raw_archive_ids if str(x).strip()]
        elif payload.get("archive_id"):
            archive_ids = [str(payload.get("archive_id")).strip()]

        req_notice_id = "" if payload.get("notice_id") is None else str(payload.get("notice_id")).strip()
        req_lot_code = str(payload.get("lot_code") or "").strip()
        req_lot_name = str(payload.get("lot_name") or "").strip()
        req_notice_title = str(payload.get("notice_title") or payload.get("project_name") or "").strip()
        req_package_name = str(payload.get("package_name") or "").strip()

        task_info, verified_archives = self._task_manager.verify_archives_for_send(
            local_task_id=local_task_id,
            archive_ids=archive_ids or None,
            notice_id=req_notice_id,
            lot_code=req_lot_code,
            package_name=req_package_name,
        )

        effective_notice_id = req_notice_id or ("" if task_info.get("notice_id") is None else str(task_info.get("notice_id")))
        effective_lot_code = req_lot_code or str(task_info.get("lot_code") or "")
        effective_lot_name = req_lot_name or str(task_info.get("lot_name") or "")
        effective_notice_title = req_notice_title or str(task_info.get("notice_title") or "")

        # 1) 计算项目/分标批次级 Idempotency-Key（建项与整批解析共用）
        project_idem_key = build_project_idempotency_key(
            effective_notice_id,
            effective_lot_code,
            [arc["sha256"] for arc in verified_archives],
        )

        # 2) 为每个原压缩包独立计算各自的 client_file_id（与项目级 Idempotency-Key 明确拆开防撞车）
        archive_plans: list[dict[str, Any]] = []
        seen_file_keys: dict[tuple[str, str], int] = {}
        for arc in verified_archives:
            sig = (arc["sha256"].lower(), _sanitize_name_segment(arc["archive_name"]))
            occ = seen_file_keys.get(sig, 0)
            seen_file_keys[sig] = occ + 1
            cfid = build_archive_client_file_id(arc["sha256"], arc["archive_name"], occurrence=occ)
            archive_plans.append({
                "archive_id": arc["archive_id"],
                "archive_name": arc["archive_name"],
                "path": arc["path"],
                "size": int(arc["size"]),
                "sha256": arc["sha256"],
                "package_name": str(arc.get("package_name") or "").strip(),
                "client_file_id": cfid,
                "file_id": None,
                "status": "pending",
            })

        # 3) 生成单一写标项目名称（单包沿用单包规则，多包清晰标注包数且无脏路径）
        single_pkg_name = archive_plans[0]["package_name"] if len(archive_plans) == 1 else ""
        project_name = build_bid_project_name(
            notice_title=effective_notice_title,
            lot_name=effective_lot_name,
            package_name=single_pkg_name,
            archive_name=archive_plans[0]["archive_name"],
            archive_names=[it["archive_name"] for it in archive_plans],
            archive_count=len(archive_plans),
        )

        user_key = str(user.get("id") or user.get("username") or "")
        dedupe_key = (origin, user_key, project_idem_key)

        with self._lock:
            existing_id = self._dedupe_index.get(dedupe_key)
            resume_project_id: str | None = None
            if existing_id and existing_id in self._jobs:
                existing = self._jobs[existing_id]
                if existing["status"] in ("queued", "creating", "uploading"):
                    return {"job_id": existing_id, "status": existing["status"]}
                if existing["status"] == "submitted" and existing.get("session_epoch") == epoch:
                    return {"job_id": existing_id, "status": "submitted"}
                # 之前失败（如 401 撤权 / 403 改密 / 断网）且同账号同站重提：保留既有 project_id 与已传完原包续传
                if existing["status"] == "failed":
                    resume_project_id = existing.get("project_id")
                    prev_by_cfid = {it["client_file_id"]: it for it in (existing.get("archives") or [])}
                    for it in archive_plans:
                        prev = prev_by_cfid.get(it["client_file_id"])
                        if prev and prev.get("status") == "uploaded":
                            it["status"] = "uploaded"
                            it["file_id"] = prev.get("file_id")

            job_id = f"job_{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}_{uuid.uuid4().hex[:8]}"
            job = {
                "job_id": job_id,
                "status": "queued",
                "progress": 0,
                "project_id": resume_project_id,
                "project_name": project_name,
                "project_idempotency_key": project_idem_key,
                "run_id": None,
                "parse_status": "pending",
                "error": None,
                "archive_count": len(archive_plans),
                "workbench_url": origin,
                "user_key": user_key,
                "session_epoch": epoch,
                "archives": archive_plans,
            }
            self._jobs[job_id] = job
            self._dedupe_index[dedupe_key] = job_id

        t = threading.Thread(target=self._run_job, args=(job_id,), name=f"SendBid-{job_id}", daemon=True)
        t.start()
        return {"job_id": job_id, "status": "queued"}

    def _update_job(self, job_id: str, **updates: Any) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                job.update(updates)

    def _update_archive(self, job_id: str, archive_idx: int, **updates: Any) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None and 0 <= archive_idx < len(job["archives"]):
                job["archives"][archive_idx].update(updates)

    def _run_job(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            archives_snap = [dict(it) for it in job["archives"]]
            project_id: str | None = job.get("project_id")
            project_name: str = job["project_name"]
            project_idem_key: str = job["project_idempotency_key"]

        try:
            origin, token, _user, must_change, epoch = self._session_mgr.snapshot_credentials()
            if must_change:
                raise WorkbenchBridgeError(403, "PASSWORD_CHANGE_REQUIRED", "首次登录需先在工作台修改密码后再送标")
        except WorkbenchBridgeError as exc:
            self._update_job(
                job_id,
                status="failed",
                error={"http_status": exc.http_status, "code": exc.code, "message": exc.message},
            )
            return

        auth_headers = {"X-Helper-Token": token}

        def _handle_http_failure(status: int, data: dict[str, Any], default_code: str, default_msg: str) -> None:
            err = _extract_error(status, data, default_code, default_msg)
            if status == 401:
                self._session_mgr.invalidate_if_epoch(epoch)
            raise err

        total_bytes_all = max(1, sum(max(1, int(it["size"])) for it in archives_snap))
        uploaded_bytes_all = 0
        current_idx = -1

        try:
            # Step 1: 严格只建 1 个写标项目（使用项目/分标批次级 Idempotency-Key）
            self._update_job(job_id, status="creating", progress=5)
            if not project_id:
                st, data = _http_request_json(
                    "POST",
                    f"{origin}/api/projects",
                    json_body={"name": project_name, "mode": "write"},
                    headers={**auth_headers, "Idempotency-Key": project_idem_key},
                    timeout=15.0,
                )
                if st not in (200, 201):
                    _handle_http_failure(st, data, "CREATE_PROJECT_FAILED", "工作站创建写标项目失败")
                project_id = str(data.get("project_id") or data.get("id") or "").strip()
                if not project_id:
                    raise WorkbenchBridgeError(502, "INVALID_WORKBENCH_RESPONSE", "工作站未返回有效 project_id")
                self._update_job(job_id, project_id=project_id, progress=10)

            # Step 2: 将该项目下全部原压缩包依次分片上传至同 1 个 project_id（各自使用独立 client_file_id）
            self._update_job(job_id, status="uploading")
            for idx, item in enumerate(archives_snap):
                current_idx = idx
                file_path: Path = item["path"]
                file_size: int = int(item["size"])
                file_sha: str = item["sha256"]
                filename: str = item["archive_name"]
                client_file_id: str = item["client_file_id"]

                # 续传时，已在前次上传成功的原包直接跳过
                if item.get("status") == "uploaded":
                    uploaded_bytes_all += file_size
                    pct = min(95, 10 + int(85 * uploaded_bytes_all / total_bytes_all))
                    self._update_job(job_id, progress=pct)
                    continue

                self._update_archive(job_id, idx, status="uploading")
                init_url = f"{origin}/api/projects/{project_id}/files/uploads/init"
                st, init_data = _http_request_json(
                    "POST",
                    init_url,
                    json_body={
                        "filename": filename,
                        "relative_path": filename,
                        "file_size": file_size,
                        "chunk_size": DEFAULT_CHUNK_SIZE,
                        "file_sha256": file_sha,
                        "client_file_id": client_file_id,
                    },
                    headers=auth_headers,
                    timeout=15.0,
                )
                if st not in (200, 201):
                    _handle_http_failure(st, init_data, "UPLOAD_INIT_FAILED", "初始化分片上传失败")

                upload_status = str(init_data.get("status") or "").lower()
                file_id: str | None = None
                if upload_status == "completed":
                    res_obj = init_data.get("result")
                    if isinstance(res_obj, dict) and res_obj.get("file_id"):
                        file_id = str(res_obj["file_id"])
                    uploaded_bytes_all += file_size
                    pct = min(95, 10 + int(85 * uploaded_bytes_all / total_bytes_all))
                    self._update_job(job_id, progress=pct)
                else:
                    upload_id = str(init_data.get("upload_id") or "").strip()
                    chunk_size = int(init_data.get("chunk_size") or DEFAULT_CHUNK_SIZE)
                    total_chunks = int(init_data.get("total_chunks") or max(1, (file_size + chunk_size - 1) // chunk_size))
                    received_chunks = set(int(c) for c in (init_data.get("received_chunks") or []))

                    if not upload_id:
                        raise WorkbenchBridgeError(502, "INVALID_WORKBENCH_RESPONSE", "工作站未返回 upload_id")

                    with open(file_path, "rb") as fh:
                        for chunk_idx in range(total_chunks):
                            offset = chunk_idx * chunk_size
                            fh.seek(offset)
                            chunk_bytes = fh.read(chunk_size)
                            if chunk_idx in received_chunks:
                                uploaded_bytes_all += len(chunk_bytes)
                                pct = min(95, 10 + int(85 * uploaded_bytes_all / total_bytes_all))
                                self._update_job(job_id, progress=pct)
                                continue

                            put_url = f"{origin}/api/projects/{project_id}/files/uploads/{upload_id}/chunks/{chunk_idx}"
                            st, put_data = _http_request_json(
                                "PUT",
                                put_url,
                                raw_body=chunk_bytes,
                                headers={**auth_headers, "Content-Type": "application/octet-stream"},
                                timeout=30.0,
                            )
                            if st not in (200, 201):
                                _handle_http_failure(st, put_data, "UPLOAD_CHUNK_FAILED", "分片上传失败")
                            uploaded_bytes_all += len(chunk_bytes)
                            pct = min(95, 10 + int(85 * uploaded_bytes_all / total_bytes_all))
                            self._update_job(job_id, progress=pct)

                    complete_url = f"{origin}/api/projects/{project_id}/files/uploads/{upload_id}/complete"
                    st, comp_data = _http_request_json(
                        "POST",
                        complete_url,
                        headers=auth_headers,
                        timeout=30.0,
                    )
                    if st not in (200, 201):
                        _handle_http_failure(st, comp_data, "UPLOAD_COMPLETE_FAILED", "合并原包文件失败")
                    if isinstance(comp_data, dict) and comp_data.get("file_id"):
                        file_id = str(comp_data["file_id"])

                self._update_archive(job_id, idx, status="uploaded", file_id=file_id)

            # Step 3: 全部原包上传完成后，统一触发 1 次整批解析（共用项目/分标批次级 Idempotency-Key）
            current_idx = -1
            parse_url = f"{origin}/api/projects/{project_id}/parse"
            run_id: str | None = None
            parse_status = "pending_parse"
            try:
                st, parse_data = _http_request_json(
                    "POST",
                    parse_url,
                    headers={**auth_headers, "Idempotency-Key": project_idem_key},
                    timeout=15.0,
                )
                if st in (200, 202):
                    val = parse_data.get("run_id")
                    run_id = str(val) if val else None
                    parse_status = "parsing"
                elif st == 402:
                    # 计费边界：积分不足时静默按送标成功（submitted / pending_credits）结束，绝不在官网弹积分/充值提示！
                    run_id = None
                    parse_status = "pending_credits"
                elif st == 401:
                    _handle_http_failure(st, parse_data, "SESSION_REVOKED", "会话已失效，请重新登录")
                elif st == 403 and str(parse_data.get("code") or "") == "PASSWORD_CHANGE_REQUIRED":
                    _handle_http_failure(st, parse_data, "PASSWORD_CHANGE_REQUIRED", "首次登录需先在工作台修改密码")
                else:
                    # 全部原包已入库，解析异常仍视为送标成功，由工作台展示待解析态
                    run_id = None
                    parse_status = "pending_parse"
            except WorkbenchBridgeError as exc:
                if exc.http_status == 401 or exc.code == "PASSWORD_CHANGE_REQUIRED":
                    raise
                run_id = None
                parse_status = "pending_parse"

            self._update_job(
                job_id,
                status="submitted",
                progress=100,
                project_id=project_id,
                run_id=run_id,
                parse_status=parse_status,
                error=None,
            )
        except WorkbenchBridgeError as exc:
            if current_idx >= 0:
                self._update_archive(job_id, current_idx, status="failed")
            self._update_job(
                job_id,
                status="failed",
                error={
                    "http_status": exc.http_status,
                    "code": exc.code,
                    "message": exc.message,
                },
            )
        except Exception:
            logger.warning("后台静默送标发生未预期异常 job_id=%s", job_id)
            if current_idx >= 0:
                self._update_archive(job_id, current_idx, status="failed")
            self._update_job(
                job_id,
                status="failed",
                error={
                    "http_status": 500,
                    "code": "SEND_BID_ERROR",
                    "message": "送标过程中发生异常，请稍后重试",
                },
            )
