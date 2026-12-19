"""弈举投标助手共享色板、窗口图标与 DPI 尺寸。"""
from __future__ import annotations

import ctypes
import logging
import tkinter as tk
from ctypes import wintypes
from pathlib import Path
from tkinter import ttk

from PIL import Image, ImageTk

import app_config

logger = logging.getLogger(__name__)

FONT = "Microsoft YaHei UI"
BG = "#F4F7F6"
CARD = "#FFFFFF"
BORDER = "#DCE4E3"
TEXT = "#142120"
SUB = "#4E605E"
MUTED = "#7C8D8B"
BRAND = "#0F766E"
HOVER = "#0B5D56"
TINT = "#EEF8F6"
TINT_BORDER = "#B8DED8"
ERROR = "#DC2626"


def dpi_scale(window: tk.Misc) -> float:
    return max(1.0, round(window.winfo_fpixels("1i") / 96, 2))


def work_area(window: tk.Misc) -> tuple[int, int, int, int]:
    """主屏工作区，不含任务栏。"""
    rect = wintypes.RECT()
    if hasattr(ctypes, "windll") and ctypes.windll.user32.SystemParametersInfoW(
        0x0030, 0, ctypes.byref(rect), 0
    ):
        return rect.left, rect.top, rect.right, rect.bottom
    return 0, 0, window.winfo_screenwidth(), window.winfo_screenheight()


def _assets() -> list[Path]:
    # 同时检查内置 PNG 和 ICO，再回退安装目录，避免旧版残留图标覆盖新资源。
    return [
        base / name
        for base in dict.fromkeys((app_config.resource_dir(), app_config.app_dir()))
        for name in ("logo.png", "logo.ico")
        if (base / name).is_file()
    ]


def logo(size: int) -> Image.Image:
    for path in _assets():
        try:
            with Image.open(path) as source:
                return source.convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)
        except OSError as exc:
            logger.warning("无法读取图标 %s: %s", path, exc)
    return Image.new("RGBA", (size, size), "#006B58")


def logo_photo(window: tk.Misc, size: int) -> ImageTk.PhotoImage:
    return ImageTk.PhotoImage(logo(size), master=window)


def apply_window_icon(window: tk.Tk | tk.Toplevel) -> None:
    """为每个窗口明确设置图标。Windows 最后应用 ICO，让系统选用原生尺寸帧。"""
    default = isinstance(window, tk.Tk)
    assets = _assets()
    if not assets:
        logger.warning("未找到应用图标")
        return
    try:
        window.iconphoto(default, logo_photo(window, 256))
    except tk.TclError as exc:
        logger.warning("无法设置窗口 PNG 图标: %s", exc)
    for path in assets:
        if path.parent == assets[0].parent and path.suffix == ".ico":
            try:
                if default:
                    window.iconbitmap(default=str(path))
                window.iconbitmap(str(path))
            except tk.TclError as exc:
                logger.warning("无法设置窗口 ICO 图标: %s", exc)


def scroll_panel(parent: tk.Misc, *, white: bool = False) -> ttk.Frame:
    """主窗摘要和配置中心各页独立滚动，焦点移到视口外时自动跟随。"""
    background = CARD if white else BG
    canvas = tk.Canvas(parent, bg=background, bd=0, highlightthickness=0, width=1, height=1)
    bar = ttk.Scrollbar(parent, orient="vertical", command=canvas.yview)
    canvas.configure(yscrollcommand=bar.set)
    canvas.pack(fill="both", expand=True)
    content = ttk.Frame(canvas, style="Panel.TFrame" if white else "DialogPage.TFrame")
    item = canvas.create_window(0, 0, anchor="nw", window=content)

    def resize(_event):
        height = max(content.winfo_reqheight(), canvas.winfo_height())
        width = canvas.winfo_width()
        if height > canvas.winfo_height():
            if not bar.winfo_manager():
                bar.pack(side="right", fill="y", before=canvas)
        elif bar.winfo_manager():
            bar.pack_forget()
        canvas.itemconfigure(item, width=width, height=height)
        canvas.configure(scrollregion=(0, 0, width, height))

    def wheel(event):
        if str(event.widget).startswith(str(canvas)) and not isinstance(event.widget, ttk.Combobox):
            canvas.yview_scroll(-int(event.delta / 120), "units")

    def reveal(event):
        widget = event.widget
        if not str(widget).startswith(str(content)) or not widget.winfo_ismapped():
            return
        top = widget.winfo_rooty() - canvas.winfo_rooty()
        bottom = top + widget.winfo_height() - canvas.winfo_height()
        if top < 0 or bottom > 0:
            offset = top - 6 if top < 0 else bottom + 6
            canvas.yview_moveto((canvas.canvasy(0) + offset) / content.winfo_height())

    canvas.bind("<Configure>", resize)
    content.bind("<Configure>", resize)
    parent.winfo_toplevel().bind("<MouseWheel>", wheel, add="+")
    parent.winfo_toplevel().bind("<FocusIn>", reveal, add="+")
    return content
