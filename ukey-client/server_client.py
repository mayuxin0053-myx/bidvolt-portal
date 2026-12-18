"""后台服务 HTTP 客户端。

封装与 bid-copilot 服务端的 session 登录、任务拉取、文件回调上传、
失败上报等交互。不依赖任何 UI 框架。

大文件上传采用分片上传 + 断点续传：
- 文件大小 > CHUNKED_UPLOAD_THRESHOLD(50 MB) 自动走分片
- 每块 CHUNK_SIZE(5 MB)
- 本地缓存 upload_id 到 {APPDATA}/BidCopilot/upload_sessions/{task_id}.json
- 启动时如缓存与当前文件 MD5 / 大小一致，自动从上次中断处续传
- 服务端会话过期（401/302）自动重登录并重试
"""
from __future__ import annotations

import hashlib
import json
import logging
import shutil
import zipfile
from datetime import datetime

from app_config import DEFAULT_TASK_ENDPOINT, DEFAULT_UPLOAD_ENDPOINT, APP_VERSION, user_data_dir
from pathlib import Path
from typing import Any

import requests


logger = logging.getLogger(__name__)


# ─────────────────────────── 分片上传常量 ───────────────────────────

CHUNKED_UPLOAD_THRESHOLD = 50 * 1024 * 1024  # 大于该阈值走分片上传
CHUNK_SIZE = 5 * 1024 * 1024                  # 每个分片 5 MB
CHUNK_UPLOAD_TIMEOUT = 120                    # 单个分片上传超时（秒）


def _upload_session_cache_path(task_id: str) -> Path:
    """分片上传会话在本地的缓存文件路径。"""
    d = user_data_dir() / "upload_sessions"
    d.mkdir(parents=True, exist_ok=True)
    # task_id 应为整数字符串，兜底做个去除非法字符
    safe = "".join(c for c in str(task_id) if c.isalnum() or c in "-_") or "task"
    return d / f"{safe}.json"


def _load_upload_cache(task_id: str) -> dict[str, Any] | None:
    p = _upload_session_cache_path(task_id)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        logger.warning("读取上传会话缓存失败 %s: %s", p, e)
        return None


