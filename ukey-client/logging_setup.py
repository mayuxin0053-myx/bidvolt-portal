"""统一的 logging 初始化与 GUI 桥接。

所有模块都使用标准 ``logging`` 输出；GUI 把日志通过自定义 Handler 桥接到
Tk Text 控件的队列，控制台模式则直接走 StreamHandler。
"""
from __future__ import annotations

import io
import logging
import queue
import sys
from typing import Optional


LOG_FORMAT = "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
LOG_DATEFMT = "%Y-%m-%d %H:%M:%S"


# ─────────────────────────── 控制台 ───────────────────────────


def _make_utf8_stream_handler() -> logging.Handler:
    """输出到 stdout，强制 UTF-8 避免 Windows 中文乱码。"""
    stream = sys.stdout
    try:
        # Python 3.7+ 标准 stdout 有 reconfigure
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    except Exception:
        # 某些环境（PyInstaller --windowed）下 stdout 可能为 None
        stream = io.TextIOWrapper(io.BytesIO(), encoding="utf-8", write_through=True)

    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging.Formatter(LOG_FORMAT, datefmt=LOG_DATEFMT))
    return handler


# ─────────────────────────── GUI 桥接 ───────────────────────────


class QueueHandler(logging.Handler):
    """把日志记录格式化后塞进 queue.Queue，供 Tk 主循环拉取。"""

    def __init__(self, log_queue: "queue.Queue[str]"):
        super().__init__()
        self.log_queue = log_queue
        self.setFormatter(
            logging.Formatter("%(asctime)s %(message)s", datefmt="%H:%M:%S")
        )

    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = self.format(record)
            self.log_queue.put(msg)
        except Exception:  # pragma: no cover - 不让日志失败影响业务
            self.handleError(record)


# ─────────────────────────── 初始化 ───────────────────────────


_ROOT_CONFIGURED = False


def setup_logging(
    level: int = logging.INFO,
    gui_queue: Optional["queue.Queue[str]"] = None,
    include_console: bool = True,
) -> None:
    """初始化根 logger。重复调用只会在需要时追加/调整 Handler。

    Parameters
    ----------
    level: 日志等级（默认 INFO）
    gui_queue: 若给定，则添加一个 QueueHandler 把日志推给 GUI Text 控件
    include_console: 是否同时输出到 stdout
    """
    global _ROOT_CONFIGURED

    root = logging.getLogger()
    root.setLevel(level)

    # 避免重复添加同类 handler
    existing_types = {type(h) for h in root.handlers}

    if include_console and logging.StreamHandler not in existing_types:
        # 仅当根 logger 尚无 StreamHandler 时添加
        root.addHandler(_make_utf8_stream_handler())

    if gui_queue is not None and not any(isinstance(h, QueueHandler) for h in root.handlers):
        root.addHandler(QueueHandler(gui_queue))

    # 降低第三方库噪音
    for noisy in ("urllib3", "selenium.webdriver.remote.remote_connection", "WDM"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    _ROOT_CONFIGURED = True


def get_logger(name: str) -> logging.Logger:
    """方便导入，语义与 ``logging.getLogger(name)`` 相同。"""
    return logging.getLogger(name)
