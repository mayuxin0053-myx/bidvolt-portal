"""任务轮询与执行的编排逻辑（无 UI 依赖）。

GUI 与 Console 两种入口都调用本模块，通过事件回调把结果反馈给各自的 UI。
"""
from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Optional

from server_client import TaskExecutionService


logger = logging.getLogger(__name__)


@dataclass
class DownloadedLot:
    lot: dict[str, Any]
    files: list[Path]
    package_count: int


class LotDownloadError(Exception):
    """下载失败的用户可见摘要，不含本机路径或登录信息。"""


def _lot_files(result: dict[str, Any], directory: Path) -> list[Path]:
    # ECP 返回 {path, name, size} 列表，历史下载器也可能只返回路径。
    reported = result.get("downloaded_files") or []
    paths = [Path(str(x.get("path") if isinstance(x, dict) else x)) for x in reported]
    if not paths:
        paths = sorted(p for p in directory.rglob("*") if p.is_file())
    files = []
    for path in paths:
        path = path.resolve()
        if (not path.is_relative_to(directory.resolve()) or path.suffix.lower() in (".tmp", ".part", ".crdownload")
                or not path.is_file() or path.stat().st_size <= 0):
            raise LotDownloadError("下载文件不完整或不在本分标目录")
        if path not in files:
            files.append(path)
    if not files:
        raise LotDownloadError("未找到有效下载文件")
    return files


def _download_failure_reason(message: str, cfg: dict[str, Any]) -> str:
    """仅返回简短的下载错误，避免把本机路径、凭据和堆栈传给网页。"""
    if re.search(r"Traceback|WinError|Errno|[a-zA-Z]:[\\/]", message):
        return "下载异常，请检查本机目录权限和空间"
    if re.search(r"https?://|password|token|cookie|session|stacktrace", message, re.I):
        return "国网会话或网络异常，请检查连接后重试"
    for field in ("ecp_password", "ukey_pin", "ecp_username"):
        if cfg.get(field):
            message = message.replace(str(cfg[field]), "***")
    return " ".join(message.split())[:180] or "国网下载失败"


async def run_local_downloads(
    cfg: dict[str, Any],
    task: dict[str, Any],
    directory: Path,
    on_stage: Callable[[str], None],
    downloader: Callable[..., dict[str, Any]] | None = None,
) -> list[DownloadedLot]:
    """本机直推队列串行消费。只有整组下载成功才把文件交给归档层。"""
    lots = task["lots"]
    if not lots or any(not lot["lot_name"].strip() for lot in lots):
        raise LotDownloadError("分标名称不能为空")
    multi = len(lots) > 1
    robot = None
    complete: list[DownloadedLot] = []
    failures: list[str] = []
    try:
        if downloader is None:
            from ecp_flow import close_persistent_session, open_persistent_session, ukey_login_test as run_flow

            login = dict(
                username=cfg["ecp_username"], password=cfg["ecp_password"], ukey_pin=cfg["ukey_pin"],
                page_click_delay_sec=cfg.get("page_click_delay_sec", 1),
                ecp_headless=cfg.get("ecp_headless") or None,
            )
            try:
                batch_max = int(cfg.get("popup_batch_max", 25))
            except (ValueError, TypeError):
                batch_max = 25
            on_stage("正在通过国网 UKey 登录 ECP 并拉取标书压缩包")
            if multi:
                try:
                    robot = await open_persistent_session(**login, download_dir_base=str(directory))
                    if robot is None:
                        raise RuntimeError("未建立持久会话")
                except Exception as exc:
                    logger.warning("本机联合下载登录失败 type=%s", type(exc).__name__)
                    names = "、".join(lot["lot_name"] for lot in lots)
                    raise LotDownloadError(f"成功分标：无。失败分标：{names}（国网登录失败，请检查账号和 UKey）") from None

        for idx, lot in enumerate(lots, 1):
            name = lot["lot_name"]
            code = re.sub(r"[^\w-]", "_", lot["lot_code"])[:32]
            per_lot_dir = directory / f"lot_{idx:02d}_{code}" if multi else directory
            text = f"正在下载第 {idx}/{len(lots)} 个分标：{name}"
            logger.info("%s", text)
            on_stage(text)
            try:
                per_lot_dir.mkdir(exist_ok=True)
                expected = lot["package_count"]
                if downloader is not None:
                    result = downloader(cfg, {**task, **lot, "expected_package_count": expected}, per_lot_dir, on_stage)
                else:
                    result = await run_flow(
                        **login, project_code=task["project_code"], subbid_name=name, lot_code=lot["lot_code"],
                        settlement_user_name=cfg.get("settlement_user_name") or None,
                        settlement_mobile=cfg.get("settlement_mobile") or None,
                        settlement_org_addr=cfg.get("settlement_org_addr") or None,
                        settlement_zip=cfg.get("settlement_zip") or None,
                        settlement_tel=cfg.get("settlement_tel") or None,
                        settlement_email=cfg.get("settlement_email") or None,
                        download_dir=str(per_lot_dir), robot=robot,
                        popup_batch_max=batch_max if batch_max > 0 else 25, expected_package_count=expected,
                    )
                if not result.get("success") or result.get("failed_batches"):
                    message = str(result.get("message") or result.get("error") or "")
                    raise LotDownloadError(_download_failure_reason(message, cfg))
                files = _lot_files(result, per_lot_dir)
                # 一个外层 ZIP 可装多包，优先使用国网实际勾选的分包数。
                actual = int(result.get("downloaded_package_count") or 0)
                if "downloaded_package_count" in result and (actual <= 0 or (expected and actual != expected)):
                    raise LotDownloadError(f"应下载 {expected} 个包，实际下载 {actual} 个")
                complete.append(DownloadedLot(lot, files, actual))
            except LotDownloadError as exc:
                failures.append(f"{name}（{exc}）")
            except Exception as exc:
                logger.warning("分标 %s 下载失败 type=%s", name, type(exc).__name__)
                reason = _download_failure_reason(str(exc), cfg) if isinstance(exc, RuntimeError) else "下载异常"
                failures.append(f"{name}（{reason}，{type(exc).__name__}）")
    finally:
        if robot is not None:
            await close_persistent_session(robot)
    if failures:
        names = "、".join(entry.lot["lot_name"] for entry in complete) or "无"
        raise LotDownloadError(f"成功分标：{names}。失败分标：{'、'.join(failures)}")
    return complete


