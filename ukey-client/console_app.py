"""ECP 标书下载控制台客户端（无 GUI 版）

从服务器拉取任务，自动 UKey 登录 ECP 下载标书，再回调上传 zip。
语义与 desktop_app.py 的 poll_once 一致，但完全在终端中运行。

用法:
    python console_app.py                 # 持续轮询（默认 10s 间隔）
    python console_app.py --once          # 单次执行
    python console_app.py --interval 30   # 自定义轮询间隔
    python console_app.py --task-id 42    # 仅调试 task_id=42 的任务（单次）
    python console_app.py -v              # DEBUG 级日志
"""
from __future__ import annotations

import argparse
import logging
import signal
import sys
import time
from typing import Any

from app_config import CONFIG_FILE, DEFAULT_TASK_ENDPOINT, DEFAULT_UPLOAD_ENDPOINT, POLL_INTERVAL_SECONDS, load_config
from logging_setup import setup_logging
from server_client import TaskExecutionService
from task_runner import CycleResult, TaskRunner


logger = logging.getLogger("console_app")


# ─────────────────────────── 可选：单任务模式 ───────────────────────────


class _SingleTaskService(TaskExecutionService):
    """调试用：固定返回指定 task_id 的任务（忽略 status 过滤，也绕过 last_task_id 去重）。"""

    def __init__(self, task_id: str):
        super().__init__()
        self._target_task_id = str(task_id)

    def _fetch_target(self, cfg: dict[str, Any]) -> dict[str, Any] | None:
        url = self.join_url(cfg["server_base_url"], cfg.get("task_endpoint", DEFAULT_TASK_ENDPOINT))
        # 调试模式：不带 status 过滤，方便命中 completed / failed 的目标任务
        resp = self.session.get(url, timeout=20)
        if resp.status_code == 401:
            logger.warning("会话过期，尝试重新登录")
            self._logged_in = False
            if not self.login(cfg):
                resp.raise_for_status()
            resp = self.session.get(url, timeout=20)
        resp.raise_for_status()
        payload = resp.json()

        for raw in self.extract_tasks(payload):
            task = self.normalize_task(raw)
            if task.get("task_id") == self._target_task_id:
                logger.info("定向任务命中: task_id=%s", self._target_task_id)
                return task

        logger.warning("未找到指定 task_id=%s 的任务", self._target_task_id)
        return None

    # --- 兼容 TaskRunner 的批量接口：返回 0/1 条命中任务 ---
    def fetch_pending_tasks(
        self, cfg: dict[str, Any], *, limit: int = 30, status: str | None = "pending",
    ) -> list[dict[str, Any]]:
        task = self._fetch_target(cfg)
        return [task] if task else []

    def fetch_current_task(self, cfg: dict[str, Any]) -> dict[str, Any] | None:
        return self._fetch_target(cfg)


# ─────────────────────────── 主流程 ───────────────────────────


class ConsoleApp:
    def __init__(
        self,
        cfg: dict[str, Any],
        task_id: str | None = None,
        interval: int = POLL_INTERVAL_SECONDS,
        once: bool = False,
    ):
        self.cfg = cfg
        self.interval = interval
        self.once = once or bool(task_id)

        service = _SingleTaskService(task_id) if task_id else TaskExecutionService()
        self.runner = TaskRunner(service=service)
        self._stop = False

    def request_stop(self) -> None:
        self._stop = True

    def run(self) -> int:
        logger.info("ECP 标书下载控制台客户端启动")
        logger.info("配置文件: %s", CONFIG_FILE)
        logger.info("服务器地址: %s", self.cfg.get("server_base_url") or "(未配置)")
        logger.info("任务接口: %s", DEFAULT_TASK_ENDPOINT)
        logger.info("回调接口: %s", DEFAULT_UPLOAD_ENDPOINT)
        logger.info("下载目录: %s", self.cfg.get("download_dir"))
        logger.info("轮询间隔: %ds %s", self.interval, "(单次模式)" if self.once else "")
        logger.info("按 Ctrl+C 退出")

        while not self._stop:
            logger.info("─" * 60)
            logger.info("[轮询 #%d]", self.runner.poll_count + 1)
            result: CycleResult = self.runner.run_once(self.cfg)
            logger.info(
                "[轮询 #%d] 结果: %s (task_id=%s) %s",
                self.runner.poll_count,
                result.outcome,
                result.task_id or "-",
                result.message,
            )

            if self.once:
                break
            self._sleep_interruptible(self.interval)

        logger.info(
            "退出：累计轮询 %d 次 / 成功 %d / 失败 %d",
            self.runner.poll_count,
            self.runner.success_count,
            self.runner.failure_count,
        )
        return 0 if self.runner.failure_count == 0 else 1

    def _sleep_interruptible(self, seconds: int) -> None:
        for _ in range(max(0, seconds)):
            if self._stop:
                return
            time.sleep(1)


# ─────────────────────────── CLI ───────────────────────────


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="ECP 标书下载控制台客户端")
    p.add_argument("--once", action="store_true", help="单次轮询后退出")
    p.add_argument(
        "--interval", type=int, default=None,
        help=f"轮询间隔秒数（默认读取 config.toml 的 [runtime].poll_interval_sec，回退到 {POLL_INTERVAL_SECONDS}）",
    )
    p.add_argument(
        "--task-id", dest="task_id",
        help="仅执行指定 task_id（调试用，隐含 --once，忽略 status 过滤）",
    )
    p.add_argument("-v", "--verbose", action="store_true", help="DEBUG 级日志")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    setup_logging(level=logging.DEBUG if args.verbose else logging.INFO)

    cfg = load_config()
    # CLI --interval 显式优先；否则用 config.toml 中的 poll_interval_sec；再回退到模块默认
    interval = args.interval if args.interval is not None else int(
        cfg.get("poll_interval_sec", POLL_INTERVAL_SECONDS) or POLL_INTERVAL_SECONDS
    )
    app = ConsoleApp(
        cfg,
        task_id=args.task_id,
        interval=max(1, interval),
        once=args.once,
    )

    def _on_signal(signum, _frame):
        logger.info("收到信号 %s，正在优雅退出…", signum)
        app.request_stop()

    for sig_name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _on_signal)
            except Exception:
                pass

    try:
        return app.run()
    except KeyboardInterrupt:
        logger.info("用户中断")
        return 130


if __name__ == "__main__":
    sys.exit(main())