def _save_upload_cache(
    task_id: str, upload_id: str, file_md5: str, file_size: int, total_chunks: int,
) -> None:
    p = _upload_session_cache_path(task_id)
    try:
        p.write_text(
            json.dumps({
                "task_id": task_id,
                "upload_id": upload_id,
                "file_md5": file_md5,
                "file_size": file_size,
                "total_chunks": total_chunks,
                "chunk_size": CHUNK_SIZE,
                "created_at": datetime.utcnow().isoformat(),
            }, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception as e:
        logger.warning("写入上传会话缓存失败 %s: %s", p, e)


def _delete_upload_cache(task_id: str) -> None:
    try:
        _upload_session_cache_path(task_id).unlink(missing_ok=True)
    except Exception:
        pass


def _compute_file_md5(file_path: Path) -> str:
    """流式计算文件 MD5（避免整文件读入内存）。"""
    md5 = hashlib.md5()
    with file_path.open("rb") as f:
        while True:
            buf = f.read(1024 * 1024)
            if not buf:
                break
            md5.update(buf)
    return md5.hexdigest()


class TaskExecutionService:
    """封装与后台服务的 HTTP 会话 & 任务流转接口。"""

    def __init__(self) -> None:
        self.session = requests.Session()
        self.session.headers["X-Client-Type"] = "desktop"
        self.session.headers["X-Client-Version"] = APP_VERSION
        self.session.headers["X-Client-Platform"] = "windows"
        # 自动重试瞬态网络错误（ConnectionReset、超时等）
        retry = requests.adapters.Retry(
            total=3,
            backoff_factor=1,
            status_forcelist=[502, 503, 504],
        )
        adapter = requests.adapters.HTTPAdapter(max_retries=retry)
        self.session.mount("https://", adapter)
        self.session.mount("http://", adapter)
        self._logged_in = False
        # 登录成功后由服务端 JSON 回传；未登录时为 None
        self.user_info: dict[str, Any] | None = None
        self.enterprise_info: dict[str, Any] | None = None

    # ─────────────────────── URL 辅助 ───────────────────────

    @staticmethod
    def join_url(base: str, endpoint: str) -> str:
        url = base.rstrip("/") + "/" + endpoint.lstrip("/")
        from urllib.parse import urlparse
        parsed = urlparse(url)
        if not parsed.scheme or not parsed.netloc or "." not in parsed.netloc:
            raise ValueError(f"服务器地址无效: {url}")
        return url

    # ─────────────────────── 登录 / 登出 ───────────────────────

    @property
    def is_logged_in(self) -> bool:
        return self._logged_in

    def login(self, cfg: dict[str, Any]) -> bool:
        """POST /login 表单登录，获取 session cookie 与企业信息。"""
        base = (cfg.get("server_base_url") or "").strip()
        username = (cfg.get("web_username") or "").strip()
        password = (cfg.get("web_password") or "").strip()
        if not base:
            logger.error("登录失败: 未配置服务器地址")
            return False
        if not username or not password:
            logger.error("登录失败: 未配置 Web 用户名或密码")
            return False

        url = self.join_url(base, "/login")
        try:
            resp = self.session.post(
                url,
                data={"username": username, "password": password},
                timeout=20,
                allow_redirects=False,
            )
        except Exception as e:
            logger.exception("登录异常: %s", e)
            return False

        if resp.status_code in (401, 403):
            try:
                err = resp.json().get("error", "登录被拒绝")
            except Exception:
                err = f"登录被拒绝 (HTTP {resp.status_code})"
            logger.error("登录失败: %s", err)
            return False

        if resp.status_code == 200:
            # 桌面客户端分支：服务端应回传 JSON；解析企业 / 用户信息
            try:
                payload = resp.json()
            except Exception:
                payload = None

            if isinstance(payload, dict) and payload.get("ok"):
                self._logged_in = True
                self.user_info = payload.get("user") or {}
                self.enterprise_info = payload.get("enterprise") or None
                logger.info(
                    "登录成功: %s (企业=%s)",
                    username,
                    (self.enterprise_info or {}).get("name") or "-",
                )
                return True

            # 兼容旧版服务端（返回 HTML 登录页 = 失败）
            logger.error("登录失败: 服务器未返回 ok=true 的 JSON 响应")
            return False

        if resp.status_code == 302:
            # 兜底：旧版服务端返回 302 跳转即视为成功（无企业信息）
            self._logged_in = True
            self.user_info = {"username": username}
            self.enterprise_info = None
            logger.info("登录成功 (兼容 302): %s", username)
            return True

        logger.error("登录失败: HTTP %s", resp.status_code)
        return False

    def logout(self, cfg: dict[str, Any]) -> None:
        base = (cfg.get("server_base_url") or "").strip()
        if base:
            try:
                self.session.get(
                    self.join_url(base, "/logout"),
                    timeout=10,
                    allow_redirects=False,
                )
            except Exception:
                pass
        self.session.cookies.clear()
        self._logged_in = False
        self.user_info = None
        self.enterprise_info = None
        logger.info("已退出登录")

    def ensure_login(self, cfg: dict[str, Any]) -> bool:
        if self._logged_in:
            return True
        return self.login(cfg)

    # ─────────────────────── 任务拉取 ───────────────────────

    def fetch_current_task(self, cfg: dict[str, Any]) -> dict[str, Any] | None:
        """单任务拉取（向后兼容旧调用；内部复用 fetch_pending_tasks 的首条结果）。"""
        tasks = self.fetch_pending_tasks(cfg, limit=1, status="pending")
        if tasks:
            return tasks[0]
        # 回退到旧逻辑：若服务端未实现 status 过滤，允许客户端侧 pick_task 挑选
        return self._fetch_and_pick_legacy(cfg)

    def fetch_pending_tasks(
        self,
        cfg: dict[str, Any],
        *,
        limit: int = 30,
        status: str | None = "pending",
    ) -> list[dict[str, Any]]:
        """批量拉取待下载任务。

        Args:
            limit:  单次拉取上限，作为 ?limit=xx 传给服务端
            status: 过滤状态（默认 "pending"）；传 None/"" 则不附加 status 参数

        Returns:
            归一化后的任务列表；缺 task_id/project_code/subbid_name 的条目被剔除。
        """
        url = self.join_url(cfg["server_base_url"], cfg.get("task_endpoint", DEFAULT_TASK_ENDPOINT))
        # URL 合法性校验：避免无效地址导致底层 urllib3 抛晦涩异常
        from urllib.parse import urlparse
        parsed = urlparse(url)
        if not parsed.scheme or not parsed.netloc or "." not in parsed.netloc:
            logger.warning("服务器地址无效: %s（请检查配置）", url)
            return []
        params: dict[str, Any] = {}
        if limit and limit > 0:
            params["limit"] = int(limit)
        if status:
            params["status"] = str(status)

        import time as _time
        max_retries = 3
        for attempt in range(1, max_retries + 1):
            try:
                resp = self.session.get(url, params=params, timeout=20)
                if resp.status_code == 401:
                    logger.warning("会话过期，尝试重新登录")
                    self._logged_in = False
                    if not self.login(cfg):
                        resp.raise_for_status()
                    resp = self.session.get(url, params=params, timeout=20)
                resp.raise_for_status()
                break
            except (requests.ConnectionError, requests.Timeout) as exc:
                if attempt < max_retries:
                    wait = attempt * 3
                    logger.warning("拉取任务网络错误 (%d/%d): %s，%d秒后重试", attempt, max_retries, exc, wait)
                    _time.sleep(wait)
                else:
                    raise

        payload = resp.json()
        raw_tasks = self.extract_tasks(payload)
        result: list[dict[str, Any]] = []
        for raw in raw_tasks:
            normalized = self.normalize_task(raw)
            if (
                normalized.get("task_id")
                and normalized.get("project_code")
                and normalized.get("subbid_name")
            ):
                result.append(normalized)
        if result:
            logger.info(
                "批量拉取任务: status=%s limit=%s 返回=%d 有效=%d",
                status or "-", limit, len(raw_tasks), len(result),
            )
        else:
            logger.debug(
                "批量拉取任务: status=%s limit=%s 返回=%d 有效=%d",
                status or "-", limit, len(raw_tasks), len(result),
            )
        return result

    def _fetch_and_pick_legacy(self, cfg: dict[str, Any]) -> dict[str, Any] | None:
        """旧版行为：不带 query 参数拉全量，客户端 pick_task。仅作降级兜底。"""
        url = self.join_url(cfg["server_base_url"], cfg.get("task_endpoint", DEFAULT_TASK_ENDPOINT))
        resp = self.session.get(url, timeout=20)
        if resp.status_code == 401:
            self._logged_in = False
            if not self.login(cfg):
                resp.raise_for_status()
            resp = self.session.get(url, timeout=20)
        resp.raise_for_status()
        tasks = self.extract_tasks(resp.json())
        if not tasks:
            return None
        return self.pick_task(tasks)

    @staticmethod
    def extract_tasks(payload: Any) -> list[dict[str, Any]]:
        if isinstance(payload, list):
            return [item for item in payload if isinstance(item, dict)]
        if not isinstance(payload, dict):
            return []

        if isinstance(payload.get("tasks"), list):
            return [item for item in payload["tasks"] if isinstance(item, dict)]

        data = payload.get("data")
        if isinstance(data, dict) and isinstance(data.get("tasks"), list):
            return [item for item in data["tasks"] if isinstance(item, dict)]
        if isinstance(data, list):
            return [item for item in data if isinstance(item, dict)]

        if isinstance(payload.get("task"), dict):
            return [payload["task"]]

        if payload.get("project_code") and (
            payload.get("subbid_name")
            or payload.get("subbidName")
            or payload.get("lot_name")
            or payload.get("package_name")
            or payload.get("bid_package_name")
        ):
            return [payload]

        return []

    @staticmethod
    def normalize_task(task: dict[str, Any]) -> dict[str, Any]:
        """归一化任务字段；ECP 的"分标名称" 对应数据库的 lot_name。"""
        normalized = dict(task)
        normalized["task_id"] = str(task.get("task_id") or task.get("id") or "").strip()
        normalized["project_code"] = str(
            task.get("project_code")
            or task.get("projectCode")
            or task.get("project_no")
            or ""
        ).strip()
        normalized["subbid_name"] = str(
            task.get("subbid_name")
            or task.get("subbidName")
            or task.get("lot_name")
            or task.get("lotName")
            or task.get("package_name")
            or task.get("bid_package_name")
            or ""
        ).strip()
        # 分标编号（lot_code），用于下载完成后给 zip 附加后缀
        normalized["lot_code"] = str(
            task.get("lot_code")
            or task.get("lotCode")
            or task.get("subbid_code")
            or task.get("subbidCode")
            or ""
        ).strip()
        # 期望分包数量（服务端依据 NoticeLot.package_count 返回，用于下载校验）
        try:
            normalized["package_count"] = int(task.get("package_count") or 0)
        except (TypeError, ValueError):
            normalized["package_count"] = 0
        normalized["status"] = str(task.get("status") or "").strip().lower()
        return normalized

    def pick_task(self, tasks: list[dict[str, Any]]) -> dict[str, Any] | None:
        candidates: list[dict[str, Any]] = []
        for task in tasks:
            normalized = self.normalize_task(task)
            if (
                normalized.get("task_id")
                and normalized.get("project_code")
                and normalized.get("subbid_name")
            ):
                candidates.append(normalized)

        if not candidates:
            return None

        preferred_status = {
            "pending", "waiting", "todo", "queued", "created", "ready", "retry",
        }
        finished_status = {
            "processing", "completed", "success", "done",
            "uploaded", "finished", "cancelled", "failed",
        }

        for task in candidates:
            if task.get("status") in preferred_status:
                return task
        for task in candidates:
            if task.get("status") not in finished_status:
                return task
        return None

    # ─────────────────────── 文件回调 ───────────────────────

    def resolve_zip_for_callback(
        self,
        downloaded_files: list[dict[str, Any]],
        download_start_ts: float,
        fallback_download_dir: str,
        task_id: str,
    ) -> Path | None:
        """决定单次回调要上传的 zip。

        场景：
          • 恰好 1 个 zip（单批次下载）→ 直接返回该 zip
          • 多个 zip（多批次下载，ECP 单次下载上限 20 个分包的场景）→
            **逐个解开合并展平** 到一个外层 zip（不做嵌套 zip，服务端 UnzipTask
            只需解压一次就能看到全部原始条目）。外层压缩采用 ZIP_STORED：
            内层条目已在批次 zip 中被压缩过，再次 deflate 获益极小且耗 CPU。
          • 0 个 zip（站点返回裸文件，不常见）→ 打包全部文件
        """
        files = self.resolve_files_for_upload(
            downloaded_files, download_start_ts, fallback_download_dir
        )
        if not files:
            return None

        zip_files = [p for p in files if p.suffix.lower() == ".zip"]

        # 单 zip 且没有其它裸文件：直接复用，不必再包一层
        if len(zip_files) == 1 and len(files) == 1:
            return zip_files[0]

        safe_task_id = str(task_id).replace("/", "_").replace("\\", "_").strip() or "task"
        zip_name = f"{safe_task_id}_{datetime.now().strftime('%Y%m%d%H%M%S')}.zip"
        zip_path = Path(fallback_download_dir) / zip_name
        zip_path.parent.mkdir(parents=True, exist_ok=True)

        # 多 zip（或 zip+裸文件混合）→ 解开合并；全裸文件 → 直接打包
        if len(zip_files) >= 1:
            merged_entries = self._merge_zip_entries(
                zip_files, [p for p in files if p not in zip_files], zip_path,
            )
            logger.info(
                "多批次合并完成: 输入 %d 个 zip + %d 个裸文件 → 合并后 %d 条目 | %s",
                len(zip_files), len(files) - len(zip_files),
                merged_entries, zip_path.name,
            )
        else:
            with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_STORED) as zf:
                for fp in files:
                    zf.write(fp, arcname=fp.name)
            logger.info("未发现现成 zip，已自动打包: %s", zip_path.name)
        return zip_path

    @staticmethod
    def _merge_zip_entries(
        batch_zips: list[Path],
        extra_files: list[Path],
        out_zip_path: Path,
    ) -> int:
        """把多个批次 zip 的条目 **展平** 合并到 out_zip_path，外加若干裸文件。

        - 外层使用 ZIP_STORED（内层已压缩过，deflate 意义不大且耗 CPU）
        - 流式拷贝避免大文件装入内存
        - 冲突文件名追加 `__dup<n>` 后缀防覆盖（ECP 下不同批次理论不会重名，做兜底）
        - 单个批次 zip 损坏时跳过并记日志，尽量保住其它批次
        返回：写入外层 zip 的条目数（仅计入文件，目录不计）
        """
        seen: dict[str, int] = {}
        written = 0

        def _unique_name(name: str) -> str:
            if name not in seen:
                seen[name] = 0
                return name
            seen[name] += 1
            stem, dot, ext = name.rpartition(".")
            suffix = f"__dup{seen[name]}"
            return f"{stem}{suffix}{dot}{ext}" if dot else f"{name}{suffix}"

        with zipfile.ZipFile(out_zip_path, "w", zipfile.ZIP_STORED, allowZip64=True) as out_zf:
            # 1) 解开每个批次 zip，逐条目拷贝
            for batch_zip in batch_zips:
                try:
                    with zipfile.ZipFile(batch_zip, "r") as in_zf:
                        for info in in_zf.infolist():
                            if info.is_dir():
                                continue
                            out_name = _unique_name(info.filename)
                            new_info = zipfile.ZipInfo(
                                filename=out_name, date_time=info.date_time,
                            )
                            new_info.compress_type = zipfile.ZIP_STORED
                            # 保留原条目的外部属性（文件权限等），不涉及安全
                            new_info.external_attr = info.external_attr
                            with in_zf.open(info, "r") as src, \
                                    out_zf.open(new_info, "w", force_zip64=True) as dst:
                                shutil.copyfileobj(src, dst, length=1024 * 1024)
                            written += 1
                except zipfile.BadZipFile as e:
                    logger.error(
                        "批次 zip 损坏，已跳过: %s | %s", batch_zip.name, e,
                    )
                except Exception as e:
                    logger.exception(
                        "合并批次 zip 失败，已跳过: %s | %s", batch_zip.name, e,
                    )

            # 2) 裸文件（若存在）直接加到外层 zip 根目录
            for fp in extra_files:
                try:
                    out_name = _unique_name(fp.name)
                    # 直接 .write() 即可，ZIP_STORED 由 ZipFile 默认压缩方式保证
                    out_zf.write(fp, arcname=out_name)
                    written += 1
                except Exception as e:
                    logger.exception("追加裸文件失败，已跳过: %s | %s", fp, e)

        return written

    @staticmethod
    def resolve_files_for_upload(
        downloaded_files: list[dict[str, Any]],
        download_start_ts: float,
        fallback_download_dir: str,
    ) -> list[Path]:
        paths: list[Path] = []
        for item in downloaded_files:
            fp = item.get("path")
            if not fp:
                continue
            p = Path(fp)
            if p.exists() and p.is_file() and p.stat().st_mtime >= download_start_ts:
                paths.append(p)
        if paths:
            return paths

        fallback = Path(fallback_download_dir)
        if not fallback.exists():
            return []

        for p in sorted(fallback.glob("*"), key=lambda x: x.stat().st_mtime, reverse=True):
            if p.is_file() and p.suffix != ".crdownload" and p.stat().st_mtime >= download_start_ts:
                paths.append(p)
        return paths

    # ─────────────────────── Callback 统一入口 ───────────────────────

    # 专用哨兵：标记"会话失效且已重新登录，请重试"
    _SESSION_EXPIRED_SIGNAL = "__SESSION_EXPIRED__"

    def _post_callback_once(
        self,
        cfg: dict[str, Any],
        *,
        data: dict[str, Any],
        files: dict[str, Any] | None = None,
        timeout: int = 30,
        label: str = "callback",
    ) -> tuple[bool, str]:
        """单次 callback POST，修复以下三大历史缺陷：

        1. 禁用 follow_redirects — 避免 session 过期时 302 被 requests 悄悄跟随到登录页
           → 收到登录页 200 HTML → 客户端误判"成功"。
        2. 401/302 时重新登录，并向调用方返回 `_SESSION_EXPIRED_SIGNAL` 信号
           （不自动重试，因为有 files 时文件流已被消费，需由外层重开文件）。
        3. 强制验证服务端返回 JSON 且 `success == True`，否则一律判失败。

        Returns:
            (ok, detail)
        """
        url = self.join_url(cfg["server_base_url"], cfg.get("upload_endpoint", DEFAULT_UPLOAD_ENDPOINT))
        try:
            resp = self.session.post(
                url, data=data, files=files, timeout=timeout, allow_redirects=False,
            )
        except Exception as e:
            logger.exception("%s 请求异常: %s", label, e)
            return False, f"请求异常: {e}"

        # 401 / 302 = 会话失效
        if resp.status_code in (401, 302):
            logger.warning("%s 会话过期（HTTP %s），执行重登录", label, resp.status_code)
            self._logged_in = False
            if not self.login(cfg):
                return False, f"重登录失败 (原 HTTP {resp.status_code})"
            # 重登录成功，但不内部重试；信号由调用方决定是否重开文件再发
            return False, f"{self._SESSION_EXPIRED_SIGNAL} HTTP {resp.status_code}"

        if not (200 <= resp.status_code < 300):
            body = (resp.text or "")[:300]
            return False, f"HTTP {resp.status_code}: {body}"

        # 必须是 JSON 且 success == True
        try:
            payload = resp.json()
        except ValueError:
            body = (resp.text or "")[:200]
            return False, f"响应非 JSON（疑似登录页/网关）: {body}"

        if isinstance(payload, dict) and payload.get("success") is True:
            return True, ""
        err = (payload or {}).get("error") if isinstance(payload, dict) else None
        return False, f"服务端未确认成功: {err or payload}"

    def _post_callback_noform(
        self,
        cfg: dict[str, Any],
        data: dict[str, Any],
        *,
        timeout: int = 30,
        label: str = "callback",
    ) -> tuple[bool, str]:
        """无文件 callback：首次遇会话失效自动重登录并再试一次。"""
        ok, detail = self._post_callback_once(cfg, data=data, timeout=timeout, label=label)
        if not ok and detail.startswith(self._SESSION_EXPIRED_SIGNAL):
            logger.info("%s 重登录后重试", label)
            ok, detail = self._post_callback_once(cfg, data=data, timeout=timeout, label=f"{label}(重试)")
        return ok, detail

    # ─────────────────────── 业务上报 ───────────────────────

    def push_file(
        self,
        cfg: dict[str, Any],
        task: dict[str, Any],
        file_path: Path,
        *,
        status: str = "completed",
        message: str = "",
        package_count: int = 0,
    ) -> bool:
        """上传 zip 文件并标记任务状态。

        文件大小 > CHUNKED_UPLOAD_THRESHOLD 时自动走分片上传（支持断点续传），
        否则走原始单次上传路径。

        status: "completed" 正常完成；"partial_success" 部分下载成功（服务端存 zip + 标 partial_success）；"failed" 完全失败
        message: 下载结果描述文本（如 "已下载 6/8 个分包；失败批次 2"），服务端存到 error_msg
        package_count: 本次实际下载的分包数量（日志/审计用）
        """
        task_id = str(task.get("task_id") or "")
        if not task_id:
            logger.error("push_file: task_id 为空")
            return False
        try:
            file_size = file_path.stat().st_size
        except Exception as e:
            logger.error("push_file: 读取文件大小失败 %s: %s", file_path, e)
            return False

        if file_size > CHUNKED_UPLOAD_THRESHOLD:
            logger.info(
                "文件 %s (%.1f MB) 超过阈值，使用分片上传",
                file_path.name, file_size / (1024 * 1024),
            )
            return self._push_file_chunked(
                cfg, task_id, file_path,
                status=status, message=message, package_count=package_count,
            )
        return self._push_file_whole(
            cfg, task_id, file_path,
            status=status, message=message, package_count=package_count,
        )

    def _push_file_whole(
        self,
        cfg: dict[str, Any],
        task_id: str,
        file_path: Path,
        *,
        status: str = "completed",
        message: str = "",
        package_count: int = 0,
    ) -> bool:
        """单次上传整个 zip（小文件路径）。会话失效时重开文件流重试一次。"""
        data: dict[str, Any] = {
            "task_id": task_id,
            "status": status,
            "package_count": str(int(package_count or 0)),
        }
        if message:
            data["message"] = message
            # status=failed 或 partial_success 时，error_msg 也写入 message（兼容服务端旧字段约定）
            if status in ("failed", "partial_success"):
                data["error_msg"] = message

        def _once(label: str) -> tuple[bool, str]:
            # 每次调用都重新打开文件（requests 会读完整个流 → 流位置不可重置）
            with file_path.open("rb") as f:
                files = {"file": (file_path.name, f, "application/octet-stream")}
                return self._post_callback_once(
                    cfg, data=data, files=files, timeout=120, label=label,
                )

        ok, detail = _once("文件上传")
        if not ok and detail.startswith(self._SESSION_EXPIRED_SIGNAL):
            logger.info("文件上传因会话失效重试（已重登录）")
            ok, detail = _once("文件上传(重试)")

        if ok:
            logger.info(
                "文件上传成功: %s (task_id=%s, status=%s, pkgs=%d)",
                file_path.name, task_id, status, package_count,
            )
            return True
        logger.error("文件上传失败: %s (task_id=%s) | %s", file_path.name, task_id, detail)
        return False

    # ─────────────────────── 分片上传主流程 ───────────────────────

    def _push_file_chunked(
        self,
        cfg: dict[str, Any],
        task_id: str,
        file_path: Path,
        *,
        status: str = "completed",
        message: str = "",
        package_count: int = 0,
    ) -> bool:
        """分片上传 + 断点续传。status/message/package_count 在合并时随 complete 体一起发。"""
        try:
            file_size = file_path.stat().st_size
            logger.info("计算文件 MD5（流式）: %s", file_path.name)
            file_md5 = _compute_file_md5(file_path)
        except Exception as e:
            logger.error("分片上传: 预处理失败 %s: %s", file_path, e)
            return False

        total_chunks = (file_size + CHUNK_SIZE - 1) // CHUNK_SIZE
        logger.info(
            "分片上传准备: file=%s size=%s total_chunks=%s md5=%s",
            file_path.name, file_size, total_chunks, file_md5[:8],
        )

        # 1) 尝试断点续传：本地缓存 + 服务端状态校验
        upload_id: str | None = None
        received: set[int] = set()
        cache = _load_upload_cache(task_id)
        if (cache
                and cache.get("file_md5") == file_md5
                and cache.get("file_size") == file_size
                and cache.get("upload_id")):
            chunk_status = self._query_chunk_status(cfg, cache["upload_id"])
            if chunk_status is not None:
                upload_id = cache["upload_id"]
                received = set(chunk_status.get("received") or [])
                logger.info(
                    "断点续传: 复用 upload_id=%s，已收 %d/%d 分片",
                    upload_id[:8], len(received), total_chunks,
                )
            else:
                logger.info("上传会话已失效，重新创建")
                _delete_upload_cache(task_id)

        # 2) 会话无效 → 新建
        if not upload_id:
            upload_id = self._init_chunked_upload(
                cfg,
                task_id=task_id,
                filename=file_path.name,
                file_size=file_size,
                total_chunks=total_chunks,
                file_md5=file_md5,
            )
            if not upload_id:
                return False
            _save_upload_cache(task_id, upload_id, file_md5, file_size, total_chunks)

        # 3) 上传缺失分片
        for idx in range(total_chunks):
            if idx in received:
                continue
            if not self._upload_one_chunk(
                cfg, upload_id, idx, file_path, total_chunks,
            ):
                # 单个分片失败已打印日志，直接中止（下次启动可断点续传）
                return False

        # 4) 合并并创建终态
        if self._complete_chunked_upload(
            cfg, upload_id, task_id, file_path,
            status=status, message=message, package_count=package_count,
        ):
            _delete_upload_cache(task_id)
            logger.info(
                "分片上传成功: %s (task_id=%s, status=%s, pkgs=%d)",
                file_path.name, task_id, status, package_count,
            )
            return True
        return False

    # ─────────────────────── 分片上传 - 单步实现 ───────────────────────

    def _chunked_endpoint(self, cfg: dict[str, Any], suffix: str) -> str:
        """在 upload_endpoint 后拼接 /init|/chunk|/complete|/status 等。"""
        base_callback = cfg.get("upload_endpoint", DEFAULT_UPLOAD_ENDPOINT)
        return self.join_url(cfg["server_base_url"], base_callback.rstrip("/") + suffix)

    def _relogin_and_retry(
        self,
        cfg: dict[str, Any],
        do_request,
        *,
        label: str,
        can_retry_on_files: bool = True,
    ):
        """通用包装：若 401/302 则重登录并重试一次 do_request。

        do_request: 无参 callable，返回 requests.Response 或抛出。
        can_retry_on_files: 若 False（如带文件流的请求），仅重登录不重试，由外层重开。
        """
        try:
            resp = do_request()
        except Exception as e:
            logger.error("%s 请求异常: %s", label, e)
            return None
        if resp.status_code in (401, 302):
            logger.warning("%s 会话过期（HTTP %s），重登录", label, resp.status_code)
            self._logged_in = False
            if not self.login(cfg):
                logger.error("%s 重登录失败", label)
                return None
            if not can_retry_on_files:
                return resp  # 返回原响应让调用方识别，触发外层重试
            try:
                resp = do_request()
            except Exception as e:
                logger.error("%s 重试请求异常: %s", label, e)
                return None
        return resp

    def _init_chunked_upload(
        self,
        cfg: dict[str, Any],
        *,
        task_id: str,
        filename: str,
        file_size: int,
        total_chunks: int,
        file_md5: str,
    ) -> str | None:
        url = self._chunked_endpoint(cfg, "/init")
        body = {
            "task_id": int(task_id),
            "filename": filename,
            "file_size": file_size,
            "total_chunks": total_chunks,
            "file_md5": file_md5,
        }
        resp = self._relogin_and_retry(
            cfg,
            lambda: self.session.post(url, json=body, timeout=30, allow_redirects=False),
            label="分片上传 init",
        )
        if resp is None:
            return None
        if resp.status_code != 200:
            logger.error(
                "分片上传 init HTTP %s: %s", resp.status_code, (resp.text or "")[:200],
            )
            return None
        try:
            payload = resp.json()
        except Exception:
            logger.error("分片上传 init 响应非 JSON: %s", (resp.text or "")[:200])
            return None
        if not (isinstance(payload, dict) and payload.get("success")):
            logger.error("分片上传 init 失败: %s", payload.get("error") if isinstance(payload, dict) else payload)
            return None
        upload_id = payload.get("upload_id")
        if upload_id:
            logger.info("分片上传会话已创建: upload_id=%s (task_id=%s)", upload_id[:8], task_id)
        return upload_id

    def _query_chunk_status(
        self, cfg: dict[str, Any], upload_id: str,
    ) -> dict[str, Any] | None:
        """查询服务端已收分片列表。返回 None 表示会话不存在或其他错误。"""
        url = self._chunked_endpoint(cfg, f"/status/{upload_id}")
        resp = self._relogin_and_retry(
            cfg,
            lambda: self.session.get(url, timeout=15, allow_redirects=False),
            label="分片上传 status",
        )
        if resp is None:
            return None
        if resp.status_code == 404:
            # 会话已失效/过期清理
            return None
        if resp.status_code != 200:
            logger.warning(
                "分片上传 status HTTP %s: %s",
                resp.status_code, (resp.text or "")[:200],
            )
            return None
        try:
            payload = resp.json()
        except Exception:
            return None
        if not (isinstance(payload, dict) and payload.get("success")):
            return None
        return payload

    def _upload_one_chunk(
        self,
        cfg: dict[str, Any],
        upload_id: str,
        chunk_index: int,
        file_path: Path,
        total_chunks: int,
    ) -> bool:
        """上传单个分片（含会话失效重试）。"""
        url = self._chunked_endpoint(cfg, "/chunk")
        offset = chunk_index * CHUNK_SIZE

        def _do() -> requests.Response:
            with file_path.open("rb") as f:
                f.seek(offset)
                chunk_bytes = f.read(CHUNK_SIZE)
            files = {"chunk": (f"chunk_{chunk_index:06d}", chunk_bytes, "application/octet-stream")}
            data = {"upload_id": upload_id, "chunk_index": str(chunk_index)}
            return self.session.post(
                url, data=data, files=files,
                timeout=CHUNK_UPLOAD_TIMEOUT, allow_redirects=False,
            )

        label = f"分片 {chunk_index + 1}/{total_chunks}"
        # 有文件体的请求：重登录后重试由我们自己发起（每次都重新读分片，所以 OK）
        try:
            resp = _do()
        except Exception as e:
            logger.error("%s 请求异常: %s", label, e)
            return False
        if resp.status_code in (401, 302):
            logger.warning("%s 会话过期 HTTP %s，重登录", label, resp.status_code)
            self._logged_in = False
            if not self.login(cfg):
                logger.error("%s 重登录失败", label)
                return False
            try:
                resp = _do()
            except Exception as e:
                logger.error("%s 重试请求异常: %s", label, e)
                return False
        if resp.status_code != 200:
            logger.error(
                "%s HTTP %s: %s", label, resp.status_code, (resp.text or "")[:200],
            )
            return False
        try:
            payload = resp.json()
        except Exception:
            logger.error("%s 响应非 JSON", label)
            return False
        if not (isinstance(payload, dict) and payload.get("success")):
            logger.error(
                "%s 失败: %s",
                label, payload.get("error") if isinstance(payload, dict) else payload,
            )
            return False
        # 减少日志噪音：每 10 块 + 首尾记一次
        if chunk_index == 0 or chunk_index == total_chunks - 1 or (chunk_index + 1) % 10 == 0:
            logger.info("%s 上传成功", label)
        return True

    def _complete_chunked_upload(
        self,
        cfg: dict[str, Any],
        upload_id: str,
        task_id: str,
        file_path: Path,
        *,
        status: str = "completed",
        message: str = "",
        package_count: int = 0,
    ) -> bool:
        """触发服务端合并分片 + 建 UnzipTask。成功返回 True。

        status: "completed" 触发正常终态；"partial_success" 部分下载成功路径 —— 服务端仍保存 zip
            但任务标记为 partial_success；"failed" 完全失败。
        """
        url = self._chunked_endpoint(cfg, "/complete")
        body: dict[str, Any] = {
            "upload_id": upload_id,
            "status": status,
            "package_count": int(package_count or 0),
        }
        if message:
            body["message"] = message
            if status in ("failed", "partial_success"):
                body["error_msg"] = message
        resp = self._relogin_and_retry(
            cfg,
            lambda: self.session.post(url, json=body, timeout=180, allow_redirects=False),
            label="分片上传 complete",
        )
        if resp is None:
            return False
        if resp.status_code != 200:
            logger.error(
                "分片上传 complete HTTP %s: %s",
                resp.status_code, (resp.text or "")[:300],
            )
            return False
        try:
            payload = resp.json()
        except Exception:
            logger.error("分片上传 complete 响应非 JSON")
            return False
        if not (isinstance(payload, dict) and payload.get("success")):
            logger.error(
                "分片上传 complete 失败: %s",
                payload.get("error") if isinstance(payload, dict) else payload,
            )
            return False
        logger.info(
            "分片合并完成: task_id=%s unzip_task_id=%s file=%s",
            task_id, payload.get("unzip_task_id"), file_path.name,
        )
        return True

    def report_failure(
        self,
        cfg: dict[str, Any],
        task_id: str,
        error_msg: str,
        *,
        package_count: int = 0,
    ) -> bool:
        data: dict[str, Any] = {
            "task_id": task_id,
            "status": "failed",
            "error_msg": error_msg,
            "package_count": str(int(package_count or 0)),
        }
        ok, detail = self._post_callback_noform(cfg, data, timeout=30, label="失败上报")
        if ok:
            logger.info(
                "失败上报成功: task_id=%s (pkgs=%d) | %s",
                task_id, package_count, error_msg,
            )
            return True
        logger.error("失败上报失败: task_id=%s | %s", task_id, detail)
        return False

    def report_not_downloadable(self, cfg: dict[str, Any], task_id: str, reason: str) -> bool:
        """上报不可下载状态（如BOSP标书），服务端应显示为"不可下载"而非"失败"。"""
        data = {"task_id": task_id, "status": "not_downloadable", "error_msg": reason}
        ok, detail = self._post_callback_noform(cfg, data, timeout=30, label="不可下载上报")
        if ok:
            logger.info("不可下载上报成功: task_id=%s", task_id)
            return True
        logger.error("不可下载上报失败: task_id=%s | %s", task_id, detail)
        return False

    # ─────────────────────── 版本更新 ───────────────────────

    def check_update(self, cfg: dict[str, Any]) -> dict[str, Any] | None:
        """检查是否有可用更新。返回更新信息 dict 或 None。"""
        base = (cfg.get("server_base_url") or "").strip()
        if not base:
            return None
        url = self.join_url(base, "/api/client/check-update")
        try:
            resp = self.session.get(
                url,
                params={"current_version": APP_VERSION},
                timeout=15,
                allow_redirects=False,
            )
            if resp.status_code == 401:
                self._logged_in = False
                if not self.login(cfg):
                    return None
                resp = self.session.get(
                    url,
                    params={"current_version": APP_VERSION},
                    timeout=15,
                    allow_redirects=False,
                )
            resp.raise_for_status()
            data = resp.json()
            if data.get("available"):
                return data
            return None
        except Exception as e:
            logger.warning("检查更新失败: %s", e)
            return None

    def download_update(self, cfg: dict[str, Any], download_url: str, save_path: Path) -> bool:
        """下载更新安装包到指定路径。返回是否成功。"""
        base = (cfg.get("server_base_url") or "").strip()
        if not base:
            return False
        url = self.join_url(base, download_url)
        try:
            resp = self.session.get(url, stream=True, timeout=300, allow_redirects=False)
            if resp.status_code == 401:
                self._logged_in = False
                if not self.login(cfg):
                    return False
                resp = self.session.get(url, stream=True, timeout=300, allow_redirects=False)
            resp.raise_for_status()
            with open(save_path, "wb") as f:
                for chunk in resp.iter_content(chunk_size=8192):
                    if chunk:
                        f.write(chunk)
            logger.info("更新安装包已下载: %s (%d bytes)", save_path, save_path.stat().st_size)
            return True
        except Exception as e:
            logger.error("下载更新失败: %s", e)
            return False
