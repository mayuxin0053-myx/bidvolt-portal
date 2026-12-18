"""本机直推下载任务队列 + 持久化 + 安全文件夹打开（完全不依赖 Web 服务）。

- 任务持久化到 `%APPDATA%\\BidCopilot\\local_tasks.json`（严格脱敏，绝不存密码/PIN）；
- 单并发串行队列（契合国网 UKey 硬件单通道约束）；
- 复用原版 `ecp_flow.ukey_login_test`（参数与 `task_runner.py` 完全一致），不改动国网核心引擎；
- 下载完成后立刻调用 `local_extractor` 递归解压到用户指定 `<download_dir>\\<项目目录>`。
"""
from __future__ import annotations

import asyncio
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
from datetime import datetime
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


def _tasks_store_path() -> Path:
    return app_config.user_data_dir() / "local_tasks.json"


def _resolve_config_loader() -> dict[str, Any]:
    """动态读取当前 APPDATA 下的 config.toml。"""
    import portal_settings_dialog as psd

    return psd.load_portal_config()


def _real_ecp_downloader(
    cfg: dict[str, Any],
    task: dict[str, Any],
    temp_work_dir: Path,
    on_stage: Callable[[str], None],
) -> dict[str, Any]:
    """与原 task_runner.py:336-357 保持 100% 参数契约一致的国网真机下载调用。"""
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
    resolved = target_dir.resolve()
    if sys.platform == "win32":
        os.startfile(str(resolved))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(resolved)])
    else:
        subprocess.Popen(["xdg-open", str(resolved)])