# ─────────────────────────── 结果 & 事件 ───────────────────────────


@dataclass
class CycleResult:
    """一次 poll 的结果摘要。"""

    outcome: str  # 'idle' / 'success' / 'failure' / 'skip' / 'not_downloadable'
    task_id: str = ""
    message: str = ""
    zip_path: Optional[Path] = None


@dataclass
class RunnerEvents:
    """可选的事件钩子；GUI 用它更新监控面板，Console 可不传。"""

    on_poll_start: Optional[Callable[[int], None]] = None
    on_batch_start: Optional[Callable[[int], None]] = None
    on_task_received: Optional[Callable[[dict[str, Any]], None]] = None
    on_task_started: Optional[Callable[[str, str, str], None]] = None
    on_task_success: Optional[Callable[[str, Path], None]] = None
    on_task_failure: Optional[Callable[[str, str], None]] = None
    on_task_skipped: Optional[Callable[[str, str], None]] = None
    on_task_not_downloadable: Optional[Callable[[str, str], None]] = None
    on_status_change: Optional[Callable[[str], None]] = None  # '空闲' / '轮询中' / ...


def _emit(hook: Optional[Callable[..., None]], *args: Any) -> None:
    if hook is None:
        return
    try:
        hook(*args)
    except Exception:  # pragma: no cover - 不让钩子异常中断业务
        logger.exception("事件钩子执行失败")


# ─────────────────────────── TaskRunner ───────────────────────────


