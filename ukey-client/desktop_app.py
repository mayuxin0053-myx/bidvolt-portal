import logging
import os
import queue
import re
import subprocess
import sys
import tempfile
import threading
import webbrowser
import ctypes
import shutil
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import tkinter as tk
from tkinter import filedialog, messagebox, ttk

import carbon_ui as ui
from app_config import (
    CONFIG_FILE,
    POLL_INTERVAL_SECONDS,
    APP_NAME_CN,
    APP_VERSION,
    APP_COPYRIGHT,
    default_download_dir,
    resolve_effective_download_dir,
    user_data_dir,
    is_truthy,
    load_config as _load_config,
    save_config as _save_config,
)
from local_tasks import LocalDownloadManager
from logging_setup import setup_logging
from server_client import TaskExecutionService
from task_runner import CycleResult, RunnerEvents, TaskRunner
from ukey_login import UKeyClient
from portal_settings_dialog import (
    PORTAL_BRIDGE_PORT,
    PortalBridgeServer,
    PortalSettingsDialog,
    is_bridge_alive,
    is_portal_configured,
    register_bidbot_url_protocol,
    try_wake_existing_instance,
)

try:
    import pystray
except Exception:
    pystray = None


logger = logging.getLogger(__name__)


class DesktopClientApp:
    def __init__(self, root: tk.Tk, auto_open_settings: bool = False, show_main_window: bool = False):
        self.root = root
        self._auto_open_portal_settings = bool(auto_open_settings)
        self._show_main_window = bool(show_main_window)
        self._portal_settings_dlg: PortalSettingsDialog | None = None
        self._portal_bridge: PortalBridgeServer | None = None
        if not self._show_main_window:
            try:
                self.root.withdraw()
            except Exception:
                pass
        self.root.title(f"{APP_NAME_CN} v{APP_VERSION}")
        self.scale = ui.dpi_scale(self.root)
        self.root.resizable(True, True)
        self._poll_after_id = None  # 轮询 after 定时器 ID

        self.log_queue: queue.Queue[str] = queue.Queue()
        self.polling_enabled = True
        self.processing_task = False
        self.last_task_id = ""
        self.tray_icon = None
        self.tray_thread = None
        self.is_tray_hidden = False
        self.tray_warned = False
        self.monitor_poll_count = 0
        self.monitor_success_count = 0
        self.monitor_failure_count = 0
        self.logo_image = None       # 顶栏 40x40 logo

        self.config = self.load_config()
        self.task_service = TaskExecutionService()
        self.ukey_client = UKeyClient()
        self.ukey_status = "未检测"
        self.ukey_detail = ""

        # 先装 logging：所有模块的 logger.info/error 都会进 self.log_queue
        setup_logging(gui_queue=self.log_queue, include_console=False)

        # 任务轮询编排器（事件钩子桥接到 UI 监控状态）
        self.task_runner = TaskRunner(
            service=self.task_service,
            events=RunnerEvents(
                on_poll_start=lambda _n: self._track_poll_cycle(),
                on_batch_start=self._track_batch_start,
                on_task_started=self._track_task_started,
                on_task_success=lambda tid, zp: self._track_task_success(tid, zp.name),
                on_task_failure=lambda tid, msg: self._track_runtime_failure(msg, tid),
                on_task_not_downloadable=lambda tid, msg: self._track_not_downloadable(tid, msg),
                on_status_change=self.set_status,
            ),
        )

        self._setup_styles()
        self._build_ui()
        self._start_log_flush_loop()
        self._apply_window_icon()
        self._fix_window_bg_brush()
        self._center_window()
        self._schedule_periodic_update_check()
        self.root.protocol("WM_DELETE_WINDOW", self._hide_diagnostics)
        self.root.bind("<Map>", self._on_window_map)
        self.root.bind("<Unmap>", self._on_window_unmap)
        self._is_minimized = False

        # 本机直推下载与自动解压任务管理器（完全不依赖 Web 服务）
        self._local_tasks = LocalDownloadManager(on_change=self._on_local_task_change, auto_start=False)

        # 本机环回官网桥接服务（仅 127.0.0.1:58910）+ 当前用户 bidbot:// 协议注册
        self._portal_bridge = PortalBridgeServer(
            on_open_settings=lambda: self.root.after(0, self.open_portal_settings_dialog_from_wake),
            task_manager=self._local_tasks,
        )
        if not self._portal_bridge.start():
            # 同时启动时只有成功监听的一方可以启动工作线程、写协议或创建托盘。
            self._portal_bridge = None
            logger.warning("本机官网桥接端口已被占用，退出重复实例")
            if self._auto_open_portal_settings:
                try_wake_existing_instance()
            self.root.destroy()
            return
        self._local_tasks.start()
        if PORTAL_BRIDGE_PORT == 58910:
            register_bidbot_url_protocol()
        self._start_tray_icon()

        if self._show_main_window:
            self.root.after(0, self._force_window_to_front)

        # 启动流程：先完成启动判断与窗口策略，再进入本机直连就绪。
        self.root.after(0, self._run_startup_flow)

        # 启动时清理过期下载文件，之后每小时执行一次
        self._cleanup_old_downloads()
        self._cleanup_after_id = self.root.after(3600_000, self._periodic_cleanup)


    def _build_ui(self):
        self._init_config_vars()

        self.login_status_var = tk.StringVar(value="未登录")
        self.polling_mode_var = tk.StringVar(value="自动轮询中")
        self.runtime_status_var = tk.StringVar(value="空闲")
        self.last_poll_var = tk.StringVar(value="-")
        self.last_task_var = tk.StringVar(value="-")
        self._batch_total = 0
        self._batch_index = 0
        self._current_lot_code = ""
        self.ukey_status_var = tk.StringVar(value="未检测")
        self.ukey_detail_var = tk.StringVar(value="")
        self.logged_in_user_var = tk.StringVar(value="未配置")
        self.log_line_count_var = tk.StringVar(value="0 条日志")
        self.auto_scroll_var = tk.BooleanVar(value=True)
        self.config_file_var = tk.StringVar(value=f"配置文件:{CONFIG_FILE.name}")
        self.last_saved_var = tk.StringVar(value=self._get_last_saved_text())
        self.monitor_poll_count_var = tk.StringVar(value="0")
        self.monitor_success_count_var = tk.StringVar(value="0")
        self.monitor_failure_count_var = tk.StringVar(value="0")

        # 基本信息展示变量（预留给登录成功后由服务端同步；目前从 config 兜底）
        self.logged_in_credit_code_var = tk.StringVar(value="-")
        self.logged_in_enterprise_name_var = tk.StringVar(value="-")

        # 结算信息展示变量（由 _refresh_enterprise_summary 根据 config 刷新）
        self.settlement_user_name_display_var = tk.StringVar(value="-")
        self.settlement_mobile_display_var = tk.StringVar(value="-")
        self.settlement_tel_display_var = tk.StringVar(value="-")
        self.settlement_email_display_var = tk.StringVar(value="-")
        self.settlement_credit_code_display_var = tk.StringVar(value="-")
        self.settlement_address_display_var = tk.StringVar(value="-")
        self.settlement_zip_display_var = tk.StringVar(value="-")

        self._log_line_count = 0
        self._refresh_ui_summary()

        self.logo_image = ui.logo_photo(self.root, round(40 * ui.dpi_scale(self.root)))

        shell = ttk.Frame(self.root, style="App.TFrame", padding=(14, 12))
        shell.pack(fill=tk.BOTH, expand=True)

        # ─── 1. 标题块（顶栏） ───
        topbar_outer, topbar = self._make_bordered_card(shell, padding=(14, 12))
        topbar_outer.pack(fill=tk.X)
        topbar.columnconfigure(0, weight=1)
        topbar.columnconfigure(1, weight=0)

        brand = ttk.Frame(topbar, style="Topbar.TFrame")
        brand.grid(row=0, column=0, sticky="w")

        if self.logo_image is not None:
            tk.Label(brand, image=self.logo_image, bg=ui.CARD, bd=0, highlightthickness=0).pack(side=tk.LEFT, padx=(0, 10))

        brand_text = ttk.Frame(brand, style="Topbar.TFrame")
        brand_text.pack(side=tk.LEFT)
        ttk.Label(brand_text, text=f"{APP_NAME_CN}", style="AppTitle.TLabel").pack(anchor="w")
        ttk.Label(brand_text, text="国网 ECP 标书下载与自动解压", style="AppSubtitle.TLabel").pack(anchor="w", pady=(2, 0))

        toolbar = ttk.Frame(topbar, style="Topbar.TFrame")
        toolbar.grid(row=0, column=1, sticky="e")

        self.website_btn = ttk.Button(toolbar, text="打开官网", style="Ghost.TButton", command=self.open_website)
        self.website_btn.pack(side=tk.LEFT, padx=(0, 8))
        self.config_btn = ttk.Button(toolbar, text="配置中心", command=self.open_config_dialog)
        self.config_btn.pack(side=tk.LEFT, padx=(0, 2))

        self.login_toggle_btn = ttk.Button(toolbar, style="Primary.TButton", command=self._on_login_toggle, width=10)
        self.login_toggle_btn.pack(side=tk.LEFT, padx=(6, 0))
        self._add_tooltip(self.login_toggle_btn, "登录或退出 Web 账号")

        # ─── 2. 任务状态面板（合并监控指标，等宽等间距；右侧为暂停/恢复按钮） ───
        status_strip = ttk.Frame(shell, style="App.TFrame")
        status_strip.pack(fill=tk.X, pady=(8, 10))

        poll_actions = ttk.Frame(status_strip, style="App.TFrame")
        poll_actions.pack(side=tk.RIGHT, padx=(10, 0))
        self.toggle_btn = ttk.Button(poll_actions, command=self.toggle_polling)
        self.toggle_btn.pack(side=tk.LEFT)
        self._add_tooltip(self.toggle_btn, "暂停或恢复自动轮询")
        self._refresh_polling_controls()

        status_tiles = ttk.Frame(status_strip, style="App.TFrame")
        status_tiles.pack(side=tk.LEFT, fill=tk.X, expand=True)
        self._status_tile_labels: dict[str, ttk.Label] = {}
        tile_specs = [
            ("登录用户", self.logged_in_user_var),
            ("登录状态", self.login_status_var),
            ("电子钥匙", self.ukey_status_var),
            ("轮询状态", self.polling_mode_var),
            ("轮询次数", self.monitor_poll_count_var),
            ("成功任务", self.monitor_success_count_var),
            ("失败任务", self.monitor_failure_count_var),
        ]
        for col, (title, var) in enumerate(tile_specs):
            self._status_tile_labels[title] = self._create_header_metric(
                status_tiles, col, title, var, total=len(tile_specs)
            )

        self._build_main_content(shell)
        self._bind_status_var_traces()
        self._refresh_status_badges()
        self._refresh_enterprise_summary()

    def _build_main_content(self, parent: ttk.Frame):
        workspace = ttk.Frame(parent, style="App.TFrame")
        workspace.pack(fill=tk.BOTH, expand=True)
        workspace.columnconfigure(0, weight=7, uniform="workspace")
        workspace.columnconfigure(1, weight=3, uniform="workspace")
        workspace.rowconfigure(0, weight=1)

        # ─── 3. 运行日志 ───
        log_card_outer, log_card = self._make_bordered_card(workspace, padding=(14, 12))
        log_card_outer.grid(row=0, column=0, sticky="nsew", padx=(0, 8))

        log_header = ttk.Frame(log_card, style="Panel.TFrame")
        log_header.pack(fill=tk.X)

        ttk.Label(log_header, text="运行日志", style="PanelTitle.TLabel").pack(side=tk.LEFT)
        ttk.Label(log_header, textvariable=self.log_line_count_var, style="PanelCaption.TLabel").pack(side=tk.LEFT, padx=(10, 6))
        ttk.Button(log_header, text="清空日志", command=self.clear_log,
                   style="GhostSmall.TButton").pack(side=tk.LEFT, padx=(6, 0))

        self.auto_scroll_toggle = tk.Label(
            log_header,
            bg=ui.CARD,
            fg=ui.SUB,
            font=("Microsoft YaHei UI", 9),
            cursor="hand2",
            padx=6,
            pady=2,
        )
        self.auto_scroll_toggle.pack(side=tk.RIGHT)
        self.auto_scroll_toggle.bind("<Button-1>", lambda _e: self._toggle_auto_scroll())
        self._render_auto_scroll_toggle()

        # 第二行：状态 | 上次轮询 | 最近任务（并排）
        meta_row = ttk.Frame(log_card, style="Panel.TFrame")
        meta_row.pack(fill=tk.X, pady=(8, 0))
        self._create_inline_info(meta_row, "状态", self.runtime_status_var)
        self._create_inline_info(meta_row, "轮询时间", self.last_poll_var)
        self._create_inline_info(meta_row, "当前任务", self.last_task_var, width=0)

        log_panel = tk.Frame(log_card, bg=ui.BG, highlightthickness=1, highlightbackground=ui.BORDER, bd=0)
        log_panel.pack(fill=tk.BOTH, expand=True, pady=(10, 0))

        self.log_text = tk.Text(
            log_panel,
            wrap=tk.WORD,
            font=("Consolas", 9),
            bg=ui.BG,
            fg=ui.TEXT,
            insertbackground=ui.TEXT,
            selectbackground=ui.TINT_BORDER,
            relief=tk.FLAT,
            bd=0,
            padx=10,
            pady=8,
        )
        self.log_text.pack(side=tk.LEFT, fill=tk.BOTH, expand=True)

        log_scrollbar = ttk.Scrollbar(log_panel, orient=tk.VERTICAL, command=self.log_text.yview)
        log_scrollbar.pack(side=tk.RIGHT, fill=tk.Y, padx=(0, 2), pady=2)
        self.log_text.configure(yscrollcommand=log_scrollbar.set)

        # ─── 4. 企业基本信息 ───
        sidebar = ttk.Frame(workspace, style="App.TFrame")
        sidebar.grid(row=0, column=1, sticky="nsew")
        sidebar.columnconfigure(0, weight=1)
        sidebar.rowconfigure(0, weight=1)

        enterprise_card_outer, summary = self._make_bordered_card(sidebar, padding=(14, 12))
        enterprise_card = ui.scroll_panel(summary, white=True)
        enterprise_card_outer.grid(row=0, column=0, sticky="nsew")

        # —— 基本信息（登录后由平台同步） ——
        basic_box = self._create_section_box(enterprise_card, "基本信息")
        for caption, var in (
            ("信用代码", self.logged_in_credit_code_var),
            ("企业名称", self.logged_in_enterprise_name_var),
        ):
            self._create_stacked_field(basic_box, caption, var)

        # —— 结算信息（来源：本地配置） ——
        # 采用两列等宽网格布局：语义相关项两两成对放一行，充分利用侧栏宽度。
        #   行 0：联系人      | 电子邮箱
        #   行 1：联系电话    | 固定电话
        #   行 2：企业信用号码（跨两列）
        #   行 3：企业联系地址（跨两列，含邮编）
        settle_box = self._create_section_box(enterprise_card, "结算信息")
        settle_box.columnconfigure(0, weight=1, uniform="settle_col")
        settle_box.columnconfigure(1, weight=1, uniform="settle_col")

        def _grid_settle_field(row: int, col: int, caption: str,
                                var: tk.StringVar, columnspan: int = 1) -> None:
            cell = tk.Frame(settle_box, bg=ui.CARD)
            cell.grid(
                row=row, column=col, columnspan=columnspan,
                sticky="nsew",
                padx=(0, 8) if (col == 0 and columnspan == 1) else (0, 0),
                pady=(0, 6),
            )
            tk.Label(
                cell, text=caption, bg=ui.CARD, fg=ui.SUB,
                font=("Microsoft YaHei UI", 8), anchor="w",
            ).pack(anchor="w", fill=tk.X)
            value = tk.Label(
                cell, textvariable=var, bg=ui.CARD, fg=ui.TEXT,
                font=("Microsoft YaHei UI", 9, "bold"),
                wraplength=140, justify=tk.LEFT, anchor="w",
            )
            value.pack(anchor="w", pady=(1, 0), fill=tk.X)
            value.bind("<Configure>", lambda e: value.configure(wraplength=max(1, e.width)))

        _grid_settle_field(0, 0, "联系人", self.settlement_user_name_display_var)
        _grid_settle_field(0, 1, "电子邮箱", self.settlement_email_display_var)
        _grid_settle_field(1, 0, "联系电话", self.settlement_mobile_display_var)
        _grid_settle_field(1, 1, "固定电话", self.settlement_tel_display_var)
        _grid_settle_field(2, 0, "企业信用号码", self.settlement_credit_code_display_var, columnspan=2)
        _grid_settle_field(3, 0, "企业联系地址", self.settlement_address_display_var, columnspan=2)

        config_meta = ttk.Frame(enterprise_card, style="Panel.TFrame")
        config_meta.pack(fill=tk.X, pady=(8, 0), side=tk.BOTTOM)
        ttk.Label(config_meta, textvariable=self.config_file_var, style="PanelCaption.TLabel").pack(anchor="w")
        ttk.Label(config_meta, textvariable=self.last_saved_var, style="PanelCaption.TLabel").pack(anchor="w")

    def _init_config_vars(self):
        self.server_base_var = tk.StringVar(value=self.config.get("server_base_url", ""))

        self.web_username_var = tk.StringVar(value=self.config.get("web_username", ""))
        self.web_password_var = tk.StringVar(value=self.config.get("web_password", ""))

        self.ecp_username_var = tk.StringVar(value=self.config.get("ecp_username", ""))
        self.ecp_password_var = tk.StringVar(value=self.config.get("ecp_password", ""))
        self.ukey_pin_var = tk.StringVar(value=self.config.get("ukey_pin", ""))
        self.page_click_delay_var = tk.StringVar(value=str(self.config.get("page_click_delay_sec", 1)))
        self.poll_interval_var = tk.StringVar(value=str(self.config.get("poll_interval_sec", POLL_INTERVAL_SECONDS)))
        self.poll_batch_limit_var = tk.StringVar(value=str(self.config.get("poll_batch_limit", 20)))
        self.download_dir_var = tk.StringVar(
            value=resolve_effective_download_dir(self.config.get("download_dir", ""))
        )

        self.enterprise_credit_code_var = tk.StringVar(
            value=self.config.get("enterprise_credit_code", "") or self.config.get("ecp_username", "")
        )
        self.enterprise_name_var = tk.StringVar(value=self.config.get("enterprise_name", ""))

        self.settlement_user_name_var = tk.StringVar(value=self.config.get("settlement_user_name", ""))
        self.settlement_mobile_var = tk.StringVar(value=self.config.get("settlement_mobile", ""))
        self.settlement_org_addr_var = tk.StringVar(value=self.config.get("settlement_org_addr", ""))
        self.settlement_zip_var = tk.StringVar(value=self.config.get("settlement_zip", ""))
        self.settlement_tel_var = tk.StringVar(value=self.config.get("settlement_tel", ""))
        self.settlement_email_var = tk.StringVar(value=self.config.get("settlement_email", ""))
        self.ecp_headless_var = tk.StringVar(value=self._headless_display_value(self.config.get("ecp_headless", "true")))
        self.show_tray_icon_var = tk.StringVar(value=self._tray_display_value(self.config.get("show_tray_icon", "false")))

    def open_config_dialog(self):
        dlg = tk.Toplevel(self.root)
        dlg.title(f"{APP_NAME_CN} · 配置中心")
        ui.apply_window_icon(dlg)
        left, top, right, bottom = ui.work_area(self.root)
        dlg_w = min(round(980 * self.scale), right - left - 20)
        dlg_h = min(round(700 * self.scale), bottom - top - round(58 * self.scale))
        dlg.minsize(min(round(880 * self.scale), dlg_w), min(560, dlg_h))
        dlg.transient(self.root)
        dlg.grab_set()  # 模态对话框
        # 跟踪 grab 状态：最小化时释放，恢复时重新 grab
        dlg._grab_active = True
        dlg.bind("<Unmap>", lambda e, d=dlg: self._on_modal_unmap(d, e))
        dlg.bind("<Map>", lambda e, d=dlg: self._on_modal_map(d, e))
        # 居中于主窗口
        px = self.root.winfo_x() + (self.root.winfo_width() - dlg_w) // 2
        py = self.root.winfo_y() + (self.root.winfo_height() - dlg_h) // 2
        px = max(left, min(px, right - dlg_w - 10))
        py = max(top, min(py, bottom - dlg_h - round(48 * self.scale)))
        dlg.geometry(f"{dlg_w}x{dlg_h}+{px}+{py}")
        dlg.configure(bg=ui.BG)
        dlg.protocol("WM_DELETE_WINDOW", lambda: self._cancel_config_dialog(dlg))
        dlg.bind("<Escape>", lambda _event: self._cancel_config_dialog(dlg))
        dlg.bind("<Control-s>", lambda _event: self._save_and_close_dialog(dlg))

        container = ttk.Frame(dlg, style="App.TFrame", padding=(18, 16))
        container.pack(fill=tk.BOTH, expand=True)

        dialog_head_outer, dialog_head = self._make_bordered_card(container, padding=(16, 14))
        dialog_head_outer.pack(fill=tk.X, pady=(0, 12))
        title_row = ttk.Frame(dialog_head, style="Panel.TFrame")
        title_row.pack(fill=tk.X)
        tk.Label(title_row, image=self.logo_image, bg=ui.CARD, bd=0).pack(side=tk.LEFT, padx=(0, 12))
        ttk.Label(title_row, text=APP_NAME_CN, style="DialogTitle.TLabel").pack(side=tk.LEFT)
        tk.Frame(title_row, width=1, height=22, bg=ui.BORDER).pack(side=tk.LEFT, padx=12)
        ttk.Label(title_row, text="配置中心", style="PanelTitle.TLabel").pack(side=tk.LEFT)
        ttk.Button(title_row, text="重新加载", command=self._reload_config_from_disk).pack(side=tk.RIGHT)
        ttk.Button(title_row, text="打开配置文件", style="Ghost.TButton",
                   command=self._open_config_file).pack(side=tk.RIGHT, padx=(0, 8))

        notebook = ttk.Notebook(container, style="App.TNotebook")
        notebook.pack(fill=tk.BOTH, expand=True)

        def page(title: str) -> ttk.Frame:
            frame = ttk.Frame(notebook, style="DialogPage.TFrame", padding=12)
            notebook.add(frame, text=title)
            return ui.scroll_panel(frame)

        server_tab = page("Web 服务")
        account_tab = page("ECP 账号")
        settlement_tab = page("结算 / 企业信息")
        runtime_tab = page("运行选项")
        env_tab = page("环境检测")
        about_tab = page("关于")

        # ─── 关于选项卡 ───
        about_card, about = self._make_bordered_card(about_tab)
        about_card.pack(fill=tk.BOTH, expand=True)
        about_center = ttk.Frame(about, style="Panel.TFrame")
        about_center.pack(expand=True, pady=12)
        about_center.logo = ui.logo_photo(dlg, round(64 * ui.dpi_scale(dlg)))
        tk.Label(about_center, image=about_center.logo, bg=ui.CARD, bd=0).pack(pady=(0, 12))
        ttk.Label(about_center, text=APP_NAME_CN, style="AppTitle.TLabel").pack()
        ttk.Label(about_center, text=f"v{APP_VERSION}", style="AppSubtitle.TLabel").pack(pady=(2, 10))
        ttk.Label(about_center, text="国网 ECP 标书下载与自动解压", style="DialogHint.TLabel").pack()
        ttk.Label(about_center, text=APP_COPYRIGHT, style="PanelCaption.TLabel").pack(pady=(4, 18))
        ttk.Button(about_center, text="检查更新", style="Primary.TButton",
                   command=self._check_update_from_about).pack()

        server_box_outer, server_box = self._make_section_card(server_tab, "平台连接与接口")
        server_box_outer.pack(fill=tk.X)
        server_box.columnconfigure(1, weight=1)
        server_entry = self._add_labeled_entry(server_box, 0, "服务器请求地址", self.server_base_var)
        self._add_labeled_entry(server_box, 1, "Web 登录用户名", self.web_username_var)
        self._add_labeled_entry(server_box, 2, "Web 登录密码", self.web_password_var, show="*")

        account_box_outer, account_box = self._make_section_card(account_tab, "国网 ECP 登录信息")
        account_box_outer.pack(fill=tk.X)
        account_box.columnconfigure(1, weight=1)
        self._add_labeled_entry(account_box, 0, "统一社会信用代码/组织机构代码", self.ecp_username_var)
        self._add_labeled_entry(account_box, 1, "登录密码", self.ecp_password_var, show="*")
        self._add_labeled_entry(account_box, 2, "UKey PIN 码", self.ukey_pin_var, show="*")
        self._add_labeled_entry(account_box, 3, "页面点击间隔（秒）", self.page_click_delay_var)

        runtime_box_outer, runtime_box = self._make_section_card(runtime_tab, "下载与运行方式")
        runtime_box_outer.pack(fill=tk.X)
        runtime_box.columnconfigure(1, weight=1)
        self._add_download_dir_row(runtime_box, 0)
        self._add_labeled_entry(runtime_box, 1, "轮询间隔（秒）", self.poll_interval_var)
        self._add_labeled_entry(runtime_box, 2, "每次拉取任务数量", self.poll_batch_limit_var)
        self._add_labeled_combobox(runtime_box, 3, "浏览器后台运行", self.ecp_headless_var, ["关闭", "开启"])
        self._add_labeled_combobox(runtime_box, 4, "系统托盘图标", self.show_tray_icon_var, ["隐藏", "显示"])

        enterprise_box_outer, enterprise_box = self._make_section_card(settlement_tab, "企业基本信息")
        enterprise_box_outer.pack(fill=tk.X, pady=(0, 12))
        enterprise_box.columnconfigure(1, weight=1)
        self._add_labeled_entry(enterprise_box, 0, "企业信用代码", self.enterprise_credit_code_var)
        self._add_labeled_entry(enterprise_box, 1, "企业名称", self.enterprise_name_var)

        settlement_box_outer, settlement_box = self._make_section_card(settlement_tab, "结算联系人信息")
        settlement_box_outer.pack(fill=tk.BOTH, expand=True)
        settlement_box.columnconfigure(0, weight=1)
        settlement_box.columnconfigure(1, weight=1)

        settlement_left = ttk.Frame(settlement_box, style="Panel.TFrame")
        settlement_right = ttk.Frame(settlement_box, style="Panel.TFrame")
        settlement_left.grid(row=0, column=0, sticky="nsew", padx=(0, 10))
        settlement_right.grid(row=0, column=1, sticky="nsew", padx=(10, 0))
        settlement_left.columnconfigure(1, weight=1)
        settlement_right.columnconfigure(1, weight=1)

        # 左右两列按语义成对排布：
        #   行 0：联系人姓名  |  电子邮箱
        #   行 1：联系人手机  |  固定电话
        #   行 2：联系人地址  |  邮政编码
        self._add_labeled_entry(settlement_left, 0, "结算联系人姓名", self.settlement_user_name_var)
        self._add_labeled_entry(settlement_left, 1, "结算联系人手机", self.settlement_mobile_var)
        self._add_labeled_entry(settlement_left, 2, "结算联系人地址", self.settlement_org_addr_var)
        self._add_labeled_entry(settlement_right, 0, "结算电子邮箱", self.settlement_email_var)
        self._add_labeled_entry(settlement_right, 1, "结算固定电话", self.settlement_tel_var)
        self._add_labeled_entry(settlement_right, 2, "结算邮政编码", self.settlement_zip_var)

        # ─── 环境检测选项卡 ───
        env_software_box_outer, env_software_box = self._make_section_card(env_tab, "软件依赖")
        env_software_box_outer.pack(fill=tk.X, pady=(0, 12))
        env_software_box.columnconfigure(1, weight=1)

        self.chrome_status_var = tk.StringVar()
        self.ukey_software_status_var = tk.StringVar()
        self._refresh_env_software_status()

        chrome_frame = ttk.Frame(env_software_box, style="Panel.TFrame")
        chrome_frame.grid(row=0, column=0, columnspan=2, sticky="w", pady=6)
        ttk.Label(chrome_frame, text="Chrome: ", style="Field.TLabel").pack(side=tk.LEFT)
        ttk.Label(chrome_frame, textvariable=self.chrome_status_var, style="InfoValue.TLabel").pack(side=tk.LEFT)
        ttk.Button(chrome_frame, text="下载", style="GhostSmall.TButton", command=lambda: webbrowser.open("https://www.google.cn/chrome/")).pack(side=tk.LEFT, padx=(8, 0))

        ukey_sw_frame = ttk.Frame(env_software_box, style="Panel.TFrame")
        ukey_sw_frame.grid(row=1, column=0, columnspan=2, sticky="w", pady=6)
        ttk.Label(ukey_sw_frame, text="电子钥匙: ", style="Field.TLabel").pack(side=tk.LEFT)
        ttk.Label(ukey_sw_frame, textvariable=self.ukey_software_status_var, style="InfoValue.TLabel").pack(side=tk.LEFT)
        ttk.Button(ukey_sw_frame, text="下载", style="GhostSmall.TButton", command=lambda: webbrowser.open("https://bosp.sgm.sgcc.com.cn/static/pdf/gysutc.zip")).pack(side=tk.LEFT, padx=(8, 0))

        ttk.Button(env_software_box, text="重新检测", style="TButton", command=self._refresh_env_software_status).grid(row=2, column=0, columnspan=2, pady=(8, 0))

        env_hardware_box_outer, env_hardware_box = self._make_section_card(env_tab, "电子钥匙状态")
        env_hardware_box_outer.pack(fill=tk.X)
        env_hardware_box.columnconfigure(1, weight=1)

        self.ukey_hardware_status_var = tk.StringVar(value=self.ukey_status)
        self.ukey_hardware_detail_var = tk.StringVar(value=self.ukey_detail)

        ttk.Label(env_hardware_box, text="插入状态", style="Field.TLabel").grid(row=0, column=0, sticky="nw", pady=8)
        ttk.Label(env_hardware_box, textvariable=self.ukey_hardware_status_var, style="InfoValue.TLabel").grid(row=0, column=1, sticky="w", pady=8, padx=(12, 0))

        ttk.Label(env_hardware_box, text="详细信息", style="Field.TLabel").grid(row=1, column=0, sticky="nw", pady=8)
        ttk.Label(env_hardware_box, textvariable=self.ukey_hardware_detail_var, style="InfoValue.TLabel", wraplength=500, justify=tk.LEFT).grid(row=1, column=1, sticky="w", pady=8, padx=(12, 0))

        ttk.Button(env_hardware_box, text="检测电子钥匙", style="TButton", command=self._env_check_ukey).grid(row=2, column=0, columnspan=2, pady=(8, 0))

        btn_row = ttk.Frame(container, style="App.TFrame")
        btn_row.pack(side=tk.BOTTOM, fill=tk.X, pady=(12, 0), before=notebook)
        ttk.Button(btn_row, text="保存并立即轮询", style="Primary.TButton",
                   command=lambda: self._save_poll_and_close_dialog(dlg)).pack(side=tk.RIGHT)
        ttk.Button(btn_row, text="保存并关闭", command=lambda: self._save_and_close_dialog(dlg)).pack(side=tk.RIGHT, padx=8)
        ttk.Button(btn_row, text="取消", style="Ghost.TButton",
                   command=lambda: self._cancel_config_dialog(dlg)).pack(side=tk.RIGHT)
        ttk.Label(btn_row, text="保存后将同步更新主界面摘要。", style="Footnote.TLabel").pack(side=tk.LEFT)
        dlg.after(80, server_entry.focus_set)

    def _capture_config_var_values(self) -> dict[str, str]:
        return {
            "server_base_var": self.server_base_var.get(),
            "web_username_var": self.web_username_var.get(),
            "web_password_var": self.web_password_var.get(),
            "ecp_username_var": self.ecp_username_var.get(),
            "ecp_password_var": self.ecp_password_var.get(),
            "ukey_pin_var": self.ukey_pin_var.get(),
            "page_click_delay_var": self.page_click_delay_var.get(),
            "poll_interval_var": self.poll_interval_var.get(),
            "poll_batch_limit_var": self.poll_batch_limit_var.get(),
            "download_dir_var": self.download_dir_var.get(),
            "enterprise_credit_code_var": self.enterprise_credit_code_var.get(),
            "enterprise_name_var": self.enterprise_name_var.get(),
            "settlement_user_name_var": self.settlement_user_name_var.get(),
            "settlement_mobile_var": self.settlement_mobile_var.get(),
            "settlement_org_addr_var": self.settlement_org_addr_var.get(),
            "settlement_zip_var": self.settlement_zip_var.get(),
            "settlement_tel_var": self.settlement_tel_var.get(),
            "settlement_email_var": self.settlement_email_var.get(),
            "ecp_headless_var": self.ecp_headless_var.get(),
            "show_tray_icon_var": self.show_tray_icon_var.get(),
        }

    def _restore_config_var_values(self, snapshot: dict[str, str]):
        for attr_name, value in snapshot.items():
            variable = getattr(self, attr_name, None)
            if isinstance(variable, tk.StringVar):
                variable.set(value)

    def _refresh_env_software_status(self):
        """刷新环境检测选项卡中的软件安装状态"""
        chrome_ok = self._check_chrome_installed()
        self.chrome_status_var.set("✓ 已安装" if chrome_ok else "✗ 未安装")

        ukey_sw_ok = self._check_ukey_software_installed()
        self.ukey_software_status_var.set("✓ 已安装" if ukey_sw_ok else "✗ 未安装")

        # 同步刷新电子钥匙硬件状态
        if hasattr(self, 'ukey_hardware_status_var'):
            self.ukey_hardware_status_var.set(self.ukey_status)
            self.ukey_hardware_detail_var.set(self.ukey_detail)

    def _env_check_ukey(self):
        """环境检测选项卡中点击"检测电子钥匙"按钮"""
        self.log("正在检测电子钥匙...")

        def _check():
            available = self._probe_ukey_state(silent=False)
            self.root.after(0, lambda: self.ukey_hardware_status_var.set(self.ukey_status))
            self.root.after(0, lambda: self.ukey_hardware_detail_var.set(self.ukey_detail))

        threading.Thread(target=_check, daemon=True).start()
        self._refresh_ui_summary()

    def _cancel_config_dialog(self, dlg: tk.Toplevel):
        dlg._grab_active = False
        dlg.grab_release()
        dlg.destroy()

    def _on_modal_unmap(self, dlg: tk.Toplevel, event):
        """模态对话框最小化时释放 grab，避免阻止主窗口恢复。"""
        if event.widget is not dlg:
            return
        if dlg._grab_active:
            try:
                dlg.grab_release()
            except Exception:
                pass

    def _on_modal_map(self, dlg: tk.Toplevel, event):
        """模态对话框恢复时重新 grab。"""
        if event.widget is not dlg:
            return
        if dlg._grab_active:
            try:
                dlg.grab_set()
            except Exception:
                pass

    def _save_and_close_dialog(self, dlg: tk.Toplevel):
        if self.save_config(show_message=False):
            self.log("配置已保存")
            self._apply_tray_icon_setting()
            dlg._grab_active = False
            dlg.grab_release()
            dlg.destroy()

    def _save_poll_and_close_dialog(self, dlg: tk.Toplevel):
        if self.save_config(show_message=False):
            self.log("配置已保存，开始立即轮询")
            self._apply_tray_icon_setting()
            dlg._grab_active = False
            dlg.grab_release()
            dlg.destroy()
            self.trigger_poll()

    def _add_labeled_entry(self, parent: ttk.Widget, row: int, label: str, variable: tk.StringVar, show: str | None = None):
        ttk.Label(parent, text=label, style="Field.TLabel").grid(row=row, column=0, sticky="nw", pady=8)
        entry = ttk.Entry(parent, textvariable=variable, style="Form.TEntry")
        if show:
            entry.configure(show=show)
        entry.grid(row=row, column=1, sticky="ew", pady=6, padx=(12, 0), ipady=2)
        return entry

    def _add_labeled_combobox(self, parent: ttk.Widget, row: int, label: str, variable: tk.StringVar, values: list[str]):
        ttk.Label(parent, text=label, style="Field.TLabel").grid(row=row, column=0, sticky="nw", pady=6)
        combo = ttk.Combobox(parent, textvariable=variable, values=values, state="readonly", style="Form.TCombobox")
        combo.grid(row=row, column=1, sticky="ew", pady=6, padx=(12, 0))
        return combo

    def _add_download_dir_row(self, parent: ttk.Widget, row: int):
        ttk.Label(parent, text="下载目录", style="Field.TLabel").grid(row=row, column=0, sticky="nw", pady=6)

        row_panel = ttk.Frame(parent, style="Panel.TFrame")
        row_panel.grid(row=row, column=1, sticky="ew", pady=6, padx=(12, 0))
        row_panel.columnconfigure(0, weight=1)

        entry = ttk.Entry(row_panel, textvariable=self.download_dir_var, font=("Consolas", 10), style="Form.TEntry")
        entry.grid(row=0, column=0, sticky="ew", ipady=2)
        ttk.Button(row_panel, text="选择目录", style="GhostSmall.TButton", command=self._browse_download_dir).grid(row=0, column=1, padx=(6, 0))
        ttk.Button(row_panel, text="打开目录", style="GhostSmall.TButton", command=self._open_download_dir).grid(row=0, column=2, padx=(6, 0))
        ttk.Button(row_panel, text="使用默认", style="GhostSmall.TButton", command=self._reset_download_dir).grid(row=0, column=3, padx=(6, 0))
        ttk.Button(row_panel, text="清空数据", style="GhostSmall.TButton", command=self._clear_all_downloads).grid(row=0, column=4, padx=(6, 0))
        return entry

    def _add_info_row(self, parent: ttk.Widget, row: int, label: str, value_var: tk.StringVar):
        ttk.Label(parent, text=label, style="InfoLabel.TLabel").grid(row=row, column=0, sticky="nw", pady=4)
        ttk.Label(parent, textvariable=value_var, style="InfoValue.TLabel", wraplength=320, justify=tk.LEFT).grid(row=row, column=1, sticky="w", pady=4, padx=(12, 0))

    def _create_inline_info(self, parent: ttk.Widget, title: str, value_var: tk.StringVar, width: int = 10):
        """内联 label-value；width=0 表示占据剩余空间（用于最后一项如"最近任务"）。"""
        item = ttk.Frame(parent, style="Panel.TFrame")
        if width == 0:
            item.pack(side=tk.LEFT, padx=(0, 0), fill=tk.X, expand=True)
        else:
            item.pack(side=tk.LEFT, padx=(0, 18))
        ttk.Label(item, text=title, style="InlineLabel.TLabel").pack(side=tk.LEFT)
        value_kwargs = {"textvariable": value_var, "style": "InlineValue.TLabel", "anchor": "w"}
        if width:
            value_kwargs["width"] = width
        value_label = ttk.Label(item, **value_kwargs)
        if width == 0:
            value_label.pack(side=tk.LEFT, padx=(6, 0), fill=tk.X, expand=True)
        else:
            value_label.pack(side=tk.LEFT, padx=(6, 0))

    def _create_stacked_field(self, parent: tk.Widget, caption: str, value_var: tk.StringVar):
        """企业信息卡用的紧凑字段：上行 caption（小灰），下行 value（加粗）。父容器应为白底。"""
        item = tk.Frame(parent, bg=ui.CARD)
        item.pack(fill=tk.X, pady=(0, 6))
        tk.Label(item, text=caption, bg=ui.CARD, fg=ui.SUB,
                 font=("Microsoft YaHei UI", 8), anchor="w").pack(anchor="w", fill=tk.X)
        value = tk.Label(item, textvariable=value_var, bg=ui.CARD, fg=ui.TEXT,
                 font=("Microsoft YaHei UI", 9, "bold"),
                 wraplength=240, justify=tk.LEFT, anchor="w")
        value.pack(anchor="w", pady=(1, 0), fill=tk.X)
        value.bind("<Configure>", lambda e: value.configure(wraplength=max(1, e.width)))

    def _create_section_box(self, parent: tk.Widget, title: str) -> tk.Frame:
        """企业摘要卡片内的分组，共用外层边框。"""
        inner = tk.Frame(parent, bg=ui.CARD)
        inner.pack(fill=tk.X, pady=(0, 12))
        tk.Label(inner, text=title, bg=ui.CARD, fg=ui.BRAND,
                 font=(ui.FONT, 10, "bold")).pack(anchor="w", pady=(0, 8))
        content = tk.Frame(inner, bg=ui.CARD)
        content.pack(fill=tk.X)
        return content

    def _make_bordered_card(self, parent: tk.Widget, padding: tuple[int, int] = (14, 12)):
        """统一的扁平卡片工厂：白底 + 灰线细边框。

        用 tk.Frame + highlightthickness 而非 ttk relief=solid，
        原因：ttk relief 在 ttkbootstrap 等第三方主题下经常被元素布局覆盖，边框实际渲染不出来。
        返回 (outer, inner)：outer 定位用（grid/pack 到父容器），inner 白底 ttk.Frame 放内容。
        """
        outer = tk.Frame(
            parent, bg=ui.CARD,
            highlightthickness=1, highlightbackground=ui.BORDER,
            highlightcolor=ui.BORDER, bd=0,
        )
        inner = ttk.Frame(outer, style="Panel.TFrame", padding=padding)
        inner.pack(fill=tk.BOTH, expand=True)
        return outer, inner

    def _make_section_card(self, parent: tk.Widget, title: str,
                            *, padding: tuple[int, int] = (14, 12)):
        """设置页专用的分组卡片：灰线边框 + 顶部粗体标题 + 1px 分隔线 + 白底内容区。

        替代原 `ttk.LabelFrame(style="Card.TLabelframe")`：
          · LabelFrame 的 title 风格在 ttkbootstrap 主题下位置/颜色不可控
          · relief=solid 边框在非 clam 主题经常渲染不出来
        改为 tk.Frame 堆叠，外观稳定且更扁平化。
        返回 (outer, content)：outer 用于 pack/grid，content 用于放 Entry/Label 等。
        """
        outer = tk.Frame(
            parent, bg=ui.CARD,
            highlightthickness=1, highlightbackground=ui.BORDER,
            highlightcolor=ui.BORDER, bd=0,
        )
        # 标题条
        header = tk.Frame(outer, bg=ui.CARD)
        header.pack(fill=tk.X, padx=padding[0], pady=(8, 6))
        tk.Label(
            header, text=title, bg=ui.CARD, fg=ui.BRAND,
            font=("Microsoft YaHei UI", 10, "bold"),
        ).pack(anchor="w")
        # 1px 分隔线
        tk.Frame(outer, bg=ui.BORDER, height=1).pack(fill=tk.X)
        # 内容区（白底 ttk.Frame 以便放置 ttk widgets）
        content = ttk.Frame(outer, style="Panel.TFrame", padding=padding)
        content.pack(fill=tk.BOTH, expand=True)
        return outer, content

    def _toggle_auto_scroll(self):
        self.auto_scroll_var.set(not self.auto_scroll_var.get())
        self._render_auto_scroll_toggle()

    def _render_auto_scroll_toggle(self):
        if not hasattr(self, "auto_scroll_toggle"):
            return
        checked = bool(self.auto_scroll_var.get())
        symbol = "✓" if checked else "◻"
        fg = ui.BRAND if checked else ui.MUTED
        self.auto_scroll_toggle.config(text=f"{symbol}  自动滚动", fg=fg)

    def _create_header_metric(self, parent: ttk.Widget, column: int, title: str, value_var: tk.StringVar, total: int = 1):
        """状态面板上的小卡片：等宽、等间距、统一高度；返回 value 的 Label 便于动态改色。"""
        parent.columnconfigure(column, weight=1, uniform="status_tile")
        padx = (0, 8) if column < total - 1 else (0, 0)
        # tk.Frame + highlightthickness 保证灰线边框在任何 ttk 主题下都稳定可见
        outer = tk.Frame(
            parent, bg=ui.CARD,
            highlightthickness=1, highlightbackground=ui.BORDER,
            highlightcolor=ui.BORDER, bd=0,
        )
        outer.grid(row=0, column=column, sticky="nsew", padx=padx)
        card = ttk.Frame(outer, style="StatusTile.TFrame", padding=(12, 9))
        card.pack(fill=tk.BOTH, expand=True)
        ttk.Label(card, text=title, style="StatusTileTitle.TLabel").pack(anchor="w")
        value_label = ttk.Label(card, textvariable=value_var, style="StatusTileValue.TLabel", anchor="w", width=1)
        if title == "登录用户":
            self._add_tooltip(value_label, value_var)
        value_label.pack(anchor="w", pady=(2, 0), fill=tk.X)
        return value_label

    def _add_tooltip(self, widget: tk.Widget, text: str | tk.StringVar):
        tip = {"win": None}

        def show(_event=None):
            if tip["win"] is not None:
                return
            x = widget.winfo_rootx() + widget.winfo_width() // 2
            y = widget.winfo_rooty() + widget.winfo_height() + 4
            win = tk.Toplevel(widget)
            ui.apply_window_icon(win)
            win.wm_overrideredirect(True)
            win.wm_geometry(f"+{x}+{y}")
            try:
                win.attributes("-topmost", True)
            except tk.TclError:
                pass
            tk.Label(
                win,
                text=text.get() if isinstance(text, tk.StringVar) else text,
                bg=ui.TEXT,
                fg=ui.BG,
                font=("Microsoft YaHei UI", 8),
                padx=8,
                pady=4,
                bd=0,
            ).pack()
            tip["win"] = win

        def hide(_event=None):
            if tip["win"] is not None:
                try:
                    tip["win"].destroy()
                except Exception:
                    pass
                tip["win"] = None

        widget.bind("<Enter>", show, add="+")
        widget.bind("<Leave>", hide, add="+")
        widget.bind("<ButtonPress>", hide, add="+")

    def _on_login_toggle(self):
        status = self.login_status_var.get().strip()
        if "已登录" in status:
            self.do_logout()
        else:
            self.do_login()

    def _bind_status_var_traces(self):
        if getattr(self, "_status_traces_bound", False):
            return

        self.login_status_var.trace_add(
            "write",
            lambda *_args: (self._refresh_login_toggle(), self._apply_login_color()),
        )
        self.ukey_status_var.trace_add("write", lambda *_args: self._apply_ukey_color())
        self.polling_mode_var.trace_add("write", lambda *_args: self._apply_polling_color())
        self.monitor_failure_count_var.trace_add("write", lambda *_args: self._apply_failure_color())
        self.monitor_success_count_var.trace_add("write", lambda *_args: self._apply_success_color())

        # 初始化一次
        self._refresh_login_toggle()
        self._apply_login_color()
        self._apply_ukey_color()
        self._apply_polling_color()
        self._apply_failure_color()
        self._apply_success_color()

        self._status_traces_bound = True

    def _apply_tile_style(self, key: str, style_name: str):
        label = getattr(self, "_status_tile_labels", {}).get(key)
        if label is not None:
            label.configure(style=style_name)

    def _apply_login_color(self):
        value = self.login_status_var.get().strip()
        if "已登录" in value or "本机直连" in value:
            style_name = "StatusTileValueGood.TLabel"
        elif "待配置" in value:
            style_name = "StatusTileValueWarn.TLabel"
        elif value == "未登录":
            style_name = "StatusTileValueBad.TLabel"
        elif value in {""} or "登录中" in value:
            style_name = "StatusTileValue.TLabel"
        else:
            style_name = "StatusTileValueBad.TLabel"
        self._apply_tile_style("登录状态", style_name)

    def _apply_ukey_color(self):
        value = self.ukey_status_var.get().strip()
        if value == "可用":
            style_name = "StatusTileValueGood.TLabel"
        elif value == "不可用":
            style_name = "StatusTileValueBad.TLabel"
        else:  # 未检测 / 其他兜底：中性
            style_name = "StatusTileValue.TLabel"
        self._apply_tile_style("电子钥匙", style_name)

    def _apply_polling_color(self):
        value = self.polling_mode_var.get().strip()
        if "自动" in value or "轮询中" in value or "就绪" in value or "直推" in value:
            style_name = "StatusTileValueGood.TLabel"
        elif "暂停" in value or "等待" in value:
            style_name = "StatusTileValueWarn.TLabel"
        elif "未就绪" in value or "异常" in value:
            style_name = "StatusTileValueBad.TLabel"
        else:
            style_name = "StatusTileValue.TLabel"
        self._apply_tile_style("轮询状态", style_name)

    def _apply_failure_color(self):
        try:
            n = int(self.monitor_failure_count_var.get().strip() or "0")
        except ValueError:
            n = 0
        style_name = "StatusTileValueBad.TLabel" if n > 0 else "StatusTileValue.TLabel"
        self._apply_tile_style("失败任务", style_name)

    def _apply_success_color(self):
        try:
            n = int(self.monitor_success_count_var.get().strip() or "0")
        except ValueError:
            n = 0
        style_name = "StatusTileValueGood.TLabel" if n > 0 else "StatusTileValue.TLabel"
        self._apply_tile_style("成功任务", style_name)

    def _refresh_status_badges(self):
        """占位：旧版页脚徽章已下线，保留空实现以兼容 _bind_status_var_traces 可能的未来扩展。"""
        return

    def _open_config_file(self):
        """用系统默认编辑器打开 config.toml。"""
        if not CONFIG_FILE.exists():
            # 配置文件不存在时先保存一份默认的
            self._save_config_to_disk(show_message=False)
        try:
            os.startfile(str(CONFIG_FILE))
        except Exception as e:
            logger.warning("打开配置文件失败: %s", e)
            messagebox.showerror("打开失败", f"无法打开配置文件:\n{CONFIG_FILE}\n\n{e}")


    def _reload_config_from_disk(self):
        """从磁盘重载配置并刷新 UI 变量（手动触发）。"""
        try:
            new_cfg = _load_config()
            self.config = new_cfg
            self.server_base_var.set(new_cfg.get("server_base_url", ""))
            self.web_username_var.set(new_cfg.get("web_username", ""))
            self.web_password_var.set(new_cfg.get("web_password", ""))
            self.ecp_username_var.set(new_cfg.get("ecp_username", ""))
            self.ecp_password_var.set(new_cfg.get("ecp_password", ""))
            self.ukey_pin_var.set(new_cfg.get("ukey_pin", ""))
            self.page_click_delay_var.set(str(new_cfg.get("page_click_delay_sec", 1)))
            self.poll_interval_var.set(str(new_cfg.get("poll_interval_sec", POLL_INTERVAL_SECONDS)))
            self.poll_batch_limit_var.set(str(new_cfg.get("poll_batch_limit", 20)))
            self.download_dir_var.set(resolve_effective_download_dir(new_cfg.get("download_dir", "")))
            self.ecp_headless_var.set(self._headless_display_value(new_cfg.get("ecp_headless", "true")))
            self.show_tray_icon_var.set(self._tray_display_value(new_cfg.get("show_tray_icon", "false")))
            self.enterprise_credit_code_var.set(new_cfg.get("enterprise_credit_code", ""))
            self.enterprise_name_var.set(new_cfg.get("enterprise_name", ""))
            self.settlement_user_name_var.set(new_cfg.get("settlement_user_name", ""))
            self.settlement_mobile_var.set(new_cfg.get("settlement_mobile", ""))
            self.settlement_org_addr_var.set(new_cfg.get("settlement_org_addr", ""))
            self.settlement_zip_var.set(new_cfg.get("settlement_zip", ""))
            self.settlement_tel_var.set(new_cfg.get("settlement_tel", ""))
            self.settlement_email_var.set(new_cfg.get("settlement_email", ""))
            self.last_saved_var.set(self._get_last_saved_text())
            self._refresh_ui_summary()
            logger.info("配置已重新加载")
        except Exception as e:
            logger.warning("重新加载配置失败: %s", e)

    # ─── 版本更新 ───

    def _check_update_from_about(self):
        """从设置-关于页或托盘菜单触发检查更新。"""
        self.log("正在检查更新...")
        threading.Thread(target=self._do_check_update, daemon=True).start()

    def _do_check_update(self):
        """后台线程：检查更新并弹窗提示。"""
        try:
            info = self.task_service.check_update(self.config)
        except Exception as e:
            self.root.after(0, lambda: messagebox.showerror("检查更新", f"检查更新失败：\n{e}"))
            return

        if not info:
            self.root.after(0, lambda: messagebox.showinfo("检查更新", f"当前已是最新版本 (v{APP_VERSION})"))
            return

        new_ver = info.get("version", "?")
        mandatory = info.get("mandatory", False)
        file_size = info.get("file_size", 0)
        size_mb = f"{file_size / 1048576:.1f}" if file_size else "未知"

        if mandatory:
            msg = (
                f"发现新版本 v{new_ver}（强制更新）\n\n"
                f"当前版本：v{APP_VERSION}\n"
                f"安装包大小：{size_mb} MB\n\n"
                f"必须更新后才能继续使用，是否立即下载并安装？"
            )
            self.root.after(0, lambda: self._prompt_download(info, msg, force=True))
        else:
            msg = (
                f"发现新版本 v{new_ver}\n\n"
                f"当前版本：v{APP_VERSION}\n"
                f"安装包大小：{size_mb} MB\n\n"
                f"是否立即下载并安装？"
            )
            self.root.after(0, lambda: self._prompt_download(info, msg, force=False))

    def _prompt_download(self, info: dict, msg: str, force: bool = False):
        """弹窗询问是否下载更新。"""
        if force:
            # 强制更新不允许关闭主窗口来跳过
            result = messagebox.askyesno("版本更新", msg, default=messagebox.YES)
            if not result:
                # 强制更新拒绝后再次提示
                messagebox.showwarning("版本更新", "当前版本已过时，需要更新后才能继续使用。")
                self.root.after(100, lambda: self._prompt_download(info, msg, force=True))
                return
        else:
            result = messagebox.askyesno("版本更新", msg, default=messagebox.YES)
            if not result:
                return

        self.log(f"正在下载更新 v{info.get('version', '?')}...")
        threading.Thread(target=lambda: self._do_download_update(info), daemon=True).start()

    def _do_download_update(self, info: dict):
        """后台线程：下载更新安装包。"""
        download_url = info.get("download_url", "")
        file_hash = info.get("file_hash", "")
        if not download_url:
            self.root.after(0, lambda: messagebox.showerror("更新失败", "未获取到下载地址"))
            return

        # 下载到临时目录
        tmp_dir = Path(tempfile.mkdtemp(prefix="bidbot_update_"))
        ext = ".exe"  # 默认 exe
        save_path = tmp_dir / f"bidbot_update_{info.get('version', 'new')}{ext}"

        try:
            ok = self.task_service.download_update(self.config, download_url, save_path)
        except Exception as e:
            self.root.after(0, lambda: messagebox.showerror("更新失败", f"下载更新失败：\n{e}"))
            return

        if not ok or not save_path.exists():
            self.root.after(0, lambda: messagebox.showerror("更新失败", "下载更新失败，请稍后重试"))
            return

        # SHA-256 校验
        if file_hash:
            self.log("正在校验安装包完整性...")
            import hashlib
            sha256 = hashlib.sha256()
            with open(save_path, "rb") as f:
                while True:
                    chunk = f.read(8192)
                    if not chunk:
                        break
                    sha256.update(chunk)
            actual_hash = sha256.hexdigest()
            if actual_hash.lower() != file_hash.lower():
                self.root.after(0, lambda: messagebox.showerror(
                    "更新失败",
                    f"安装包校验失败！\n\n期望哈希：{file_hash[:16]}...\n实际哈希：{actual_hash[:16]}...\n\n文件可能已损坏，请重试。",
                ))
                try:
                    save_path.unlink(missing_ok=True)
                except Exception:
                    pass
                return
            self.log("安装包校验通过")

        self.log(f"更新已下载: {save_path}")
        self.root.after(0, lambda: self._install_update(save_path))

    def _install_update(self, installer_path: Path):
        """启动安装包并退出当前程序。"""
        msg = (
            "更新安装包已下载完成并通过校验。\n\n"
            "点击「是」将启动安装程序并关闭当前客户端。\n"
            "请等待安装完成后重新启动程序。"
        )
        if not messagebox.askyesno("安装更新", msg, default=messagebox.YES):
            return

        try:
            subprocess.Popen(
                [str(installer_path), "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", "/NORESTART"],
                cwd=str(installer_path.parent),
            )
            self.log("安装程序已启动，即将退出...")
            # 短暂延迟后退出
            self.root.after(2000, self.on_close_request)
        except Exception as e:
            messagebox.showerror("安装失败", f"启动安装程序失败：\n{e}\n\n安装包路径：{installer_path}")

    def _schedule_periodic_update_check(self):
        """每4小时自动检查更新（首轮由登录前检测触发）。"""
        self.root.after(4 * 3600 * 1000, self._periodic_update_check)

    def _periodic_update_check(self):
        """定时检查更新（静默，仅在有更新且已配置 Web 服务时弹窗）。"""
        if not str(self.config.get("server_base_url", "")).strip():
            self.root.after(4 * 3600 * 1000, self._periodic_update_check)
            return

        def _check():
            try:
                info = self.task_service.check_update(self.config)
                if info:
                    new_ver = info.get("version", "?")
                    mandatory = info.get("mandatory", False)
                    self.root.after(0, lambda: self._on_silent_update_found(info, new_ver, mandatory))
            except Exception:
                pass
            # 每 4 小时检查一次
            self.root.after(4 * 3600 * 1000, self._periodic_update_check)

        threading.Thread(target=_check, daemon=True).start()

    def _on_silent_update_found(self, info: dict, new_ver: str, mandatory: bool):
        """定时检查发现更新时的提示。"""
        if mandatory:
            self._prompt_download(info, f"发现强制更新版本 v{new_ver}，必须更新后才能继续使用。\n\n是否立即下载并安装？", force=True)
        else:
            self.log(f"发现新版本 v{new_ver}，可在设置-关于中检查更新")

    def _check_update_before_login(self, cfg: dict[str, Any]) -> bool:
        """登录前检查更新；若命中强制更新则阻断登录。"""
        try:
            info = self.task_service.check_update(cfg)
        except Exception as e:
            logger.warning("登录前检查更新失败: %s", e)
            return True

        if not info:
            return True

        new_ver = info.get("version", "?")
        mandatory = bool(info.get("mandatory", False))

        file_size = info.get("file_size", 0)
        size_mb = f"{file_size / 1048576:.1f}" if file_size else "未知"
        if mandatory:
            msg = (
                f"发现强制更新版本 v{new_ver}\n\n"
                f"当前版本：v{APP_VERSION}\n"
                f"安装包大小：{size_mb} MB\n\n"
                "必须先更新后才能继续登录，是否立即下载并安装？"
            )
            self.root.after(0, lambda: self._prompt_download(info, msg, force=True))
            logger.warning("检测到强制更新 v%s，已阻止登录流程", new_ver)
            return False
        else:
            msg = (
                f"发现新版本 v{new_ver}\n\n"
                f"当前版本：v{APP_VERSION}\n"
                f"安装包大小：{size_mb} MB\n\n"
                "是否立即下载并安装？"
            )
            self.root.after(0, lambda: self._prompt_download(info, msg, force=False))
            logger.info("检测到非强制更新 v%s，已弹窗提示", new_ver)
            return True

    def _get_last_saved_text(self) -> str:
        if CONFIG_FILE.exists():
            ts = datetime.fromtimestamp(CONFIG_FILE.stat().st_mtime).strftime("%Y-%m-%d %H:%M")
            return f"最近保存:{ts}"
        return "最近保存:未创建配置文件"

    def _refresh_monitoring_ui(self):
        """刷新合并在顶部状态带的三项监控计数。"""
        self._set_var_threadsafe(self.monitor_poll_count_var, str(self.monitor_poll_count))
        self._set_var_threadsafe(self.monitor_success_count_var, str(self.monitor_success_count))
        self._set_var_threadsafe(self.monitor_failure_count_var, str(self.monitor_failure_count))

    def _track_poll_cycle(self):
        self.monitor_poll_count += 1
        self._refresh_monitoring_ui()

    def _track_batch_start(self, total: int):
        self._batch_total = total
        self._batch_index = 0

    def _track_task_started(self, task_id: str, project_code: str, subbid_name: str):
        logger.info("接收任务 %s · %s/%s", task_id, project_code, subbid_name)
        self._batch_index += 1
        self._current_lot_code = subbid_name
        # 更新状态显示批量进度
        if self._batch_total > 1:
            self.set_status(f"下载中({self._batch_index}/{self._batch_total})")
        else:
            self.set_status("执行下载中")
        # 更新当前任务显示
        self._set_var_threadsafe(self.last_task_var, subbid_name)

    def _track_task_success(self, task_id: str, zip_name: str):
        self.monitor_success_count += 1
        self._refresh_monitoring_ui()
        logger.info("任务 %s 回传成功 · %s", task_id, zip_name)

    def _track_runtime_failure(self, message: str, task_id: str = ""):
        self.monitor_failure_count += 1
        self._refresh_monitoring_ui()
        if task_id:
            logger.warning("任务 %s 异常:%s", task_id, message)
        else:
            logger.warning("运行异常:%s", message)

    def _track_not_downloadable(self, task_id: str, reason: str):
        """不可下载（如BOSP标书），不计入失败，日志显示"不可下载"。"""
        logger.info("任务 %s 不可下载: %s", task_id, reason)

    # ── 下载目录清理 ────────────────────────────────────────────────
    # 安全原则：只删本应用 _build_task_download_dir() 产生的子目录，
    # 签名为 task_{id}_{YYYYMMDD}_{HHMMSS}，多重校验后才触发 rmtree。
    # 不删下载根目录本身；不删未被签名命中的任何文件或目录；不越界父目录。

    _CLEANUP_MAX_AGE_DAYS = 7
    # 严格签名：task_ 开头 + 任意 id（不含换行）+ 8 位日期 + 6 位时间
    _MANAGED_DIR_RE = re.compile(r"^task_.+_\d{8}_\d{6}$")

    def _periodic_cleanup(self):
        """每小时触发一次过期清理（含原包归档 30 天到期清理）。"""
        self._cleanup_old_downloads()
        if hasattr(self, "_local_tasks") and self._local_tasks is not None:
            try:
                self._local_tasks.cleanup_expired_archives()
            except Exception:
                pass
        self._cleanup_after_id = self.root.after(3600_000, self._periodic_cleanup)

    def _resolve_download_base(self) -> Path | None:
        """解析当前下载根目录（取自配置输入框），不存在返回 None。

        仅做只读解析，不创建目录，不修改状态。
        """
        raw = ""
        if hasattr(self, "download_dir_var"):
            raw = (self.download_dir_var.get() or "").strip()
        if not raw:
            raw = str(default_download_dir())
        base = Path(raw).expanduser()
        if not base.is_absolute():
            base = (Path.cwd() / base).resolve()
        try:
            if not base.is_dir():
                return None
            # 解析后的绝对形式
            return base.resolve()
        except OSError:
            return None

    def _is_managed_download_dir(
        self, entry: Path, base: Path,
    ) -> tuple[bool, datetime | None]:
        """判定 entry 是否为"本应用产生"的下载子目录（可安全删除）。

        全部条件必须满足：
          1. 是目录，且不是符号链接（避免通过 symlink 删到外部）
          2. 是 base 的直接一级子目录（resolve 后 parent 完全等于 base）
          3. 文件名匹配 `task_{id}_{YYYYMMDD}_{HHMMSS}`
          4. 日期 + 时间部分可被 strptime 解析

        Returns:
            (是否可删, 目录内嵌的时间戳)；不满足任一条件时返回 (False, None)。
        """
        try:
            # 绝对禁止删除符号链接（它可能指向任意位置）
            if entry.is_symlink():
                return False, None
            if not entry.is_dir():
                return False, None
            # resolve 后父目录必须等于 base；防止 entry 经符号链接或 `..` 越界
            resolved = entry.resolve()
            if resolved.parent != base:
                return False, None
        except OSError:
            return False, None

        name = entry.name
        if not self._MANAGED_DIR_RE.match(name):
            return False, None

        # 严格解析日期 + 时间（两段都必须合法，非仅日期）
        try:
            parts = name.rsplit("_", 2)  # [task_<id>, YYYYMMDD, HHMMSS]
            if len(parts) != 3:
                return False, None
            dir_time = datetime.strptime(f"{parts[1]}_{parts[2]}", "%Y%m%d_%H%M%S")
        except ValueError:
            return False, None

        return True, dir_time

    def _safe_rmtree_managed(self, entry: Path, base: Path) -> bool:
        """安全删除目录：调用前再校验一次签名（防 TOCTOU），失败不抛。

        Returns: True = 成功删除；False = 拒绝/失败（已记日志）。
        """
        ok, _ = self._is_managed_download_dir(entry, base)
        if not ok:
            logger.warning("拒绝删除非托管路径: %s", entry)
            return False
        try:
            # ignore_errors=False 让占用 / 权限问题显式报出
            shutil.rmtree(entry, ignore_errors=False)
            return True
        except OSError as e:
            logger.warning("删除目录失败 %s: %s", entry.name, e)
            return False

    def _cleanup_old_downloads(self):
        """删除超过 7 天的、本应用产生的下载子目录。"""
        base = self._resolve_download_base()
        if base is None:
            return

        cutoff = datetime.now() - timedelta(days=self._CLEANUP_MAX_AGE_DAYS)
        removed = 0
        try:
            entries = list(base.iterdir())
        except OSError as e:
            logger.warning("列出下载目录失败 %s: %s", base, e)
            return

        for entry in entries:
            ok, dir_time = self._is_managed_download_dir(entry, base)
            if not ok or dir_time is None:
                continue
            if dir_time >= cutoff:
                continue
            if self._safe_rmtree_managed(entry, base):
                removed += 1
                logger.info("已删除过期下载目录: %s", entry.name)
        if removed:
            logger.info("已清理 %d 个超过 %d 天的下载目录", removed, self._CLEANUP_MAX_AGE_DAYS)

    def _clear_all_downloads(self):
        """清空数据（运行选项 → 下载目录 → 清空数据）。

        仅删除本应用产生的下载子目录（严格签名命中）；
        不删除根目录本身、不删任何非签名文件/目录、不删符号链接。
        """
        # 保护 1: 正在跑任务时禁止清空，避免与 Chrome 占用/上传冲突
        if getattr(self, "processing_task", False):
            messagebox.showwarning(
                "清空数据",
                "当前有任务正在执行，清空可能破坏下载中的文件。\n请等待任务完成或停止轮询后再试。",
            )
            return

        base = self._resolve_download_base()
        if base is None:
            messagebox.showinfo(
                "清空数据",
                "当前下载目录不存在（可能尚未创建），无需清空。",
            )
            return

        # 预扫：统计将被删除的子目录，供用户二次确认
        try:
            entries = list(base.iterdir())
        except OSError as e:
            messagebox.showerror("清空数据", f"无法读取目录：{base}\n\n{e}")
            return

        candidates: list[Path] = []
        for entry in entries:
            ok, _ = self._is_managed_download_dir(entry, base)
            if ok:
                candidates.append(entry)

        if not candidates:
            messagebox.showinfo(
                "清空数据",
                f"目录 {base} 下未发现本应用产生的下载子目录\n（签名：task_<id>_yyyymmdd_HHMMSS）。",
            )
            return

        # 保护 2: 二次确认弹窗，附目录信息与数量
        sample = "\n".join(f"  · {p.name}" for p in candidates[:5])
        if len(candidates) > 5:
            sample += f"\n  · ...（共 {len(candidates)} 个）"
        if not messagebox.askyesno(
            "清空数据 - 确认",
            (
                f"即将在以下目录中删除本应用产生的下载子目录：\n\n"
                f"{base}\n\n"
                f"匹配数量：{len(candidates)} 个（签名 task_<id>_yyyymmdd_HHMMSS）\n"
                f"{sample}\n\n"
                f"该操作不可恢复。其它文件和子目录不会被触碰。\n"
                f"是否继续？"
            ),
            default=messagebox.NO,
        ):
            return

        removed = 0
        failures: list[str] = []
        for entry in candidates:
            if self._safe_rmtree_managed(entry, base):
                removed += 1
                logger.info("清空数据: 已删除 %s", entry.name)
            else:
                failures.append(entry.name)

        # 结果反馈
        if failures:
            messagebox.showwarning(
                "清空数据 - 部分失败",
                (
                    f"成功删除 {removed} 个；失败 {len(failures)} 个。\n\n"
                    f"失败的目录（常见原因：文件被占用 / 权限不足）：\n"
                    + "\n".join(f"  · {n}" for n in failures[:10])
                    + ("\n  · ..." if len(failures) > 10 else "")
                ),
            )
        else:
            messagebox.showinfo("清空数据", f"已删除 {removed} 个下载子目录。")

    def _refresh_ui_summary(self):
        """刷新与状态条/企业信息卡相关的显示变量。"""
        if hasattr(self, "ukey_detail_var"):
            self.ukey_detail_var.set(self.ukey_detail or self.ukey_status)
        if hasattr(self, "logged_in_user_var"):
            web_user = self.web_username_var.get().strip()
            local_name = self.enterprise_name_var.get().strip() or self.settlement_user_name_var.get().strip()
            self.logged_in_user_var.set(web_user or local_name or "未配置")
        self._refresh_enterprise_summary()

    def _refresh_enterprise_summary(self):
        """刷新基本信息（登录回显兜底）与结算信息（配置）展示。"""
        if not hasattr(self, "logged_in_credit_code_var"):
            return

        credit_code = (
            self.enterprise_credit_code_var.get().strip()
            or self.ecp_username_var.get().strip()
            or "-"
        )
        name = self.enterprise_name_var.get().strip() or "-"

        # 基本信息：登录后理应由平台回传；目前用 config 值兜底
        self.logged_in_credit_code_var.set(credit_code)
        self.logged_in_enterprise_name_var.set(name)

        # 结算信息：来源于配置
        self.settlement_user_name_display_var.set(self.settlement_user_name_var.get().strip() or "-")
        self.settlement_mobile_display_var.set(self.settlement_mobile_var.get().strip() or "-")
        self.settlement_tel_display_var.set(self.settlement_tel_var.get().strip() or "-")
        self.settlement_email_display_var.set(self.settlement_email_var.get().strip() or "-")
        self.settlement_credit_code_display_var.set(credit_code)
        addr = self.settlement_org_addr_var.get().strip() or "-"
        zip_code = self.settlement_zip_var.get().strip()
        if zip_code:
            addr = f"{addr}（{zip_code}）"
        self.settlement_address_display_var.set(addr)
        self.settlement_zip_display_var.set(zip_code or "-")

    def _refresh_polling_controls(self):
        if not hasattr(self, "toggle_btn"):
            return

        if self.polling_enabled:
            self.polling_mode_var.set("自动轮询中")
            self.toggle_btn.configure(text="暂停轮询", style="TButton")
        else:
            self.polling_mode_var.set("已暂停")
            self.toggle_btn.configure(text="恢复轮询", style="Primary.TButton")

    def _refresh_login_toggle(self):
        if not hasattr(self, "login_toggle_btn"):
            return
        status = self.login_status_var.get().strip()
        if "已登录" in status:
            self.login_toggle_btn.configure(text="退出登录", style="Ghost.TButton")
        else:
            self.login_toggle_btn.configure(text="登录", style="Primary.TButton")

    def _reset_download_dir(self):
        """将下载目录重置为默认值（下载\\弈举招标文件）。"""
        self.download_dir_var.set(str(default_download_dir()))

    def _browse_download_dir(self):
        current_text = self.download_dir_var.get().strip() or str(default_download_dir())
        current_dir = Path(current_text).expanduser()
        if not current_dir.is_absolute():
            current_dir = (Path.cwd() / current_dir).resolve()

        initial_dir = current_dir if current_dir.exists() else current_dir.parent if current_dir.parent.exists() else Path.cwd()
        selected = filedialog.askdirectory(parent=self.root, title="选择下载目录", initialdir=str(initial_dir))
        if selected:
            self.download_dir_var.set(selected)

    def _open_download_dir(self):
        target = Path(self.download_dir_var.get().strip() or str(default_download_dir())).expanduser()
        if not target.is_absolute():
            target = (Path.cwd() / target).resolve()

        try:
            target.mkdir(parents=True, exist_ok=True)
            webbrowser.open(target.as_uri())
        except Exception as e:
            self.log(f"打开下载目录失败: {e}")
            messagebox.showerror("打开失败", str(e))

    def _setup_styles(self):
        # 独立使用 clam 的可着色元素，避免系统主题改写按钮颜色和输入框边线。
        style = ttk.Style(self.root)
        style.theme_use("clam")
        self.root.configure(bg=ui.BG)
        style.configure(".", font=(ui.FONT, 10), foreground=ui.TEXT, background=ui.BG)
        self.root.option_add("*TEntry*Font", (ui.FONT, 10))
        self.root.option_add("*TCombobox*Font", (ui.FONT, 10))
        for name in ("Topbar", "Panel", "StatusTile"):
            style.configure(f"{name}.TFrame", background=ui.CARD, borderwidth=0)
        for name in ("App", "DialogPage"):
            style.configure(f"{name}.TFrame", background=ui.BG)

        for name, size, color, weight in (
            ("AppTitle", 15, ui.TEXT, "bold"),
            ("AppSubtitle", 9, ui.SUB, "normal"),
            ("PanelTitle", 11, ui.TEXT, "bold"),
            ("PanelCaption", 9, ui.SUB, "normal"),
            ("InlineLabel", 9, ui.SUB, "normal"),
            ("InlineValue", 9, ui.TEXT, "bold"),
            ("DialogTitle", 13, ui.TEXT, "bold"),
            ("DialogHint", 9, ui.SUB, "normal"),
            ("Footnote", 9, ui.SUB, "normal"),
            ("StatusTileTitle", 9, ui.SUB, "normal"),
            ("StatusTileValue", 10, ui.TEXT, "bold"),
            ("StatusTileValueGood", 10, ui.BRAND, "bold"),
            ("StatusTileValueBad", 10, ui.ERROR, "bold"),
            ("StatusTileValueWarn", 10, "#A4550A", "bold"),
            ("InfoLabel", 9, ui.SUB, "normal"),
            ("InfoValue", 10, ui.TEXT, "bold"),
            ("Field", 10, ui.TEXT, "normal"),
        ):
            style.configure(f"{name}.TLabel", background=ui.BG if name == "Footnote" else ui.CARD,
                            foreground=color, font=(ui.FONT, size, weight))

        style.configure("App.TNotebook", background=ui.BG, borderwidth=0, tabmargins=0,
                        bordercolor=ui.BG, lightcolor=ui.BG, darkcolor=ui.BG)
        style.configure("App.TNotebook.Tab", background=ui.BG, foreground=ui.SUB,
                        padding=(14, 8), font=(ui.FONT, 10, "bold"),
                        bordercolor=ui.BG, lightcolor=ui.BG, darkcolor=ui.BG)
        style.map("App.TNotebook.Tab",
                  padding=[("selected", (14, 8))], lightcolor=[("selected", ui.CARD)],
                  background=[("selected", ui.CARD), ("active", ui.TINT)],
                  foreground=[("selected", ui.BRAND), ("active", ui.HOVER)],
                  bordercolor=[("selected", ui.TINT_BORDER)])
        for name in ("Form.TEntry", "Form.TCombobox"):
            style.configure(name, fieldbackground=ui.CARD, background=ui.TINT,
                            foreground=ui.TEXT, arrowcolor=ui.BRAND, padding=(8, 5),
                            bordercolor=ui.BORDER, lightcolor=ui.CARD, darkcolor=ui.CARD)
            style.map(name, fieldbackground=[("readonly", ui.CARD)],
                      bordercolor=[("focus", ui.BRAND)], lightcolor=[("focus", ui.TINT_BORDER)],
                      darkcolor=[("focus", ui.TINT_BORDER)])
        for name, bg, fg, line, hover in (
            ("TButton", ui.TINT, ui.BRAND, ui.TINT_BORDER, "#DBF1ED"),
            ("Primary.TButton", ui.BRAND, ui.CARD, ui.BRAND, ui.HOVER),
            ("Ghost.TButton", ui.CARD, ui.SUB, ui.BORDER, ui.TINT),
            ("GhostSmall.TButton", ui.TINT, ui.BRAND, ui.TINT_BORDER, "#DBF1ED"),
        ):
            primary = name == "Primary.TButton"
            small = name == "GhostSmall.TButton"
            style.configure(name, font=(ui.FONT, 9 if small else 10, "bold" if primary else "normal"),
                            padding=(9, 5) if small else (14, 7), width=0,
                            foreground=fg, background=bg, relief="flat", borderwidth=1,
                            bordercolor=line, lightcolor=bg, darkcolor=bg, focuscolor=fg)
            active = [("disabled", ui.BG), ("pressed", hover), ("active", hover)]
            style.map(name, background=active, lightcolor=active, darkcolor=active,
                      bordercolor=[("focus", ui.HOVER), ("active", ui.HOVER if primary else ui.TINT_BORDER)],
                      foreground=[("disabled", ui.MUTED), ("active", ui.CARD if primary else ui.HOVER)])
        style.configure("Vertical.TScrollbar", background=ui.BORDER, troughcolor=ui.BG,
                        bordercolor=ui.BG, arrowcolor=ui.SUB, arrowsize=12, relief="flat")
        style.map("Vertical.TScrollbar", background=[("active", ui.TINT_BORDER)])

        # 全局修复：Tk 在 Windows 上 ttk.Entry/Combobox 切焦点时 selection 不会自动清除，
        # 会出现"前一个输入框仍然高亮选中"的视觉残留。这里统一监听 FocusOut 清除。
        def _clear_entry_selection(event):
            try:
                event.widget.selection_clear()
            except tk.TclError:
                pass
        self.root.bind_class("TEntry", "<FocusOut>", _clear_entry_selection, add="+")
        self.root.bind_class("TCombobox", "<FocusOut>", _clear_entry_selection, add="+")

    def clear_log(self):
        self.log_text.delete("1.0", tk.END)
        self._log_line_count = 0
        self.log_line_count_var.set("0 条日志")

    def _probe_ukey_state(self, *, silent: bool = False) -> bool:
        """同步检测电子钥匙是否可用；状态变化时才输出日志，避免重复刷屏。"""
        try:
            available, message = self.ukey_client.check_ukey_available()
        except Exception as e:
            available = False
            message = f"检测异常: {e}"

        status = "可用" if available else "不可用"
        prev_status = self.ukey_status
        self.ukey_status = status
        self.ukey_detail = message
        self._set_var_threadsafe(self.ukey_status_var, status)
        self._set_var_threadsafe(self.ukey_detail_var, message)

        # 仅状态变化时打印日志
        if status != prev_status:
            if available:
                logger.info("插入 UKey: %s，可正常检测标书下载任务", message)
            else:
                logger.warning("拔出 UKey: %s，无法检测标书下载任务", message)
        elif not silent and available:
            logger.debug("电子钥匙检测通过: %s", message)

        return available

    def do_check_ukey(self):
        """异步触发一次 UKey 检测（保留以便外部入口/托盘菜单调用）。"""
        threading.Thread(target=self._probe_ukey_state, daemon=True).start()

    def do_login(self):
        cfg = self.get_runtime_config()
        if not self._has_remote_server_config(cfg):
            self._enter_local_direct_mode(cfg)
            return

        def _login():
            if not self._check_update_before_login(cfg):
                self.root.after(0, lambda: self.login_status_var.set("待更新"))
                return

            ok = self.task_service.login(cfg)

            def _post():
                self.login_status_var.set("已登录" if ok else "登录失败")
                if ok:
                    self._apply_logged_in_enterprise()
                    logger.info("登录成功，可正常检测标书下载任务")
                else:
                    logger.warning("登录失败，无法检测标书下载任务")

            self.root.after(0, _post)

        threading.Thread(target=_login, daemon=True).start()

    def _apply_logged_in_enterprise(self) -> None:
        """登录成功后，用服务端返回的企业信息覆盖基本信息区域。"""
        ent = (self.task_service.enterprise_info or {}) if hasattr(self.task_service, "enterprise_info") else {}
        credit_code = (ent.get("credit_code") or "").strip()
        name = (ent.get("name") or "").strip()
        if credit_code:
            self.logged_in_credit_code_var.set(credit_code)
        if name:
            self.logged_in_enterprise_name_var.set(name)
        if credit_code or name:
            logger.info("基本信息已从登录响应同步: name=%s credit=%s", name or "-", credit_code or "-")

    def do_logout(self):
        cfg = self.get_runtime_config()
        def _logout():
            self.task_service.logout(cfg)
            self.root.after(0, lambda: self.login_status_var.set("未登录"))
            logger.info("退出登录，无法检测标书下载任务")
        threading.Thread(target=_logout, daemon=True).start()

    def open_website(self):
        """在浏览器中打开智能投标网站，自动携带登录凭据免二次登录。"""
        cfg = self.get_runtime_config()
        base = cfg.get("server_base_url", "").strip().rstrip("/")
        username = cfg.get("web_username", "").strip()
        password = cfg.get("web_password", "").strip()

        if not base:
            messagebox.showwarning("提示", "请先配置服务器请求地址")
            return

        if not username or not password:
            self.log("未配置 Web 用户名/密码，直接打开网站（需手动登录）")
            webbrowser.open(base)
            return

        import html as html_mod
        safe_base = html_mod.escape(base, quote=True)
        safe_user = html_mod.escape(username, quote=True)
        safe_pass = html_mod.escape(password, quote=True)

        page = (
            '<!DOCTYPE html><html><head><meta charset="utf-8">'
            "<title>正在登录...</title></head><body>"
            '<p>正在登录，请稍候...</p>'
            f'<form id="f" method="POST" action="{safe_base}/login">'
            f'<input type="hidden" name="username" value="{safe_user}">'
            f'<input type="hidden" name="password" value="{safe_pass}">'
            '<input type="hidden" name="remember" value="on">'
            "</form>"
            '<script>document.getElementById("f").submit();</script>'
            "</body></html>"
        )

        tmp = tempfile.NamedTemporaryFile(
            mode="w", suffix=".html", delete=False, encoding="utf-8", prefix="bidbot_login_"
        )
        try:
            tmp.write(page)
            tmp.close()
            webbrowser.open(f"file:///{tmp.name}")
            self.log("已在浏览器中打开智能投标网站")
        except Exception as e:
            self.log(f"打开网站失败: {e}")

    def toggle_polling(self):
        self.polling_enabled = not self.polling_enabled
        self._refresh_polling_controls()
        if self.polling_enabled:
            logger.info("启动轮询，开始检测标书下载任务")
            self.trigger_poll()
        else:
            logger.info("停止轮询，暂停检测标书下载任务")

    def trigger_poll(self):
        if not self.polling_enabled or self.processing_task:
            return
        if not self._has_remote_server_config(self.get_runtime_config()):
            # 本机直连模式（无 Web 服务）下不启动远程轮询，直接由本机直推队列执行下载
            return
        self.processing_task = True
        threading.Thread(target=self.poll_once, daemon=True).start()

    def poll_once(self):
        """单次轮询：前置 UKey 预检（不可用则不拉取任务），然后委托给 TaskRunner。"""
        self._set_var_threadsafe(
            self.last_poll_var,
            datetime.now().strftime("%H:%M:%S"),
        )

        result = None
        try:
            cfg = self.get_runtime_config()

            # ── 前置检测：未登录或 UKey 不可用则跳过本轮 ──
            if not self.task_service.is_logged_in:
                self.set_status("未登录，暂停轮询")
                return

            prev_ukey = self.ukey_status
            if not self._probe_ukey_state(silent=True):
                if self.ukey_status != prev_ukey:
                    logger.info("本轮轮询跳过：UKey 未就绪 (%s)", self.ukey_detail or self.ukey_status)
                self.set_status("UKey 未就绪，暂停轮询")
                return

            # UKey 就绪后再执行完整轮询（登录 + 拉任务 + 下载 + 回传）
            result = self.task_runner.run_once(cfg)

            # 同步 Web 登录状态
            self._set_var_threadsafe(
                self.login_status_var,
                "已登录" if self.task_service.is_logged_in else "未登录",
            )

            if result.outcome == "success":
                self.last_task_id = result.task_id
            elif result.outcome == "idle":
                # idle 周期性发生，降为 DEBUG 避免刷屏（顶栏"轮询次数"仍会自增）
                logger.debug("轮询完成:当前无待下载任务")
            elif result.outcome == "skip":
                logger.info("轮询跳过:%s", result.message or "条件不足")
        except Exception as e:
            logger.exception("轮询调度层异常: %s", e)
            self._track_runtime_failure(f"轮询调度层异常: {e}")
        finally:
            self.processing_task = False
            if not self.polling_enabled:
                return
            try:
                if not self.root.winfo_exists():
                    return
            except Exception:
                return
            # 任务完成后延时1秒立即拉取；无任务时用配置的轮询间隔
            if result is not None and result.outcome in ("success", "failure", "not_downloadable"):
                next_ms = 1000
            else:
                interval_sec = max(1, int(self.config.get("poll_interval_sec", POLL_INTERVAL_SECONDS) or POLL_INTERVAL_SECONDS))
                next_ms = interval_sec * 1000
            self._poll_after_id = self.root.after(next_ms, self.trigger_poll)

    def save_config(self, show_message: bool = True) -> bool:
        try:
            cfg = self.get_runtime_config()
            if cfg["page_click_delay_sec"] <= 0:
                raise ValueError("page_click_delay_sec 必须大于 0")
            if cfg["poll_interval_sec"] < 1:
                raise ValueError("poll_interval_sec 必须 ≥ 1")

            _save_config(cfg)
            self.config = cfg
            self._refresh_ui_summary()
            self.last_saved_var.set(self._get_last_saved_text())
            logger.info("配置已保存: %s", CONFIG_FILE)
            if show_message:
                messagebox.showinfo("保存成功", "配置已保存")
            return True
        except Exception as e:
            logger.exception("配置保存失败: %s", e)
            messagebox.showerror("保存失败", str(e))
            return False

    def get_runtime_config(self) -> dict[str, Any]:
        return {
            "server_base_url": self.server_base_var.get().strip(),
            "web_username": self.web_username_var.get().strip(),
            "web_password": self.web_password_var.get().strip(),
            "ecp_username": self.ecp_username_var.get().strip(),
            "ecp_password": self.ecp_password_var.get().strip(),
            "ukey_pin": self.ukey_pin_var.get().strip(),
            "page_click_delay_sec": float(self.page_click_delay_var.get().strip() or "1"),
            "poll_interval_sec": int(float(self.poll_interval_var.get().strip() or "10")),
            "poll_batch_limit": self._parse_poll_batch_limit(self.poll_batch_limit_var.get()),
            "download_dir": resolve_effective_download_dir(self.download_dir_var.get().strip()),
            "enterprise_credit_code": self.enterprise_credit_code_var.get().strip(),
            "enterprise_name": self.enterprise_name_var.get().strip(),
            "settlement_user_name": self.settlement_user_name_var.get().strip(),
            "settlement_mobile": self.settlement_mobile_var.get().strip(),
            "settlement_org_addr": self.settlement_org_addr_var.get().strip(),
            "settlement_zip": self.settlement_zip_var.get().strip(),
            "settlement_tel": self.settlement_tel_var.get().strip(),
            "settlement_email": self.settlement_email_var.get().strip(),
            "ecp_headless": self._headless_runtime_value(self.ecp_headless_var.get()),
            "show_tray_icon": self._tray_runtime_value(self.show_tray_icon_var.get()),
        }

    @staticmethod
    def _parse_poll_batch_limit(raw_value: Any, *, default: int = 20) -> int:
        """解析"每次拉取任务数量"：非法/越界时回退默认值。

        允许范围 1..100；空字符串/非数字/<=0 一律回退到 default。
        """
        try:
            v = int(float(str(raw_value).strip()))
        except (TypeError, ValueError):
            return default
        if v <= 0:
            return default
        if v > 100:
            return 100
        return v

    def _headless_display_value(self, raw_value: Any) -> str:
        value = str(raw_value or "").strip().lower()
        if value in {"1", "true", "yes", "on", "开启", "是"}:
            return "开启"
        return "关闭"

    def _headless_runtime_value(self, display_value: str) -> str:
        return "true" if str(display_value).strip() == "开启" else "false"

    def _tray_display_value(self, raw_value: Any) -> str:
        value = str(raw_value or "").strip().lower()
        if value in {"1", "true", "yes", "on", "显示"}:
            return "显示"
        return "隐藏"

    def _tray_runtime_value(self, display_value: str) -> str:
        return "true" if str(display_value).strip() == "显示" else "false"

    def _is_tray_icon_enabled(self) -> bool:
        value = self._tray_runtime_value(self.show_tray_icon_var.get())
        return value == "true"

    def _apply_tray_icon_setting(self):
        """根据当前配置动态启停系统托盘图标；主窗隐藏时始终保留托盘入口。"""
        if self._is_tray_icon_enabled() or self.root.state() == "withdrawn":
            self._start_tray_icon()
        else:
            self._stop_tray_icon()

    def _on_window_unmap(self, event):
        if event.widget is not self.root:
            return
        self._is_minimized = True

    def _on_window_map(self, event):
        """主窗口从最小化恢复时，同步恢复所有 Toplevel 子窗口（如配置对话框）。"""
        if event.widget is not self.root:
            return
        if not self._is_minimized:
            return
        self._is_minimized = False
        # 这里不要再强制前置/恢复：任务栏点击恢复后再做一次激活会触发二次动画导致闪烁。
        # 仅在托盘“显示窗口”动作中调用 _force_window_to_front。
        for child in self.root.winfo_children():
            if isinstance(child, tk.Toplevel):
                try:
                    child.deiconify()
                    child.lift()
                except tk.TclError:
                    pass

    def _force_window_to_front(self):
        """强制将窗口提到最前并激活（修复 Windows "显示桌面"后无法恢复的问题）。

        ⚠ 闪烁修复：以前无条件 deiconify + state("normal") + ShowWindow(SW_RESTORE)，
        当窗口已是 normal 状态（例如任务栏点击自动恢复后触发 <Map>）再调 SW_RESTORE
        会重新 animate-in 产生闪烁。现在先探测状态，仅在真正最小化时才执行恢复动作。
        """
        try:
            # 判断是否真的处在最小化状态
            try:
                tk_state = self.root.state()
            except tk.TclError:
                tk_state = "normal"
            is_win = sys.platform == "win32"
            hwnd = int(self.root.winfo_id(), 0) if is_win else 0
            top_hwnd = (ctypes.windll.user32.GetParent(hwnd) or hwnd) if is_win and hwnd else 0
            is_iconic = (tk_state == "iconic") or (
                is_win and top_hwnd and bool(ctypes.windll.user32.IsIconic(top_hwnd))
            )

            if tk_state == "withdrawn" or is_iconic:
                # 隐藏或真最小化：完整恢复
                self.root.deiconify()
                self.root.state("normal")
                if is_win and top_hwnd:
                    SW_RESTORE = 9
                    ctypes.windll.user32.ShowWindow(top_hwnd, SW_RESTORE)

            # 已是 normal：仅做轻量级提前台，避免重绘闪烁
            self.root.lift()
            self.root.focus_force()
            if is_win and top_hwnd:
                ctypes.windll.user32.SetForegroundWindow(top_hwnd)
        except Exception:
            pass

    def _minimize_to_tray(self):
        # 已废弃：最小化始终在任务栏显示
        pass

    def _fix_window_bg_brush(self):
        """消除 Windows 最小化/恢复动画期间出现的黑→白闪烁。

        根因：Tk 注册的窗口类未指定 hbrBackground（类背景画笔），DWM 在执行
        最小化/恢复动画时会先用系统默认画笔（黑色）填充客户区，再触发 Tk 重绘，
        因此肉眼看到几个版块瞬间闪过黑底。把类背景画笔换成与主界面一致的浅灰
        (#F4F7F6) 后，擦底阶段就已经是目标颜色，不再有黑色过渡。
        """
        if sys.platform != "win32":
            return
        try:
            raw_hwnd = self.root.winfo_id()
            hwnd = int(raw_hwnd, 0) if isinstance(raw_hwnd, str) else int(raw_hwnd)
            # CreateSolidBrush 使用 BGR (0x00BBGGRR)，#F4F7F6
            brush = ctypes.windll.gdi32.CreateSolidBrush(0x00F6F7F4)
            if not brush:
                return
            # GCLP_HBRBACKGROUND = -10；64 位用 SetClassLongPtrW，32 位回退
            try:
                set_class = ctypes.windll.user32.SetClassLongPtrW
            except AttributeError:
                set_class = ctypes.windll.user32.SetClassLongW
            set_class.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
            set_class.restype = ctypes.c_void_p
            set_class(ctypes.c_void_p(hwnd), -10, ctypes.c_void_p(brush))
            # 强制重绘一次，把旧的黑底擦掉
            try:
                ctypes.windll.user32.InvalidateRect(ctypes.c_void_p(hwnd), None, True)
            except Exception:
                pass
        except Exception as e:
            logger.warning("设置窗口类背景画笔失败: %s", e)

    def _create_tray_image(self):
        return ui.logo(256)

    def _apply_window_icon(self):
        # Windows: 设置 AppUserModelID，使任务栏按应用而非 python.exe 显示图标
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("BidBot.BidCopilot")
        except Exception:
            pass

        ui.apply_window_icon(self.root)

    def _center_window(self):
        """把窗口居中到主显示器（略偏上）。"""
        left, top, right, bottom = ui.work_area(self.root)
        width = min(round(1120 * self.scale), right - left - 20)
        height = min(round(730 * self.scale), bottom - top - round(58 * self.scale))
        self.root.minsize(min(round(980 * self.scale), width), min(640, height))
        x = left + (right - left - width) // 2
        y = top + (bottom - top - height - round(32 * self.scale)) // 2
        self.root.geometry(f"{width}x{height}+{x}+{y}")

    @staticmethod
    def _is_app_installed(name_keywords: list[str]) -> bool:
        """通过注册表 Uninstall 键检测应用是否安装（与 Windows 设置→应用 列表一致）。"""
        if sys.platform != "win32":
            return True
        import winreg
        # 系统 + 用户级 Uninstall 注册表路径
        roots = [
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
            (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        ]
        for hive, subkey in roots:
            try:
                key = winreg.OpenKey(hive, subkey, 0, winreg.KEY_READ)
            except OSError:
                continue
            try:
                i = 0
                while True:
                    try:
                        app_key_name = winreg.EnumKey(key, i)
                        i += 1
                        try:
                            app_key = winreg.OpenKey(key, app_key_name, 0, winreg.KEY_READ)
                        except OSError:
                            continue
                        try:
                            display_name, _ = winreg.QueryValueEx(app_key, "DisplayName")
                        except OSError:
                            winreg.CloseKey(app_key)
                            continue
                        winreg.CloseKey(app_key)
                        dn = str(display_name).lower()
                        if any(kw.lower() in dn for kw in name_keywords):
                            winreg.CloseKey(key)
                            return True
                    except OSError:
                        break
            finally:
                winreg.CloseKey(key)
        return False

    @staticmethod
    def _check_chrome_installed() -> bool:
        """检测 Chrome 浏览器是否安装"""
        return DesktopClientApp._is_app_installed(["Google Chrome"])

    @staticmethod
    def _check_ukey_software_installed() -> bool:
        """检测 UKey 电子钥匙中间件是否安装"""
        return DesktopClientApp._is_app_installed(["UKEY ESeal", "优泰", "UTCDaemon"])

    def _check_runtime_prerequisites(self):
        """启动时检测 Chrome 和 UKey 是否安装，输出日志；后台静默启动不弹出阻塞式提示。"""
        missing = []

        chrome_ok = self._check_chrome_installed()
        if chrome_ok:
            logger.info("环境检测: Chrome 浏览器 已安装")
        else:
            self.log("Chrome 浏览器 未安装，下载地址: https://www.google.cn/chrome/")
            missing.append("Chrome 浏览器")

        ukey_ok = self._check_ukey_software_installed()
        if ukey_ok:
            logger.info("环境检测: 电子钥匙中间件 已安装")
        else:
            self.log("电子钥匙中间件 未安装，下载地址: https://bosp.sgm.sgcc.com.cn/static/pdf/gysutc.zip")
            missing.append("电子钥匙中间件（UKEY ESeal System）")

        if missing:
            marker = user_data_dir() / ".prerequisites_checked"
            try:
                marker.parent.mkdir(parents=True, exist_ok=True)
                marker.write_text("1", encoding="utf-8")
            except Exception:
                pass

    def _has_remote_server_config(self, cfg: dict[str, Any]) -> bool:
        """公网模式下强制隔离旧版 server.base_url 轮询与 ZIP 回传通道，严禁向公网回传压缩包。"""
        import app_config
        if not app_config.is_legacy_polling_allowed():
            return False
        server_url = str(cfg.get("server_base_url", "")).strip()
        web_user = str(cfg.get("web_username", "")).strip()
        web_pass = str(cfg.get("web_password", "")).strip()
        return bool(server_url and web_user and web_pass)

    def _is_config_ready(self, cfg: dict[str, Any]) -> bool:
        """判断是否已有必要的远程轮询运行时配置（服务器 + Web 账号 + ECP 账号）。"""
        ecp_user = str(cfg.get("ecp_username", "")).strip()
        ecp_pass = str(cfg.get("ecp_password", "")).strip()
        return bool(self._has_remote_server_config(cfg) and ecp_user and ecp_pass)

    def _enter_local_direct_mode(self, cfg: dict[str, Any]) -> None:
        """无 Web 服务配置时进入「本机直连就绪」状态，绝不报错或弹窗阻断。"""
        if is_portal_configured(cfg):
            self.login_status_var.set("本机直连")
            self.polling_mode_var.set("本机直推就绪")
            self.set_status("本机直连就绪（等待官网发起下载）")
            logger.info(
                "本机直连模式已就绪（无需 Web 服务），标书默认自动解压至: %s",
                resolve_effective_download_dir(cfg.get("download_dir", "")),
            )
            threading.Thread(target=lambda: self._probe_ukey_state(silent=False), daemon=True).start()
        else:
            self.login_status_var.set("待配置")
            self.polling_mode_var.set("等待配置")
            self.set_status("请完成 UKey 与企业结算配置")

    def _on_local_task_change(self, task: dict[str, Any]) -> None:
        """本机直推队列状态变化时同步刷新主窗任务摘要（线程安全）。"""
        status = str(task.get("status") or "")
        stage = str(task.get("stage") or "")
        title = str(task.get("project_code") or "") or str(task.get("notice_title") or "")
        if status == "running":
            self.set_status(stage or "正在执行本机下载")
            self._set_var_threadsafe(self.last_task_var, title)
        elif status == "completed":
            self.monitor_success_count += 1
            self._refresh_monitoring_ui()
            self.set_status("本机下载并解压完成")
            self._set_var_threadsafe(self.last_task_var, f"{title}（已解压）")
        elif status == "failed":
            self.monitor_failure_count += 1
            self._refresh_monitoring_ui()
            self.set_status("本机下载失败")
            self._set_var_threadsafe(self.last_task_var, f"{title}（失败）")

    def _run_startup_flow(self):
        """启动流程：检测依赖 → 未完成核心配置则弹精简合一配置窗 → 无 Web 服务直接进入本机直连就绪。"""
        # 启动环境检测
        self._check_runtime_prerequisites()

        cfg = self.get_runtime_config()
        configured = is_portal_configured(cfg)

        if self._auto_open_portal_settings or not configured:
            if configured:
                logger.info("收到设置唤起请求，打开精简合一配置窗")
            else:
                logger.info("首次运行或未完成 UKey/结算配置，自动弹出精简合一配置窗")
            self.open_portal_settings_dialog()
            if not self._has_remote_server_config(cfg):
                self._enter_local_direct_mode(cfg)
                return

        # 彻底去掉对 Web 服务的强依赖：未配置 [server] 时直接本机直连就绪，静默跳过远程轮询
        if not self._has_remote_server_config(cfg):
            self._enter_local_direct_mode(cfg)
            return

        if not self._is_config_ready(cfg):
            logger.info("远程轮询配置不完整，已切换本机直连模式")
            self._enter_local_direct_mode(cfg)
            return

        logger.info("检测到配置，开始首次 UKey 检测 + 自动登录")

        def _startup():
            if not self._check_update_before_login(cfg):
                self.root.after(0, lambda: self.login_status_var.set("待更新"))
                return

            # Step 1: UKey 首次检测（不阻塞登录流程，只更新状态）
            try:
                self._probe_ukey_state(silent=False)
            except Exception:
                logger.exception("首次 UKey 检测异常")

            # Step 2: 自动登录 Web 服务
            ok = False
            try:
                ok = self.task_service.login(cfg)
            except Exception:
                logger.exception("自动登录异常")

            def _post():
                self.login_status_var.set("已登录" if ok else "登录失败")
                if ok:
                    self._apply_logged_in_enterprise()
                    logger.info("自动登录成功，开始启动轮询")
                    self.trigger_poll()
                else:
                    logger.warning("自动登录失败，打开配置中心")
                    messagebox.showwarning("自动登录失败", "Web 平台登录失败，请检查服务器地址与账号信息。")
                    self.open_config_dialog()

            self.root.after(0, _post)

        threading.Thread(target=_startup, daemon=True).start()

    def _start_tray_icon(self):
        if self.tray_icon is not None or pystray is None:
            return
        menu = pystray.Menu(
            pystray.MenuItem("助手设置", self._open_settings_from_tray, default=True),
            pystray.MenuItem("查看日志/主界面", self._show_window_from_tray),
            pystray.MenuItem("打开网站", self._open_website_from_tray),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("检查更新", self._check_update_from_tray),
            pystray.MenuItem("退出程序", self._exit_from_tray),
        )
        self.tray_icon = pystray.Icon("ecp_desktop_client", self._create_tray_image(), APP_NAME_CN, menu)
        self.tray_icon.run_detached()

    def _stop_tray_icon(self):
        if self.tray_icon is None:
            return
        try:
            self.tray_icon.stop()
        except Exception:
            pass
        self.tray_icon = None
        self.tray_thread = None

    def _hide_diagnostics(self):
        self._start_tray_icon()
        if self.tray_icon is None:
            self.on_close_request()
            return
        self.root.withdraw()

    def _open_settings_from_tray(self, icon=None, item=None):
        self.root.after(0, self.open_portal_settings_dialog_from_wake)

    def _show_window_from_tray(self, icon=None, item=None):
        def _show():
            self._force_window_to_front()
            # 同时恢复所有 Toplevel 子窗口（如配置对话框）
            for child in self.root.winfo_children():
                if isinstance(child, tk.Toplevel):
                    try:
                        child.deiconify()
                        child.lift()
                        child.focus_force()
                    except tk.TclError:
                        pass
            self.log("已从系统托盘恢复窗口")

        self.root.after(0, _show)

    def _open_website_from_tray(self, icon=None, item=None):
        self.root.after(0, self.open_website)

    def _check_update_from_tray(self, icon=None, item=None):
        self.root.after(0, self._check_update_from_about)

    def _exit_from_tray(self, icon=None, item=None):
        self.root.after(0, self.on_close_request)

    def on_close_request(self):
        active_local = 0
        if hasattr(self, "_local_tasks") and self._local_tasks is not None:
            active_local, _ = self._local_tasks.get_counts()
        if self.processing_task or active_local > 0:
            msg = (
                "当前有任务正在执行，强制退出将导致相关任务异常。\n"
                "请确认是否强制退出？"
            )
            if not messagebox.askyesno("退出确认", msg, default=messagebox.NO):
                return
        else:
            if not messagebox.askyesno("退出确认", "确定要退出客户端吗？"):
                return
        self._shutdown_app()

    def open_portal_settings_dialog_from_wake(self):
        """响应本机唤起或托盘点击：按真实配置状态记录日志并仅打开精简合一配置窗。"""
        cfg = self.get_runtime_config()
        if is_portal_configured(cfg):
            logger.info("收到设置唤起请求，打开精简合一配置窗")
        else:
            logger.info("首次运行或未完成 UKey/结算配置，自动弹出精简合一配置窗")
        self.open_portal_settings_dialog()

    def open_portal_settings_dialog(self):
        """弹出精简合一配置窗（单例置顶复用，绝不连带显示大日志主窗）。"""
        if not getattr(self, "_show_main_window", False) and self.root.state() != "withdrawn":
            self._hide_diagnostics()
        if self._portal_settings_dlg is not None and self._portal_settings_dlg.is_alive():
            self._portal_settings_dlg.bring_to_front()
            return

        def _on_saved(_saved_cfg: dict[str, Any]):
            self._reload_config_from_disk()
            if not self._has_remote_server_config(self.config):
                self._enter_local_direct_mode(self.config)

        def _on_closed():
            self._portal_settings_dlg = None

        self._portal_settings_dlg = PortalSettingsDialog(
            self.root,
            on_saved=_on_saved,
            on_closed=_on_closed,
            task_manager=getattr(self, "_local_tasks", None),
        )

    def _shutdown_app(self):
        self.polling_enabled = False
        if hasattr(self, "_local_tasks") and self._local_tasks is not None:
            try:
                self._local_tasks.stop()
            except Exception:
                pass
        if self._portal_bridge is not None:
            try:
                self._portal_bridge.stop()
            except Exception:
                pass
            self._portal_bridge = None
        if self._poll_after_id is not None:
            try:
                self.root.after_cancel(self._poll_after_id)
            except Exception:
                pass
            self._poll_after_id = None
        self._stop_tray_icon()
        self.root.destroy()

    def load_config(self) -> dict[str, Any]:
        """从 config.toml 加载配置（委托 app_config）。"""
        return _load_config()

    def set_status(self, text: str):
        self._set_var_threadsafe(self.runtime_status_var, text)

    def _set_var_threadsafe(self, variable: tk.StringVar, value: str):
        if threading.current_thread() is threading.main_thread():
            variable.set(value)
            return
        self.root.after(0, lambda: variable.set(value))

    def log(self, message: str):
        """兼容旧调用：直接将文本推到 logger。"""
        logger.info(message)

    def _start_log_flush_loop(self):
        def flush():
            inserted = 0
            while not self.log_queue.empty():
                line = self.log_queue.get_nowait()
                self.log_text.insert(tk.END, line + "\n")
                inserted += 1

            if inserted:
                self._log_line_count += inserted
                self.log_line_count_var.set(f"{self._log_line_count} 条日志")
                if self.auto_scroll_var.get():
                    self.log_text.see(tk.END)
            self.root.after(200, flush)

        flush()


def main():
    args_lower = [str(a).strip().lower() for a in sys.argv[1:]]
    want_open_settings = any(
        a == "--open-settings" or a.startswith("bidbot://settings")
        for a in args_lower
    )
    want_show_main = any(a in ("--show-main", "--debug-ui") for a in args_lower)
    if want_open_settings:
        if try_wake_existing_instance():
            return
    elif not want_show_main:
        if is_bridge_alive():
            return

    # Windows DPI 感知：让 tkinter 在高 DPI 屏幕上渲染清晰图标和文字
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)  # PROCESS_PER_MONITOR_DPI_AWARE
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass

    root = tk.Tk()
    if not want_show_main:
        root.withdraw()  # 必须早于图标、布局和任何可能处理 Tk 空闲事件的操作。
    app = DesktopClientApp(
        root,
        auto_open_settings=want_open_settings,
        show_main_window=want_show_main,
    )
    if getattr(app, "_portal_bridge", None) is None:
        return
    root.mainloop()


if __name__ == "__main__":
    main()
