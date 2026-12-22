"""本机直推下载任务队列 + 原包原子归档 + 30 天自动清理 + 持久化 + 安全文件夹打开。

v1.1.0 核心改造：
1. 彻底修复原包删除陷阱：下载完成/本地导入后，先将每个原始压缩包原子保存到助手专属归档目录
   `%APPDATA%\\BidCopilot\\archives\\`，计算真实 64 位 SHA-256、大小、`archive_id`、`archive_name`
   并登记在 `local_tasks.json` 索引中；仅对临时副本执行解压，保留原包 30 天（到期自动清理并同步失效索引）；
2. 对外投影（GET /tasks、GET /tasks/{id}）保持原外层结构不变，增加 `local_task_id` 与 `archives`
   原包摘要列表（绝不向网页暴露本机绝对文件路径）；
3. 送标前按 `local_task_id` / `archive_ids` 从索引交叉核验原包文件存在且 SHA-256 一致；
   历史已删原包的旧记录明确返回缺失，绝不临时重打包解压目录冒充原件；
4. 完整保留 v1.0.8/1.0.9 安全文件夹校验（check_folder / FolderError）。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

import app_config
from local_extractor import (
    build_unique_project_folder,
    extract_archives_to_folder,
    format_file_size,
)

logger = logging.getLogger(__name__)

# 默认真机下载器签名: (cfg, task_dict, temp_work_dir, stage_cb) -> dict
DownloaderFn = Callable[[dict[str, Any], dict[str, Any], Path, Callable[[str], None]], dict[str, Any]]


def _now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _now_utc_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_iso_utc(value: Any) -> datetime | None:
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


def _tasks_store_path() -> Path:
    return app_config.user_data_dir() / "local_tasks.json"


def _resolve_config_loader() -> dict[str, Any]:
    """动态读取当前 APPDATA 下的 config.toml。"""
    import portal_settings_dialog as psd

    return psd.load_portal_config()


def compute_file_sha256(file_path: Path) -> tuple[str, int]:
    """流式计算文件的真实 64 位小写十六进制 SHA-256 与字节大小。"""
    h = hashlib.sha256()
    total = 0
    with open(file_path, "rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            total += len(chunk)
    return h.hexdigest().lower(), total


def _ensure_archives_dir() -> Path:
    root = app_config.archives_dir()
    root.mkdir(parents=True, exist_ok=True)
    if sys.platform != "win32":
        try:
            os.chmod(root, 0o700)
        except OSError:
            pass
    return root


def _archive_single_file_atomically(
    src_path: Path,
    *,
    notice_id: Any,
    lot_code: str,
    package_name: str,
    original_name: str | None = None,
) -> dict[str, Any]:
    """将原始压缩包原子拷贝保存至助手专属 archives 目录，返回内部索引记录。"""
    archives_root = _ensure_archives_dir()
    archive_id = f"arc_{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}_{uuid.uuid4().hex[:10]}"
    display_name = Path(str(original_name or src_path.name)).name.strip() or f"{archive_id}.zip"
    ext = Path(display_name).suffix.lower() or ".zip"
    if len(ext) > 10 or not ext.startswith("."):
        ext = ".zip"
    stored_filename = f"{archive_id}{ext}"
    dest_path = archives_root / stored_filename

    fd, tmp_name = tempfile.mkstemp(prefix=".arc_", suffix=".tmp", dir=str(archives_root))
    sha = hashlib.sha256()
    size = 0
    try:
        with os.fdopen(fd, "wb") as dst, open(src_path, "rb") as src:
            while True:
                buf = src.read(1024 * 1024)
                if not buf:
                    break
                dst.write(buf)
                sha.update(buf)
                size += len(buf)
            dst.flush()
            os.fsync(dst.fileno())
        os.replace(tmp_name, dest_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise

    return {
        "archive_id": archive_id,
        "notice_id": "" if notice_id is None else str(notice_id),
        "lot_code": str(lot_code or "").strip(),
        "package_name": str(package_name or "").strip(),
        "archive_name": display_name,
        "stored_filename": stored_filename,
        "size": size,
        "sha256": sha.hexdigest().lower(),
        "created_at": _now_utc_iso(),
        "expired": False,
    }


def _resolve_archive_path(record: dict[str, Any]) -> Path | None:
    """仅根据内部索引中的 stored_filename 在 archives_dir 下解析路径，严防穿越。"""
    stored = str(record.get("stored_filename") or "").strip()
    if not stored or "/" in stored or "\\" in stored or ".." in stored:
        return None
    root = app_config.archives_dir().resolve()
    candidate = (root / stored).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        return None
    return candidate


def _project_archive_public(record: dict[str, Any], *, default_notice_id: Any = None, default_lot_code: str = "", default_pkg: str = "") -> dict[str, Any]:
    """构造对外暴露的原包投影（绝不含 stored_filename 或任何本机绝对路径）。"""
    path = _resolve_archive_path(record)
    expired = bool(record.get("expired"))
    ready = bool(not expired and path is not None and path.is_file() and path.stat().st_size > 0)
    nid = record.get("notice_id")
    if nid is None or nid == "":
        nid = "" if default_notice_id is None else str(default_notice_id)
    else:
        nid = str(nid)
    return {
        "archive_id": str(record.get("archive_id") or ""),
        "notice_id": nid,
        "lot_code": str(record.get("lot_code") or default_lot_code or ""),
        "package_name": str(record.get("package_name") or default_pkg or ""),
        "archive_name": str(record.get("archive_name") or ""),
        "size": int(record.get("size") or 0),
        "sha256": str(record.get("sha256") or ""),
        "created_at": str(record.get("created_at") or ""),
        "ready": ready,
    }


def project_task_for_api(task: dict[str, Any]) -> dict[str, Any]:
    """保持原外层字段完全兼容，补充 local_task_id 与脱敏 archives 投影。"""
    copy = json.loads(json.dumps(task, ensure_ascii=False))
    raw_records = copy.pop("_archive_records", None)
    if not isinstance(raw_records, list):
        raw_records = []
    tid = str(copy.get("task_id") or "")
    copy["local_task_id"] = tid
    copy["archives"] = [
        _project_archive_public(
            rec,
            default_notice_id=copy.get("notice_id"),
            default_lot_code=str(copy.get("lot_code") or ""),
            default_pkg=str(copy.get("package_name") or ""),
        )
        for rec in raw_records
        if isinstance(rec, dict) and rec.get("archive_id")
    ]
    return copy


def _real_ecp_downloader(
    cfg: dict[str, Any],
    task: dict[str, Any],
    temp_work_dir: Path,
    on_stage: Callable[[str], None],
) -> dict[str, Any]:
    """与原 task_runner.py 保持 100% 参数契约一致的国网真机下载调用。"""
    from ecp_flow import ukey_login_test

    project_code = str(task.get("project_code") or "").strip()
    subbid_name = str(task.get("lot_name") or task.get("subbid_name") or "").strip()
    lot_code = str(task.get("lot_code") or "").strip()

    try:
        popup_batch_max = int(cfg.get("popup_batch_max", 25) or 25)
        if popup_batch_max <= 0:
            popup_batch_max = 25
    except (TypeError, ValueError):
        popup_batch_max = 25

    try:
        expected_package_count = int(task.get("expected_package_count") or len(task.get("packages") or []) or 0)
    except (TypeError, ValueError):
        expected_package_count = 0

    on_stage("正在通过国网 UKey 登录 ECP 并拉取标书压缩包")
    return asyncio.run(
        ukey_login_test(
            project_code=project_code,
            subbid_name=subbid_name,
            lot_code=lot_code or None,
            username=cfg["ecp_username"],
            password=cfg["ecp_password"],
            ukey_pin=cfg["ukey_pin"],
            page_click_delay_sec=cfg.get("page_click_delay_sec", 1),
            settlement_user_name=cfg.get("settlement_user_name") or None,
            settlement_mobile=cfg.get("settlement_mobile") or None,
            settlement_org_addr=cfg.get("settlement_org_addr") or None,
            settlement_zip=cfg.get("settlement_zip") or None,
            settlement_tel=cfg.get("settlement_tel") or None,
            settlement_email=cfg.get("settlement_email") or None,
            ecp_headless=cfg.get("ecp_headless") or None,
            download_dir=str(temp_work_dir),
            popup_batch_max=popup_batch_max,
            expected_package_count=expected_package_count,
            robot=None,
        )
    )


def _collect_downloaded_artifacts(result: dict[str, Any], temp_work_dir: Path) -> list[Path]:
    """收集 ecp_flow 返回的或落在临时工作目录中的有效下载文件。"""
    candidates: list[Path] = []
    seen: set[str] = set()
    for raw in result.get("downloaded_files") or []:
        if not raw:
            continue
        p = Path(str(raw))
        if p.is_file() and p.stat().st_size > 0:
            key = str(p.resolve())
            if key not in seen:
                seen.add(key)
                candidates.append(p)
    if not candidates and temp_work_dir.is_dir():
        for p in sorted(temp_work_dir.rglob("*")):
            if not p.is_file():
                continue
            if p.suffix.lower() in (".crdownload", ".tmp", ".part"):
                continue
            if p.stat().st_size > 0:
                key = str(p.resolve())
                if key not in seen:
                    seen.add(key)
                    candidates.append(p)
    return candidates


def open_folder_in_explorer(target_dir: Path) -> None:
    """安全调用系统资源管理器打开指定本地目录（绝不拼接 shell 命令）。"""
    target = app_config.check_folder(target_dir)
    try:
        if sys.platform == "win32":
            os.startfile(str(target), "explore")  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(target)])
        else:
            subprocess.Popen(["xdg-open", str(target)])
    except OSError as exc:
        app_config.check_folder(target)
        raise app_config.folder_error("explorer", exc) from None


def _staging_dir(task_id: str) -> Path:
    try:
        root = app_config.check_folder(app_config.user_data_dir() / "_staging_downloads", create=True)
        return Path(tempfile.mkdtemp(prefix=f"{task_id}_", dir=root))
    except (OSError, app_config.FolderError) as exc:
        raise app_config.folder_error("staging", exc) from None


class ArchiveValidationError(Exception):
    def __init__(self, http_status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.http_status = http_status
        self.code = code
        self.message = message


class LocalDownloadManager:
    """单并发本机直推下载 + 原包归档保留 + 本地自动递归解压任务管理器。"""

    def __init__(
        self,
        *,
        config_loader: Callable[[], dict[str, Any]] | None = None,
        downloader: DownloaderFn | None = None,
        on_change: Callable[[dict[str, Any]], None] | None = None,
        auto_start: bool = True,
    ) -> None:
        self._config_loader = config_loader or _resolve_config_loader
        self._downloader = downloader or _real_ecp_downloader
        self._on_change = on_change
        self._lock = threading.RLock()
        self._queue: queue.Queue[str | None] = queue.Queue()
        self._stop_event = threading.Event()
        self._tasks: list[dict[str, Any]] = []
        self._worker: threading.Thread | None = None
        self._load_tasks_from_disk()
        self.cleanup_expired_archives()
        if auto_start:
            self.start()

    def start(self) -> None:
        with self._lock:
            if self._worker is not None and self._worker.is_alive():
                return
            self._stop_event.clear()
            self._worker = threading.Thread(
                target=self._worker_loop,
                name="LocalDirectDownloadWorker",
                daemon=True,
            )
            self._worker.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._queue.put(None)

    def _load_tasks_from_disk(self) -> None:
        path = _tasks_store_path()
        if not path.exists():
            self._tasks = []
            return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                cleaned: list[dict[str, Any]] = []
                for item in raw:
                    if not isinstance(item, dict) or not item.get("task_id"):
                        continue
                    if item.get("status") in ("pending", "running"):
                        item["status"] = "failed"
                        item["stage"] = "上次运行中断"
                        item["error_msg"] = item.get("error_msg") or "客户端重启导致任务中断，请重新发起下载"
                    cleaned.append(item)
                self._tasks = cleaned
        except Exception as e:
            logger.warning("读取 local_tasks.json 失败，已初始化为空: %s", e)
            self._tasks = []

    def _persist_locked(self) -> None:
        path = _tasks_store_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        snapshot = self._tasks[:200]
        fd, tmp_name = tempfile.mkstemp(prefix=".tasks_", suffix=".tmp", dir=str(path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(snapshot, fh, ensure_ascii=False, indent=2)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_name, path)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def _notify(self, task_copy: dict[str, Any]) -> None:
        if self._on_change is not None:
            try:
                self._on_change(task_copy)
            except Exception:
                pass

    def list_tasks(self) -> list[dict[str, Any]]:
        with self._lock:
            return [project_task_for_api(t) for t in self._tasks]

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            for t in self._tasks:
                if t.get("task_id") == task_id:
                    return project_task_for_api(t)
        return None

    def _get_raw_task_locked(self, task_id: str) -> dict[str, Any] | None:
        for t in self._tasks:
            if t.get("task_id") == task_id:
                return t
        return None

    def get_counts(self) -> tuple[int, int]:
        with self._lock:
            active = sum(1 for t in self._tasks if t.get("status") in ("pending", "running"))
            completed = sum(1 for t in self._tasks if t.get("status") == "completed")
            return active, completed

    def get_archive_storage_stats(self) -> dict[str, Any]:
        """返回助手原包归档统计（供设置窗与清理接口展示）。"""
        archives_root = app_config.archives_dir()
        count = 0
        total_bytes = 0
        if archives_root.is_dir():
            for item in archives_root.iterdir():
                if item.is_file() and not item.name.startswith("."):
                    count += 1
                    try:
                        total_bytes += item.stat().st_size
                    except OSError:
                        pass
        cfg = self._config_loader()
        retention_days = int(cfg.get("archive_retention_days", app_config.DEFAULT_ARCHIVE_RETENTION_DAYS) or 30)
        return {
            "count": count,
            "total_bytes": total_bytes,
            "total_size_text": format_file_size(total_bytes),
            "retention_days": retention_days,
        }

    def cleanup_expired_archives(self, *, force_all: bool = False, retention_days: int | None = None) -> dict[str, Any]:
        """清理超过保留天数（默认 30 天）或手动要求清理的原包文件，并同步失效 local_tasks.json 索引。"""
        cfg = self._config_loader()
        days = retention_days if retention_days is not None else int(
            cfg.get("archive_retention_days", app_config.DEFAULT_ARCHIVE_RETENTION_DAYS) or 30
        )
        cutoff = datetime.now(timezone.utc) - timedelta(days=max(1, days))
        removed_files = 0
        freed_bytes = 0
        referenced_files: set[str] = set()
        changed = False

        with self._lock:
            for task in self._tasks:
                records = task.get("_archive_records")
                if not isinstance(records, list):
                    continue
                for rec in records:
                    if not isinstance(rec, dict):
                        continue
                    stored = str(rec.get("stored_filename") or "").strip()
                    path = _resolve_archive_path(rec)
                    created = _parse_iso_utc(rec.get("created_at"))
                    if created is None and path is not None and path.is_file():
                        try:
                            created = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
                        except OSError:
                            created = None
                    should_expire = force_all or (created is not None and created < cutoff)
                    if should_expire:
                        if path is not None and path.is_file():
                            try:
                                freed_bytes += path.stat().st_size
                                path.unlink(missing_ok=True)
                                removed_files += 1
                            except OSError:
                                pass
                        if not rec.get("expired") or rec.get("stored_filename"):
                            rec["expired"] = True
                            rec["stored_filename"] = ""
                            changed = True
                    elif path is None or not path.is_file():
                        if not rec.get("expired"):
                            rec["expired"] = True
                            changed = True
                    else:
                        if stored:
                            referenced_files.add(stored)

            if changed:
                try:
                    self._persist_locked()
                except Exception as exc:
                    logger.warning("同步失效原包索引失败: %s", exc)

        # 同时清理 archives 目录中已超过保留期且无索引引用的孤儿原包文件
        archives_root = app_config.archives_dir()
        if archives_root.is_dir():
            for item in archives_root.iterdir():
                if not item.is_file() or item.name.startswith("."):
                    continue
                if item.name in referenced_files and not force_all:
                    continue
                try:
                    mtime = datetime.fromtimestamp(item.stat().st_mtime, tz=timezone.utc)
                    if force_all or mtime < cutoff:
                        freed_bytes += item.stat().st_size
                        item.unlink(missing_ok=True)
                        removed_files += 1
                except OSError:
                    pass

        return {
            "ok": True,
            "removed_files": removed_files,
            "freed_bytes": freed_bytes,
            "freed_size_text": format_file_size(freed_bytes),
            "retention_days": days,
        }

    def verify_archives_for_send(
        self,
        *,
        local_task_id: str,
        archive_ids: list[str] | None = None,
        notice_id: str = "",
        lot_code: str = "",
        package_name: str = "",
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """根据 local_task_id 与可选 archive_ids 从本机索引实核原包存在且 SHA-256 一致。

        规则：
        - 绝不接受网页传入的绝对文件路径；
        - 若未传 archive_ids，则默认返回该任务下全部就绪原包（由送标引擎合并传入同 1 个写标项目后统一触发 1 次解析）；
        - 校验 notice_id / lot_code 匹配（传值时），不符报 409 SELECTION_MISMATCH；
        - 历史未留原包或原包已删/过期报 404 FILE_NOT_FOUND；
        - 任务未完成或 SHA-256 损坏报 409 FILE_NOT_READY。
        """
        tid = str(local_task_id or "").strip()
        if not tid:
            raise ArchiveValidationError(404, "FILE_NOT_FOUND", "缺少本地任务标识，请先下载招标文件原包")

        with self._lock:
            raw_task = self._get_raw_task_locked(tid)
            if raw_task is None:
                raise ArchiveValidationError(404, "FILE_NOT_FOUND", "未找到对应的本机下载任务，请重新下载或手动选择原包")
            task_snap = json.loads(json.dumps(raw_task, ensure_ascii=False))

        if task_snap.get("status") in ("pending", "running"):
            raise ArchiveValidationError(409, "FILE_NOT_READY", "招标文件仍在下载解压中，请稍候完成后再试")
        if task_snap.get("status") != "completed":
            raise ArchiveValidationError(409, "FILE_NOT_READY", "该下载任务未完成，请重新下载后再送标")

        # 交叉校验公告 ID / 分标编号
        req_nid = str(notice_id or "").strip()
        task_nid = "" if task_snap.get("notice_id") is None else str(task_snap.get("notice_id")).strip()
        if req_nid and task_nid and req_nid != task_nid:
            raise ArchiveValidationError(409, "SELECTION_MISMATCH", "所选任务与当前公告不匹配，请刷新后重试")

        req_lot = str(lot_code or "").strip()
        task_lot = str(task_snap.get("lot_code") or "").strip()
        if req_lot and task_lot and req_lot != task_lot:
            raise ArchiveValidationError(409, "SELECTION_MISMATCH", "所选任务与当前分标不匹配，请刷新后重试")

        records = task_snap.get("_archive_records")
        if not isinstance(records, list) or not records:
            raise ArchiveValidationError(
                404,
                "FILE_NOT_FOUND",
                "未保留该记录的原始压缩包，请重新下载或手动选择本地原包",
            )

        wanted_ids = [str(x).strip() for x in (archive_ids or []) if str(x).strip()]
        if wanted_ids:
            by_id = {str(r.get("archive_id")): r for r in records if isinstance(r, dict)}
            selected_records = []
            for aid in wanted_ids:
                rec = by_id.get(aid)
                if rec is None:
                    raise ArchiveValidationError(409, "SELECTION_MISMATCH", "指定的原包编号不属于当前任务")
                selected_records.append(rec)
        else:
            selected_records = [r for r in records if isinstance(r, dict)]

        verified: list[dict[str, Any]] = []
        for rec in selected_records:
            if rec.get("expired"):
                raise ArchiveValidationError(
                    404,
                    "FILE_NOT_FOUND",
                    "原始压缩包已过期清理，请重新下载或手动选择本地原包",
                )
            path = _resolve_archive_path(rec)
            if path is None or not path.is_file():
                raise ArchiveValidationError(
                    404,
                    "FILE_NOT_FOUND",
                    "原始压缩包文件已不存在，请重新下载或手动选择本地原包",
                )
            expected_sha = str(rec.get("sha256") or "").strip().lower()
            actual_sha, actual_size = compute_file_sha256(path)
            if actual_size <= 0 or (expected_sha and actual_sha != expected_sha):
                raise ArchiveValidationError(
                    409,
                    "FILE_NOT_READY",
                    "原始压缩包完整性校验未通过，请重新下载原包",
                )
            arc_pkg = (
                str(rec.get("package_name") or task_snap.get("package_name") or package_name or "")
                if len(selected_records) == 1
                else str(rec.get("package_name") or "")
            )
            verified.append({
                "archive_id": str(rec.get("archive_id") or ""),
                "archive_name": str(rec.get("archive_name") or path.name),
                "path": path,
                "size": actual_size,
                "sha256": actual_sha,
                "notice_id": str(rec.get("notice_id") or task_nid),
                "lot_code": str(rec.get("lot_code") or task_lot),
                "package_name": arc_pkg,
            })

        if not verified:
            raise ArchiveValidationError(
                404,
                "FILE_NOT_FOUND",
                "未找到可发送的原始压缩包，请重新下载或手动选择本地原包",
            )
        return project_task_for_api(task_snap), verified

    def enqueue_task(self, payload: dict[str, Any]) -> dict[str, Any]:
        project_code = str(payload.get("project_code") or "").strip()
        notice_title = str(payload.get("notice_title") or payload.get("project_name") or "").strip()
        if not project_code:
            raise ValueError("缺少必填参数 project_code（项目编号）")

        cfg = self._config_loader()
        download_dir = str(app_config.check_folder(app_config.configured_download_dir(cfg), create=True, write=True))

        task_id = f"local_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        packages = payload.get("packages") if isinstance(payload.get("packages"), list) else []
        task = {
            "task_id": task_id,
            "notice_id": payload.get("notice_id"),
            "project_code": project_code,
            "notice_title": notice_title or project_code,
            "lot_code": str(payload.get("lot_code") or "").strip(),
            "lot_name": str(payload.get("lot_name") or payload.get("subbid_name") or "").strip(),
            "package_name": str(payload.get("package_name") or "").strip(),
            "packages": [str(p or "").strip() for p in packages],
            "expected_package_count": int(payload.get("expected_package_count") or len(packages) or 0),
            "status": "pending",
            "stage": "已加入本机队列，准备启动",
            "message": "任务已创建，即将开始通过本机 UKey 拉取并自动解压",
            "error_msg": "",
            "created_at": _now_str(),
            "started_at": "",
            "completed_at": "",
            "download_dir": download_dir,
            "output_dir": "",
            "file_count": 0,
            "total_size": 0,
            "total_size_text": "0 B",
            "files": [],
            "_archive_records": [],
        }

        with self._lock:
            self._tasks.insert(0, task)
            try:
                self._persist_locked()
            except OSError:
                self._tasks.pop(0)
                raise
            snap = project_task_for_api(task)

        self._queue.put(task_id)
        self._notify(snap)
        logger.info("本机直推任务已入队: task_id=%s", task_id)
        return snap

    def extract_local_archive(
        self,
        filename: str,
        raw_bytes: bytes,
        *,
        notice_id: Any = None,
        project_code: str = "LOCAL",
        notice_title: str = "",
        lot_code: str = "",
        lot_name: str = "",
        package_name: str = "",
    ) -> dict[str, Any]:
        """纯本地归档并解压用户选择的压缩包（先原子归档原件，再解压临时副本）。"""
        if not raw_bytes:
            raise ValueError("压缩包内容为空")

        safe_name = str(filename or "本地压缩包.zip").strip()
        if not app_config.valid_filename(safe_name):
            raise ValueError("文件名无效，请重新选择压缩包。")
        stem = Path(safe_name).stem or "本地压缩包"
        cfg = self._config_loader()
        base_download_dir = app_config.check_folder(app_config.configured_download_dir(cfg), create=True, write=True)
        task_id = f"local_zip_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        temp_work_dir = _staging_dir(task_id)

        try:
            staging_file = temp_work_dir / safe_name
            try:
                staging_file.write_bytes(raw_bytes)
            except OSError as exc:
                raise app_config.folder_error("staging", exc) from None

            # 先原子归档保存原始压缩包，再拿临时副本解压
            arc_rec = _archive_single_file_atomically(
                staging_file,
                notice_id=notice_id,
                lot_code=lot_code,
                package_name=package_name,
                original_name=safe_name,
            )

            app_config.check_folder(base_download_dir, write=True)
            output_dir = build_unique_project_folder(
                base_download_dir,
                project_code or "LOCAL",
                notice_title or stem,
                lot_name or "",
            )
            files, total_bytes = extract_archives_to_folder(
                [staging_file],
                output_dir,
                project_code=project_code or "LOCAL",
                notice_title=notice_title or stem,
                lot_name=lot_name or "本地导入压缩包",
            )

            now = _now_str()
            task = {
                "task_id": task_id,
                "notice_id": notice_id,
                "project_code": project_code or "LOCAL",
                "notice_title": notice_title or safe_name,
                "lot_code": lot_code,
                "lot_name": lot_name or "本地导入压缩包（递归解压）",
                "package_name": package_name,
                "packages": [package_name] if package_name else [],
                "expected_package_count": 1,
                "status": "completed",
                "stage": "已完成本地递归解压（已归档原包）",
                "message": f"已完成本地递归解压 {len(files)} 份文件（{format_file_size(total_bytes)}）",
                "error_msg": "",
                "created_at": now,
                "started_at": now,
                "completed_at": now,
                "download_dir": str(base_download_dir),
                "output_dir": str(output_dir),
                "file_count": len(files),
                "total_size": total_bytes,
                "total_size_text": format_file_size(total_bytes),
                "files": files,
                "_archive_records": [arc_rec],
            }
            with self._lock:
                self._tasks.insert(0, task)
                self._persist_locked()
                snap = project_task_for_api(task)
            self._notify(snap)
            logger.info("本机导入压缩包归档并解压完成: task_id=%s files=%d", task_id, len(files))
            return snap
        except OSError as exc:
            raise app_config.folder_error("write", exc) from None
        finally:
            shutil.rmtree(temp_work_dir, ignore_errors=True)

    def _update_task(self, task_id: str, **updates: Any) -> dict[str, Any] | None:
        with self._lock:
            for t in self._tasks:
                if t.get("task_id") == task_id:
                    t.update(updates)
                    self._persist_locked()
                    snap = project_task_for_api(t)
                    break
            else:
                return None
        self._notify(snap)
        return snap

    def _worker_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                task_id = self._queue.get(timeout=0.5)
            except queue.Empty:
                continue
            if task_id is None:
                break
            try:
                self._run_single_task(task_id)
            except Exception as e:
                if isinstance(e, app_config.FolderError):
                    error = str(e)
                elif isinstance(e, OSError):
                    error = str(app_config.folder_error("write", e))
                else:
                    logger.warning("本机任务执行失败 type=%s", type(e).__name__)
                    error = "下载或解压失败，请检查压缩包和本机环境后重试。"
                self._update_task(
                    task_id,
                    status="failed",
                    stage="执行失败",
                    error_msg=error,
                    message=error,
                    completed_at=_now_str(),
                )
            finally:
                self._queue.task_done()

    def _run_single_task(self, task_id: str) -> None:
        with self._lock:
            raw_task = self._get_raw_task_locked(task_id)
            if not raw_task:
                return
            task = json.loads(json.dumps(raw_task, ensure_ascii=False))

        cfg = self._config_loader()
        if Path(app_config.configured_download_dir(cfg)) != Path(task["download_dir"]):
            raise app_config.FolderError("CHANGED", "保存目录已更改，请确认助手设置后重试。")
        base_download_dir = app_config.check_folder(task["download_dir"], write=True)

        self._update_task(
            task_id,
            status="running",
            stage="正在初始化本机下载环境",
            message="正在准备临时工作目录并连接国网 ECP",
            started_at=_now_str(),
            download_dir=str(base_download_dir),
        )

        temp_work_dir = _staging_dir(task_id)

        try:
            def _stage_cb(text: str) -> None:
                self._update_task(task_id, stage=text, message=text)

            try:
                result = self._downloader(cfg, task, temp_work_dir, _stage_cb)
            except OSError as exc:
                raise app_config.folder_error("staging", exc) from None
            downloaded_count = int(result.get("downloaded_package_count") or 0)
            result_msg = str(result.get("message") or "").strip()
            if "Traceback" in result_msg or "[WinError" in result_msg or "[Errno" in result_msg:
                result_msg = "下载器访问临时文件失败，请检查本机目录权限和空间后重试。"
            artifacts = _collect_downloaded_artifacts(result, temp_work_dir)

            if not result.get("success") and not artifacts:
                err_msg = result_msg or "未能从国网 ECP 拉取到招标文件压缩包"
                self._update_task(
                    task_id,
                    status="failed",
                    stage="下载失败",
                    error_msg=err_msg,
                    message=err_msg,
                    completed_at=_now_str(),
                )
                return

            if not artifacts:
                err_msg = result_msg or "下载流程结束但未在临时目录找到有效文件"
                self._update_task(
                    task_id,
                    status="failed",
                    stage="未找到下载产物",
                    error_msg=err_msg,
                    message=err_msg,
                    completed_at=_now_str(),
                )
                return

            # 1) 关键修复：先将每个原始下载包原子归档到助手专属目录并计算 SHA-256
            self._update_task(
                task_id,
                stage="正在归档原始压缩包并计算校验和",
                message="正在安全留存原始招标压缩包（保留 30 天）",
            )
            archive_records: list[dict[str, Any]] = []
            task_packages = task.get("packages") if isinstance(task.get("packages"), list) else []
            for idx, art in enumerate(artifacts):
                if len(task_packages) == len(artifacts):
                    pkg_name = str(task_packages[idx] or "").strip()
                elif len(artifacts) == 1:
                    pkg_name = str(task.get("package_name") or "").strip()
                elif idx < len(task_packages):
                    pkg_name = str(task_packages[idx] or "").strip()
                else:
                    pkg_name = ""
                rec = _archive_single_file_atomically(
                    art,
                    notice_id=task.get("notice_id"),
                    lot_code=str(task.get("lot_code") or ""),
                    package_name=pkg_name,
                    original_name=art.name,
                )
                archive_records.append(rec)

            # 2) 再拿临时副本（temp_work_dir 中的文件）解压到用户目录；清理临时目录绝不影响归档原包
            self._update_task(
                task_id,
                stage="正在本地递归解压并生成文件清单",
                message="原包已归档留存，正在自动解压到目标目录",
                _archive_records=archive_records,
            )

            app_config.check_folder(base_download_dir, write=True)
            output_dir = build_unique_project_folder(
                base_download_dir,
                task["project_code"],
                task["notice_title"],
                task.get("lot_name") or task.get("package_name") or "",
            )
            files, total_bytes = extract_archives_to_folder(
                artifacts,
                output_dir,
                project_code=task["project_code"],
                notice_title=task["notice_title"],
                lot_name=task.get("lot_name") or task.get("package_name") or "",
            )

            done_msg = (
                f"已完成下载并自动解压 {len(files)} 份文件（{format_file_size(total_bytes)}）"
                if downloaded_count <= 0
                else f"已下载 {downloaded_count} 个分包并自动解压 {len(files)} 份文件"
            )
            self._update_task(
                task_id,
                status="completed",
                stage="已完成并自动解压落盘",
                message=done_msg,
                error_msg="",
                completed_at=_now_str(),
                output_dir=str(output_dir),
                file_count=len(files),
                total_size=total_bytes,
                total_size_text=format_file_size(total_bytes),
                files=files,
                _archive_records=archive_records,
            )
            logger.info("本机任务完成: task_id=%s archives=%d files=%d", task_id, len(archive_records), len(files))
        finally:
            shutil.rmtree(temp_work_dir, ignore_errors=True)

    def resolve_allowed_folder(
        self,
        *,
        task_id: str | None = None,
        open_root: bool = False,
    ) -> Path:
        """严格白名单校验可打开的本地目录，禁止任意路径穿越。"""
        if open_root:
            cfg = self._config_loader()
            return app_config.check_folder(app_config.configured_download_dir(cfg), create=True)

        task = self.get_task(str(task_id or "").strip())
        if not task:
            raise app_config.FolderError("NO_TASK", "找不到这条本机记录，请刷新下载页后重试。", 404)
        if task.get("status") != "completed" or not task.get("output_dir"):
            raise app_config.FolderError("NO_OUTPUT", "项目目录尚未生成，请在解压完成后重试。", 404)
        recorded = task.get("download_dir") or app_config.configured_download_dir(self._config_loader())
        root = app_config.absolute_folder(recorded)
        target = app_config.absolute_folder(task["output_dir"])
        if target.parent != root:
            raise app_config.FolderError("OUTSIDE", "项目目录不在原保存目录内，请核对记录后重试。", 403)
        return app_config.check_folder(target)