class LocalDownloadManager:
    """单并发本机直推下载 + 本地自动递归解压任务管理器。"""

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
                    # 重启前遗留的 running/pending 标记为已中断失败，避免卡死状态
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
        # 仅保留最近 200 条记录，原子落盘，绝不含敏感凭据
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
            return [json.loads(json.dumps(t, ensure_ascii=False)) for t in self._tasks]

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            for t in self._tasks:
                if t.get("task_id") == task_id:
                    return json.loads(json.dumps(t, ensure_ascii=False))
        return None

    def get_counts(self) -> tuple[int, int]:
        with self._lock:
            active = sum(1 for t in self._tasks if t.get("status") in ("pending", "running"))
            completed = sum(1 for t in self._tasks if t.get("status") == "completed")
            return active, completed

    def enqueue_task(self, payload: dict[str, Any]) -> dict[str, Any]:
        project_code = str(payload.get("project_code") or "").strip()
        notice_title = str(payload.get("notice_title") or payload.get("project_name") or "").strip()
        if not project_code:
            raise ValueError("缺少必填参数 project_code（项目编号）")

        cfg = self._config_loader()
        download_dir = app_config.resolve_effective_download_dir(cfg.get("download_dir", ""))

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
            "packages": [str(p) for p in packages if p],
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
        }

        with self._lock:
            self._tasks.insert(0, task)
            self._persist_locked()
            snap = json.loads(json.dumps(task, ensure_ascii=False))

        self._queue.put(task_id)
        self._notify(snap)
        logger.info("本机直推任务已入队: task_id=%s project=%s", task_id, project_code)
        return snap

    def extract_local_archive(self, filename: str, raw_bytes: bytes) -> dict[str, Any]:
        """纯本地解压用户选择的压缩包并落盘至标书保存路径（零后端登录依赖）。"""
        if not raw_bytes:
            raise ValueError("压缩包内容为空")

        safe_name = Path(str(filename or "本地压缩包.zip")).name.strip() or "本地压缩包.zip"
        stem = Path(safe_name).stem or "本地压缩包"

        cfg = self._config_loader()
        base_download_dir = Path(
            app_config.resolve_effective_download_dir(cfg.get("download_dir", ""))
        ).resolve()
        base_download_dir.mkdir(parents=True, exist_ok=True)

        staging_root = app_config.user_data_dir() / "_staging_downloads"
        staging_root.mkdir(parents=True, exist_ok=True)
        task_id = f"local_zip_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        temp_work_dir = Path(tempfile.mkdtemp(prefix=f"{task_id}_", dir=str(staging_root)))

        try:
            staging_file = temp_work_dir / safe_name
            staging_file.write_bytes(raw_bytes)

            output_dir = build_unique_project_folder(
                base_download_dir,
                "LOCAL",
                stem,
                "",
            )
            files, total_bytes = extract_archives_to_folder(
                [staging_file],
                output_dir,
                project_code="LOCAL",
                notice_title=stem,
                lot_name="本地导入压缩包",
            )

            now = _now_str()
            task = {
                "task_id": task_id,
                "notice_id": None,
                "project_code": "LOCAL",
                "notice_title": safe_name,
                "lot_code": "",
                "lot_name": "本地导入压缩包（递归解压）",
                "package_name": "",
                "packages": [],
                "expected_package_count": 0,
                "status": "completed",
                "stage": "已完成本地递归解压",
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
            }
            with self._lock:
                self._tasks.insert(0, task)
                self._persist_locked()
                snap = json.loads(json.dumps(task, ensure_ascii=False))
            self._notify(snap)
            logger.info("本机导入压缩包解压完成: task_id=%s files=%d dir=%s", task_id, len(files), output_dir)
            return snap
        finally:
            shutil.rmtree(temp_work_dir, ignore_errors=True)

    def _update_task(self, task_id: str, **updates: Any) -> dict[str, Any] | None:
        with self._lock:
            for t in self._tasks:
                if t.get("task_id") == task_id:
                    t.update(updates)
                    self._persist_locked()
                    snap = json.loads(json.dumps(t, ensure_ascii=False))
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
                logger.exception("本机任务执行未捕获异常 task_id=%s: %s", task_id, e)
                self._update_task(
                    task_id,
                    status="failed",
                    stage="执行失败",
                    error_msg=str(e),
                    message=f"下载或解压异常：{e}",
                    completed_at=_now_str(),
                )
            finally:
                self._queue.task_done()

    def _run_single_task(self, task_id: str) -> None:
        task = self.get_task(task_id)
        if not task:
            return

        cfg = self._config_loader()
        base_download_dir = Path(app_config.resolve_effective_download_dir(cfg.get("download_dir", ""))).resolve()
        base_download_dir.mkdir(parents=True, exist_ok=True)

        self._update_task(
            task_id,
            status="running",
            stage="正在初始化本机下载环境",
            message="正在准备临时工作目录并连接国网 ECP",
            started_at=_now_str(),
            download_dir=str(base_download_dir),
        )

        # 隔离临时工作目录拉取国网压缩包，避免污染用户最终目录
        staging_root = app_config.user_data_dir() / "_staging_downloads"
        staging_root.mkdir(parents=True, exist_ok=True)
        temp_work_dir = Path(tempfile.mkdtemp(prefix=f"{task_id}_", dir=str(staging_root)))

        try:
            def _stage_cb(text: str) -> None:
                self._update_task(task_id, stage=text, message=text)

            result = self._downloader(cfg, task, temp_work_dir, _stage_cb)
            downloaded_count = int(result.get("downloaded_package_count") or 0)
            result_msg = str(result.get("message") or "").strip()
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

            self._update_task(
                task_id,
                stage="正在本地递归解压并生成文件清单",
                message="压缩包拉取成功，正在自动解压到目标目录",
            )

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
            )
            logger.info("本机任务完成: task_id=%s files=%d dir=%s", task_id, len(files), output_dir)
        finally:
            shutil.rmtree(temp_work_dir, ignore_errors=True)

    def resolve_allowed_folder(
        self,
        *,
        task_id: str | None = None,
        open_root: bool = False,
    ) -> Path:
        """严格白名单校验可打开的本地目录，禁止任意路径穿越。"""
        cfg = self._config_loader()
        root_dir = Path(app_config.resolve_effective_download_dir(cfg.get("download_dir", ""))).resolve()

        if open_root:
            root_dir.mkdir(parents=True, exist_ok=True)
            return root_dir

        tid = str(task_id or "").strip()
        if not tid:
            raise ValueError("必须指定 task_id 或 open_root=true")

        task = self.get_task(tid)
        if not task:
            raise FileNotFoundError(f"未找到指定任务: {tid}")

        raw_out = str(task.get("output_dir") or "").strip()
        if not raw_out:
            raise FileNotFoundError("该任务尚未生成本地解压目录")

        target = Path(raw_out).resolve()
        if not target.is_dir():
            raise FileNotFoundError(f"本地目录不存在或已被移动: {target}")

        # 校验目标目录属于当前 download_dir 或该任务记录的合法 download_dir 之下
        allowed_roots = [root_dir]
        recorded_root = str(task.get("download_dir") or "").strip()
        if recorded_root:
            try:
                allowed_roots.append(Path(recorded_root).resolve())
            except Exception:
                pass

        for allowed in allowed_roots:
            try:
                target.relative_to(allowed)
                return target
            except ValueError:
                continue

        raise PermissionError("目标路径不在允许的标书保存目录范围内")