class TaskRunner:
    """负责单次轮询 → 拉任务 → 执行下载 → 回调上传的完整编排。"""

    def __init__(
        self,
        service: TaskExecutionService | None = None,
        events: RunnerEvents | None = None,
    ) -> None:
        self.service = service or TaskExecutionService()
        self.events = events or RunnerEvents()
        self.last_task_id: str = ""
        self.poll_count = 0
        self.task_count = 0
        self.success_count = 0
        self.failure_count = 0

    # ─────────── 单次轮询（批量模式） ───────────

    # 批量拉取上限兜底（当 cfg 未提供 poll_batch_limit 时使用）
    BATCH_LIMIT = 20

    def run_once(self, cfg: dict[str, Any]) -> CycleResult:
        """执行一个完整的轮询周期：批量拉取 pending 任务 → 复用浏览器会话串行下载。"""
        import app_config
        if not app_config.is_legacy_polling_allowed():
            logger.info("公网模式下已隔离旧版 server.base_url 轮询回传通道，已跳过本次轮询")
            return CycleResult("idle", message="公网模式下已禁用旧版服务器轮询回传")
        self.poll_count += 1
        _emit(self.events.on_poll_start, self.poll_count)
        _emit(self.events.on_status_change, "轮询中")

        try:
            if not (cfg.get("server_base_url") or "").strip():
                msg = "未配置服务器请求地址"
                logger.error(msg)
                _emit(self.events.on_task_failure, "", msg)
                self.failure_count += 1
                return CycleResult("failure", message=msg)

            if not self.service.ensure_login(cfg):
                msg = "服务器登录失败"
                _emit(self.events.on_task_failure, "", msg)
                self.failure_count += 1
                return CycleResult("failure", message=msg)

            # 从 cfg 读取每次拉取数量；非法值回退到 BATCH_LIMIT
            try:
                batch_limit = int(cfg.get("poll_batch_limit", self.BATCH_LIMIT) or self.BATCH_LIMIT)
                if batch_limit <= 0:
                    batch_limit = self.BATCH_LIMIT
            except (TypeError, ValueError):
                batch_limit = self.BATCH_LIMIT

            # 批量拉取待下载任务（/api/bid-download/tasks?status=pending&limit=N）
            try:
                tasks = self.service.fetch_pending_tasks(
                    cfg, limit=batch_limit, status="pending",
                )
            except Exception as e:
                logger.exception("拉取待下载任务失败: %s", e)
                self.failure_count += 1
                _emit(self.events.on_task_failure, "", f"拉取任务失败: {e}")
                return CycleResult("failure", message=f"拉取任务失败: {e}")

            if not tasks:
                logger.debug("当前无待下载任务")
                return CycleResult("idle", message="当前无待下载任务")

            logger.info("本轮批量处理 %d 个待下载任务", len(tasks))
            return self._execute_batch(cfg, tasks)

        except Exception as e:
            logger.exception("轮询执行异常: %s", e)
            self.failure_count += 1
            _emit(self.events.on_task_failure, "", f"轮询执行异常: {e}")
            return CycleResult("failure", message=f"轮询执行异常: {e}")

        finally:
            _emit(self.events.on_status_change, "空闲")

    # ─────────── 批量执行（会话复用） ───────────

    def _execute_batch(
        self, cfg: dict[str, Any], tasks: list[dict[str, Any]],
    ) -> CycleResult:
        """一次开启持久会话（浏览器 + 登录 + 身份选择），串行执行每个任务。

        失败隔离：任一任务失败不中断整批；若检测到浏览器会话崩溃，尝试重建一次。
        """
        from ecp_flow import open_persistent_session, close_persistent_session

        _emit(self.events.on_batch_start, len(tasks))

        # 尝试开启持久会话；失败时降级为"每任务自建"模式（不阻塞整轮）
        robot = self._open_session_safely(cfg)

        successes = 0
        failures = 0
        skips = 0
        last_success_task_id = ""
        last_success_zip: Path | None = None
        first_failure_msg = ""

        try:
            for idx, task in enumerate(tasks, start=1):
                task_id = str(task.get("task_id") or "").strip()
                project_code = str(task.get("project_code") or "").strip()
                subbid_name = str(task.get("subbid_name") or "").strip()
                lot_code = str(task.get("lot_code") or "").strip()

                logger.info(
                    "[批量 %d/%d] task_id=%s project=%s subbid=%s",
                    idx, len(tasks), task_id or "-", project_code, subbid_name,
                )
                _emit(self.events.on_task_received, task)

                # 字段校验
                if not task_id:
                    msg = "任务字段不完整: 缺少 task_id"
                    logger.error(msg)
                    _emit(self.events.on_task_failure, "", msg)
                    failures += 1
                    self.failure_count += 1
                    if not first_failure_msg:
                        first_failure_msg = msg
                    continue
                if not project_code or not subbid_name:
                    msg = f"任务字段不完整: project_code={project_code!r} subbid_name={subbid_name!r}"
                    logger.error(msg)
                    self.service.report_failure(cfg, task_id, msg)
                    _emit(self.events.on_task_failure, task_id, msg)
                    failures += 1
                    self.failure_count += 1
                    if not first_failure_msg:
                        first_failure_msg = msg
                    continue

                # 同 task_id 去重（避免重复执行；last_task_id 跨轮询保持）
                if task_id == self.last_task_id:
                    skip_msg = f"任务 {task_id} 已执行过，跳过重复执行"
                    logger.info(skip_msg)
                    _emit(self.events.on_task_skipped, task_id, skip_msg)
                    skips += 1
                    continue

                # 若会话已死，尝试重建一次（只重建一次，失败就走无会话模式）
                if robot is not None and not self._is_session_alive(robot):
                    logger.warning("检测到持久会话已失效，尝试重建…")
                    self._close_session_quietly(robot)
                    robot = self._open_session_safely(cfg)

                res = self._execute_task(
                    cfg, task, task_id,
                    project_code, subbid_name, lot_code,
                    robot=robot,
                )
                if res.outcome == "success":
                    successes += 1
                    last_success_task_id = task_id
                    last_success_zip = res.zip_path
                elif res.outcome == "skip":
                    skips += 1
                else:
                    failures += 1
                    if not first_failure_msg:
                        first_failure_msg = res.message

        finally:
            if robot is not None:
                self._close_session_quietly(robot)

        # 聚合到 CycleResult：有任一成功就当本轮 success，否则 failure
        summary = f"批量结果: 成功={successes} 失败={failures} 跳过={skips} / 共 {len(tasks)}"
        logger.info(summary)

        if successes > 0:
            return CycleResult(
                "success",
                task_id=last_success_task_id,
                zip_path=last_success_zip,
                message=summary,
            )
        if failures > 0:
            return CycleResult(
                "failure",
                message=first_failure_msg or summary,
            )
        # 全部 skip（例如都是已执行过的 task_id）
        return CycleResult("skip", message=summary)

    # ─────────── 会话辅助 ───────────

    def _open_session_safely(self, cfg: dict[str, Any]):
        """尝试开启持久会话；失败返回 None（走"每任务自建"降级路径）。"""
        from ecp_flow import open_persistent_session

        try:
            return asyncio.run(
                open_persistent_session(
                    username=cfg["ecp_username"],
                    password=cfg["ecp_password"],
                    ukey_pin=cfg["ukey_pin"],
                    page_click_delay_sec=cfg.get("page_click_delay_sec", 1),
                    ecp_headless=cfg.get("ecp_headless") or None,
                    download_dir_base=cfg.get("download_dir", "") or None,
                )
            )
        except Exception as e:
            logger.warning("开启持久会话失败，回退为每任务自建浏览器: %s", e)
            return None

    def _close_session_quietly(self, robot) -> None:
        from ecp_flow import close_persistent_session
        try:
            asyncio.run(close_persistent_session(robot))
        except Exception as e:
            logger.debug("关闭持久会话异常（忽略）: %s", e)

    @staticmethod
    def _is_session_alive(robot) -> bool:
        """快速探活：能读取 current_url 就认为会话活着。"""
        driver = getattr(robot, "driver", None)
        if driver is None:
            return False
        try:
            _ = driver.current_url
            return True
        except Exception:
            return False

    # ─────────── 执行单个任务 ───────────

    def _execute_task(
        self,
        cfg: dict[str, Any],
        task: dict[str, Any],
        task_id: str,
        project_code: str,
        subbid_name: str,
        lot_code: str = "",
        *,
        robot=None,
    ) -> CycleResult:
        """执行一个任务。

        robot:
            None - 自建浏览器会话（单次调用 / 持久会话降级路径 / 调试模式）
            非空 - 复用外部持久会话，跳过登录与身份选择；执行完不关闭浏览器。
        """
        from ecp_flow import ukey_login_test  # 延迟导入避免启动时加载 Selenium

        self.task_count += 1
        _emit(self.events.on_task_started, task_id, project_code, subbid_name)

        logger.info(
            "开始执行任务: task_id=%s project=%s subbid=%s (%s)",
            task_id, project_code, subbid_name,
            "会话复用" if robot is not None else "自建会话",
        )

        # 每任务独立下载子目录，避免跨任务串扰
        task_download_dir = _build_task_download_dir(cfg.get("download_dir", ""), task_id)
        task_download_dir.mkdir(parents=True, exist_ok=True)

        # 期望分包数（来自服务端 NoticeLot.package_count）：用于下载校验与日志对比
        try:
            expected_package_count = int(task.get("package_count") or 0)
        except (TypeError, ValueError):
            expected_package_count = 0

        # 单批次勾选上限（弹框内多分包下载时拆批，默认 25）
        try:
            popup_batch_max = int(cfg.get("popup_batch_max", 25) or 25)
            if popup_batch_max <= 0:
                popup_batch_max = 25
        except (TypeError, ValueError):
            popup_batch_max = 25

        download_start_ts = datetime.now().timestamp() - 2
        try:
            result = asyncio.run(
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
                    download_dir=str(task_download_dir),
                    popup_batch_max=popup_batch_max,
                    expected_package_count=expected_package_count,
                    robot=robot,
                )
            )
        except Exception as e:
            logger.exception("执行下载流程异常: %s", e)
            err = f"执行下载流程异常: {e}"
            self.service.report_failure(cfg, task_id, err)
            _emit(self.events.on_task_failure, task_id, err)
            self.failure_count += 1
            return CycleResult("failure", task_id=task_id, message=err)

        # 读取下载数量 / 消息（新的 ecp_flow 返回约定；旧版本回退到默认值）
        downloaded_count = int(result.get("downloaded_package_count") or 0)
        result_message = str(result.get("message") or "").strip()
        failed_batches = result.get("failed_batches") or []
        error_code = result.get("error", "") or ""
        # 完整消息：以 ecp_flow 返回的 message 为主；包含"已下载 N/M 个分包"等关键信息
        callback_msg = result_message or (
            f"已下载 {downloaded_count} 个分包"
            if downloaded_count > 0 else "下载失败"
        )

        # ── 失败分支：无任何下载产出 ──
        if not result.get("success") and downloaded_count == 0:
            # 不可下载类（BOSP等）单独处理，不计入失败
            if error_code in ("bosp_required", "not_downloadable"):
                logger.info("任务不可下载: %s", callback_msg)
                self.service.report_not_downloadable(cfg, task_id, callback_msg)
                _emit(self.events.on_task_not_downloadable, task_id, callback_msg)
                return CycleResult("not_downloadable", task_id=task_id, message=callback_msg)
            logger.error("任务执行失败: %s", callback_msg)
            self.service.report_failure(
                cfg, task_id, callback_msg, package_count=downloaded_count,
            )
            _emit(self.events.on_task_failure, task_id, callback_msg)
            self.failure_count += 1
            return CycleResult("failure", task_id=task_id, message=callback_msg)

        # ── 成功 / 部分成功：有 zip 需要上传 ──
        zip_file = self.service.resolve_zip_for_callback(
            result.get("downloaded_files", []),
            download_start_ts,
            str(task_download_dir),
            task_id,
        )
        if not zip_file:
            # 走到这说明 ecp_flow 报成功但本地没找到 zip —— 异常路径，按失败处理
            err = "未找到可回传 zip 文件"
            if downloaded_count > 0:
                err = f"{err}（已下载 {downloaded_count} 个分包但定位不到产出）"
            logger.error(err)
            self.service.report_failure(
                cfg, task_id, err, package_count=downloaded_count,
            )
            _emit(self.events.on_task_failure, task_id, err)
            self.failure_count += 1
            return CycleResult("failure", task_id=task_id, message=err)

        _emit(self.events.on_status_change, "上传文件中")

        # 部分下载成功（failed_batches 非空但 downloaded>0）→ 上传 zip 并标记 partial_success
        # 完全失败（downloaded=0）→ 上传 zip 并标记 failed
        # 完整成功 → 上传 zip 并标记 completed
        if not result.get("success") and downloaded_count > 0 and failed_batches:
            upload_status = "partial_success"
        elif not result.get("success"):
            upload_status = "failed"
        else:
            upload_status = "completed"

        if self.service.push_file(
            cfg, task, zip_file,
            status=upload_status,
            message=callback_msg,
            package_count=downloaded_count,
        ):
            logger.info(
                "任务回调上传成功 (status=%s): %s | %s",
                upload_status, zip_file.name, callback_msg,
            )
            self.last_task_id = task_id
            if upload_status == "completed":
                self.success_count += 1
                _emit(self.events.on_task_success, task_id, zip_file)
                return CycleResult(
                    "success", task_id=task_id, zip_path=zip_file,
                    message=callback_msg,
                )
            # 部分失败：仍占用一次 failure_count，但 zip 已保留
            self.failure_count += 1
            _emit(self.events.on_task_failure, task_id, callback_msg)
            return CycleResult(
                "failure", task_id=task_id, zip_path=zip_file,
                message=callback_msg,
            )

        err = f"回调上传失败: {zip_file.name}"
        logger.error(err)
        self.service.report_failure(
            cfg, task_id, err, package_count=downloaded_count,
        )
        _emit(self.events.on_task_failure, task_id, err)
        self.failure_count += 1
        return CycleResult("failure", task_id=task_id, zip_path=zip_file, message=err)


# ─────────────────────────── 工具 ───────────────────────────


def _build_task_download_dir(base_download_dir: str, task_id: str) -> Path:
    from app_config import user_data_dir
    base = Path(base_download_dir or str(user_data_dir() / "download"))
    if not base.is_absolute():
        base = (Path.cwd() / base).resolve()
    safe_id = str(task_id).replace("/", "_").replace("\\", "_").strip() or "task"
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return base / f"task_{safe_id}_{stamp}"
