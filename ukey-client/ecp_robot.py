"""
国网ECP平台机器人核心模块
处理登录、搜索项目、下载标书等自动化任务
"""

import asyncio
import logging
import os
import sys
import time
from datetime import datetime
from typing import Dict, List, Optional, Any
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import Select
from selenium.common.exceptions import TimeoutException, WebDriverException
from webdriver_manager.chrome import ChromeDriverManager

logger = logging.getLogger(__name__)

class ECPBidRobot:
    """国网ECP标书下载机器人"""

    def __init__(self):
        self.driver = None
        self.wait = None
        self.is_logged_in = False
        self.current_url = ""
        self.last_operation_time = None

    async def init_browser(self, download_dir: Optional[str] = None):
        """初始化浏览器。

        :param download_dir: 下载目录；默认 ``./download``。支持每任务独立子目录。
        """
        logger.info("正在初始化浏览器...")

        chrome_options = Options()

        # Headless 模式（通过环境变量控制）
        # 注意：headless 下 --start-maximized 不生效（无窗口管理器），默认视口会回退到
        # 800x600，导致页脚的分页器/按钮被判定为"不在视口内 → 不可点击"。
        # 必须显式指定 --window-size，否则 element_to_be_clickable 会大量无故超时。
        _is_headless = os.environ.get("ECP_HEADLESS", "").lower() in ("1", "true", "yes")
        if _is_headless:
            chrome_options.add_argument("--headless=new")
            chrome_options.add_argument("--disable-gpu")
            chrome_options.add_argument("--window-size=1920,1080")
            logger.info("启用 Headless 模式（视口 1920x1080）")

        # 基础配置
        if not _is_headless:
            chrome_options.add_argument("--start-maximized")
        chrome_options.add_argument("--disable-notifications")
        chrome_options.add_argument("--no-sandbox")
        chrome_options.add_argument("--disable-dev-shm-usage")
        chrome_options.add_argument("--disable-blink-features=AutomationControlled")
        chrome_options.add_argument("--disable-features=ExternalProtocolDialog")
        chrome_options.add_argument("--disable-infobars")
        chrome_options.add_argument("--test-type")
        # ── 静默 Chrome 自身的 stderr 输出，避免部分 Windows 弹出 chrome.exe 控制台黑窗 ──
        # Selenium 默认会追加 --enable-logging → 让 Chrome 向 stderr 写日志
        # → 在 GUI 主进程（无控制台）下 Chrome 会自行分配新控制台窗口，即截图中的黑框。
        # 同时抑制 crash reporter / breakpad 子进程（也会独立弹控制台）。
        chrome_options.add_experimental_option(
            "excludeSwitches", ["enable-automation", "enable-logging"]
        )
        chrome_options.add_experimental_option("useAutomationExtension", False)
        chrome_options.add_argument("--log-level=3")
        chrome_options.add_argument("--silent")
        chrome_options.add_argument("--disable-logging")
        chrome_options.add_argument("--disable-crash-reporter")
        chrome_options.add_argument("--disable-breakpad")
        chrome_options.add_argument("--no-crash-upload")
        chrome_options.add_argument("--disable-in-process-stack-traces")
        # 启用性能日志，用于 CDP Network 域捕获请求/响应
        chrome_options.set_capability("goog:loggingPrefs", {"performance": "ALL"})

        # 站点权限：默认允许「本地网络/设备」类能力（Chrome 中文设置里常显示为与设备或本地网络相关）
        # CONTENT_SETTING_ALLOW = 1；通知 2 = 阻止
        _sgcc_origins = (
            "https://ecp.sgcc.com.cn",
            "https://isc.sgcc.com.cn",
            "https://www.sgcc.com.cn",
        )
        _sgcc_pairs = {origin: {"sgccapp": True} for origin in _sgcc_origins}
        # 下载目录配置：支持参数 / 环境变量 / 默认 %APPDATA%/BidCopilot/download
        _default_download = os.path.join(
            os.environ.get("APPDATA", os.path.expanduser("~")),
            "BidCopilot", "download",
        )
        _download_dir = os.path.abspath(
            download_dir
            or os.environ.get("ECP_DOWNLOAD_DIR")
            or _default_download
        )
        os.makedirs(_download_dir, exist_ok=True)
        self.download_dir = _download_dir
        logger.info("下载目录: %s", _download_dir)
        prefs = {
            "download.default_directory": _download_dir,
            "download.prompt_for_download": False,
            "download.directory_upgrade": True,
            "safebrowsing.enabled": True,
            "protocol_handler.excluded_schemes": {"sgccapp": False},
            "protocol_handler.allowed_origin_protocol_pairs": _sgcc_pairs,
            # Chrome 129+：指定来源可无确认拉起自定义协议（等同企业策略 AutoLaunchProtocolsFromOrigins）
            "protocol_handler.policy.auto_launch_protocols_from_origins": [
                {"protocol": "sgccapp", "allowed_origins": list(_sgcc_origins)},
            ],
            "profile.default_content_setting_values.notifications": 2,
            "profile.default_content_setting_values.local_network_access": 1,
            "profile.default_content_setting_values.local_network": 1,
            "profile.default_content_setting_values.loopback_network": 1,
            "profile.content_settings.exceptions.local_network_access.*.setting": 1,
            "credentials_enable_service": False,
            "profile.password_manager_enabled": False,
        }
        chrome_options.add_experimental_option("prefs", prefs)

        # UKey支持相关配置
        chrome_options.add_argument("--disable-gpu")

        # 检测 Chrome 浏览器是否安装
        chrome_path = self._find_chrome_path()
        if not chrome_path:
            raise RuntimeError(
                "未检测到 Chrome 浏览器。请先安装 Google Chrome 浏览器后再运行程序。\n"
                "国内下载地址: https://www.google.cn/chrome/ 或 腾讯软件中心 https://pc.qq.com/detail/1/detail_26161.html"
            )

        # ChromeDriver 版本由 webdriver-manager 自动管理：
        # 自动检测已安装的 Chrome 版本 → 优先本地缓存 → 匹配/下载对应 ChromeDriver
        driver_path = self._resolve_chromedriver(chrome_path)
        logger.info("ChromeDriver 就绪: %s", driver_path)

        # ── chromedriver.exe 静默启动 ──
        # 1. log_output=DEVNULL（selenium ≥4.10）/ log_path=os.devnull（旧版）屏蔽 chromedriver 自身日志
        # 2. creationflags=CREATE_NO_WINDOW 隐藏 chromedriver 本身的控制台
        import subprocess as _sp
        try:
            # Selenium 4.10+ 推荐写法
            service = Service(driver_path, log_output=_sp.DEVNULL)
        except TypeError:
            # 兼容旧版 selenium
            service = Service(driver_path, log_path=os.devnull)
        if sys.platform == "win32":
            service.creationflags = _sp.CREATE_NO_WINDOW

        # 创建浏览器实例
        self.driver = webdriver.Chrome(service=service, options=chrome_options)
        self.wait = WebDriverWait(self.driver, 60)

        # 隐藏webdriver特征，去掉自动化控制提示
        self.driver.execute_cdp_cmd("Page.addScriptToEvaluateOnNewDocument", {
            "source": "Object.defineProperty(navigator, 'webdriver', {get: () => undefined})"
        })

        # ── 关键：headless Chrome 默认丢弃下载，必须通过 CDP 显式允许并指定路径 ──
        # 仅靠 prefs 的 download.default_directory 在 --headless=new 下不生效，
        # 这里用 Browser.setDownloadBehavior 覆盖整个浏览器上下文。
        # 参考: https://chromedevtools.github.io/devtools-protocol/tot/Browser/#method-setDownloadBehavior
        try:
            self.driver.execute_cdp_cmd(
                "Browser.setDownloadBehavior",
                {
                    "behavior": "allow",
                    "downloadPath": _download_dir,
                    "eventsEnabled": True,
                },
            )
            logger.info("已通过 CDP 启用下载（目录=%s）", _download_dir)
        except Exception as e:
            # 极个别 driver 版本不支持 Browser.* 域，回退到 Page.*
            logger.debug("Browser.setDownloadBehavior 失败，回退 Page.*：%s", e)
            try:
                self.driver.execute_cdp_cmd(
                    "Page.setDownloadBehavior",
                    {"behavior": "allow", "downloadPath": _download_dir},
                )
                logger.info("已通过 CDP Page.setDownloadBehavior 启用下载")
            except Exception as e2:
                logger.warning("CDP 启用下载失败，headless 模式下载可能不工作：%s", e2)

        logger.info("浏览器初始化完成")

    async def close(self):
        """关闭浏览器"""
        if self.driver:
            self.driver.quit()
            self.driver = None
            logger.info("浏览器已关闭")

    def _find_chrome_path(self) -> Optional[str]:
        """查找 Chrome 浏览器安装路径，找不到返回 None。"""
        if sys.platform == "win32":
            chrome_paths = [
                os.path.join(os.environ.get("PROGRAMFILES", "C:\\Program Files"), "Google", "Chrome", "Application", "chrome.exe"),
                os.path.join(os.environ.get("PROGRAMFILES(X86)", "C:\\Program Files (x86)"), "Google", "Chrome", "Application", "chrome.exe"),
                os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~\\AppData\\Local")), "Google", "Chrome", "Application", "chrome.exe"),
            ]
            for path in chrome_paths:
                if os.path.exists(path):
                    logger.info("检测到 Chrome: %s", path)
                    return path
        elif sys.platform == "darwin":
            path = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
            if os.path.exists(path):
                logger.info("检测到 Chrome: %s", path)
                return path
        else:
            import shutil
            for name in ("google-chrome", "google-chrome-stable", "chromium-browser"):
                p = shutil.which(name)
                if p:
                    logger.info("检测到 Chrome (Linux): %s", p)
                    return p
        logger.warning("未检测到 Chrome 浏览器")
        return None

    def _check_chrome_installed(self) -> bool:
        """检测 Chrome 浏览器是否安装"""
        return self._find_chrome_path() is not None

    @staticmethod
    def _resolve_chromedriver(chrome_path: str) -> str:
        """解析 ChromeDriver 路径。

        优先从 webdriver-manager 本地缓存中匹配已下载的 driver（无需网络请求）；
        缓存未命中时才回退到 ChromeDriverManager().install() 做网络查询/下载。
        """
        import re
        import subprocess as _sp
        from pathlib import Path

        # 1. 获取 Chrome 主版本号（subprocess 本地调用，极快）
        try:
            result = _sp.run(
                [chrome_path, "--version"],
                capture_output=True, text=True, timeout=5,
            )
            m = re.search(r"(\d+)\.(\d+)\.(\d+)\.(\d+)", result.stdout)
            if not m:
                raise ValueError(f"无法解析 Chrome 版本: {result.stdout.strip()}")
            chrome_major = m.group(1)
            logger.info("Chrome 主版本: %s (完整: %s)", chrome_major, m.group(0))
        except Exception as e:
            logger.warning("无法获取 Chrome 版本，回退 ChromeDriverManager: %s", e)
            return ChromeDriverManager().install()

        # 2. 扫描本地缓存，匹配同一主版本的最新 driver
        cache_root = Path.home() / ".wdm" / "drivers" / "chromedriver" / "win64"
        if cache_root.exists():
            best: tuple[int, ...] | None = None
            best_path: str | None = None
            for subdir in cache_root.iterdir():
                if not subdir.is_dir():
                    continue
                # 目录名如 "150.0.7871.124"
                m2 = re.match(r"^(\d+)\.(\d+)\.(\d+)\.(\d+)$", subdir.name)
                if not m2 or m2.group(1) != chrome_major:
                    continue
                ver = (int(m2.group(2)), int(m2.group(3)), int(m2.group(4)))
                driver_exe = subdir / "chromedriver-win32" / "chromedriver.exe"
                if driver_exe.exists() and (best is None or ver > best):
                    best = ver
                    best_path = str(driver_exe)
            if best_path:
                logger.info("命中本地缓存: %s", best_path)
                return best_path

        # 3. 缓存未命中，走网络查询/下载（耗时较长，打屏提示）
        logger.info("本地无匹配 ChromeDriver 缓存，将联网下载匹配版本的 driver（约需 5~15 秒，首次较慢）...")
        return ChromeDriverManager().install()

    def get_session_token_dict(self) -> Dict[str, Any]:
        """读取 sessionStorage.token（JSON）。进入 ecp2.0 采购等页面后才有，用于加解密字段 dd。"""
        from ecp_token import read_token_from_driver

        if not self.driver:
            raise RuntimeError("浏览器未初始化")
        return read_token_from_driver(self.driver)

    def get_sm4_dd(self) -> str:
        """token JSON 中的 dd（SM4 密钥材料，与 encrytrans.js 一致）。"""
        from ecp_token import get_dd

        if not self.driver:
            raise RuntimeError("浏览器未初始化")
        return get_dd(self.driver)

    async def login(
        self,
        username: str,
        password: str,
        ukey_required: bool = True,
        ukey_pin: Optional[str] = None,
    ) -> Dict[str, Any]:
        """登录国网ECP平台"""
        logger.info(f"开始登录: {username}")

        if not self.driver:
            raise Exception("浏览器未初始化")

        username = (username or "").strip()
        password = (password or "").strip()
        ukey_pin = (ukey_pin or os.environ.get("ECP_UKEY_PIN", "")).strip()

        if not username:
            raise ValueError("用户名不能为空")
        if not password:
            raise ValueError("密码不能为空")
        if ukey_required and not ukey_pin:
            raise ValueError("UKey PIN 不能为空（请传入 ukey_pin 或设置环境变量 ECP_UKEY_PIN）")

        try:
            # 访问登录页面
            logger.info("正在访问登录页面...")
            self.driver.get("https://ecp.sgcc.com.cn/isc/newlogin.html")
            logger.debug("页面已访问")

            # 等待页面加载完成（替代固定 sleep）
            WebDriverWait(self.driver, 20).until(
                lambda d: d.execute_script("return document.readyState") == "complete"
            )

            # 检查页面是否正确加载
            logger.debug("登录页当前URL: %s | 标题: %s", self.driver.current_url, self.driver.title)

            if self.driver.current_url == "data:":
                logger.error("页面未正确加载")
                raise Exception("页面加载失败")

            # 等待登录页面完全加载
            self.wait.until(
                EC.presence_of_element_located((By.TAG_NAME, "body"))
            )
            self.wait.until(
                EC.element_to_be_clickable((By.XPATH, "//span[contains(text(), '电子钥匙')]"))
            )
            logger.debug("登录页已加载")

            # 切换到UKEY登录选项卡
            logger.info("切换到 UKey 登录选项卡")
            ukey_tab = self.wait.until(
                EC.element_to_be_clickable((By.XPATH, "//span[contains(text(), '电子钥匙')]"))
            )
            ukey_tab.click()
            time.sleep(1)

            # 输入账号（UKey 登录场景为 PIN 输入框）
            username_input = self.wait.until(
                EC.presence_of_element_located((By.ID, "uKeyPin"))
            )
            username_input.clear()
            username_input.send_keys(username)

            # 输入密码
            password_input = self.wait.until(
                EC.presence_of_element_located((By.ID, "cipher"))
            )
            password_input.clear()
            password_input.send_keys(password)

            logger.info("用户名和密码已输入")

            # 点击登录按钮
            login_button = self.wait.until(
                EC.element_to_be_clickable((By.XPATH, "//button[contains(text(), '登录')]"))
            )
            login_button.click()
            time.sleep(1)

            # 等待并输入UKey PIN码
            if ukey_required:
                try:
                    ukey_pin_input = self.wait.until(
                        EC.presence_of_element_located((By.XPATH, "//input[contains(@class, 'pin')]"))
                    )
                    ukey_pin_input.clear()
                    ukey_pin_input.send_keys(ukey_pin)
                    logger.info("已输入 UKey PIN 码")

                    # 点击确定按钮
                    confirm_button = self.wait.until(
                        EC.element_to_be_clickable((By.XPATH, "//button[contains(@class, 'sure') and contains(text(), '确定')]"))
                    )
                    confirm_button.click()
                    logger.info("已点击确定按钮（关注是否出现 sgccapp 系统弹窗)")
                    time.sleep(1)
                except Exception as e:
                    logger.warning(f"UKey PIN输入框未出现: {e}")

            # 等待离开登录页（跳转可能较慢，尤其在 UKey / 证书交互后）
            await self._check_login_status()

            self.is_logged_in = True
            self.last_operation_time = datetime.now()

            return {
                "success": True,
                "username": username,
                "message": "登录成功"
            }

        except Exception as e:
            logger.error(f"登录失败: {str(e)}")
            raise Exception(f"登录失败: {str(e)}")

    def _login_page_error_hint(self) -> str:
        """尽量从登录页 DOM 提取可见错误文案。"""
        hints = []
        for by, sel in (
            (By.CLASS_NAME, "error"),
            (By.CLASS_NAME, "el-message__content"),
            (By.CSS_SELECTOR, "[class*='error']"),
            (By.CSS_SELECTOR, ".tip"),
            (By.CSS_SELECTOR, ".message"),
        ):
            try:
                for el in self.driver.find_elements(by, sel)[:3]:
                    t = (el.text or "").strip()
                    if t and len(t) < 500:
                        hints.append(t)
            except Exception:
                pass
        return " | ".join(dict.fromkeys(hints)) if hints else ""

    async def _check_login_status(self):
        """
        等待地址栏离开登录页（newlogin.html / newsignin.html）。
        成功跳转可能是 portal / ecp2.0 / home / main 等，不限于旧版 home、main。
        超时时间：环境变量 ECP_LOGIN_WAIT_SEC，默认 120 秒。
        """
        wait_sec = int(os.environ.get("ECP_LOGIN_WAIT_SEC", "120"))
        wait_sec = max(15, min(wait_sec, 600))

        def _left_login_page(drv) -> bool:
            url = (drv.current_url or "").lower()
            return "newlogin.html" not in url and "newsignin.html" not in url

        logger.info("等待跳离登录页（最长 %ds）…", wait_sec)
        try:
            WebDriverWait(self.driver, wait_sec).until(_left_login_page)
        except TimeoutException:
            url = self.driver.current_url
            title = self.driver.title
            hint = self._login_page_error_hint()
            parts = [
                f"仍在登录页或未及时跳转。当前 URL: {url}",
                f"标题: {title}",
            ]
            if hint:
                parts.append(f"页面提示: {hint}")
            parts.append(
                "请确认：①UKey 已插好且 PIN 正确；②外部协议弹窗已点「打开」；"
                "③账号已绑定该 UKey。若网络慢可适当增大环境变量 ECP_LOGIN_WAIT_SEC。"
            )
            raise Exception(" ".join(parts))

        current_url = self.driver.current_url
        logger.info("登录状态检查: url=%s title=%s", current_url, self.driver.title)

        low = current_url.lower()
        if "newlogin.html" in low or "newsignin.html" in low:
            hint = self._login_page_error_hint()
            raise Exception(
                f"仍在登录页 ({current_url})。"
                + (f" 页面提示: {hint}" if hint else " 请检查 UKey 与外部协议弹窗。")
            )

        # 已进入业务域即视为登录成功（兼容 portal、purchase、isc 内页等）
        if any(
            x in low
            for x in (
                "/home",
                "/main",
                "ecp2.0",
                "/portal",
                "purportal",
            )
        ) or ("/isc/" in low and "newsignin.html" not in low):
            self.is_logged_in = True
            logger.info("登录成功，已离开登录页")
            return

        self.is_logged_in = True
        logger.warning("已离开 newlogin，URL 形态未在预期列表中，仍标记为已登录: %s", current_url)

    async def logout(self):
        """退出登录"""
        logger.info("开始退出登录...")

        if not self.driver:
            raise Exception("浏览器未初始化")

        try:
            # 查找退出按钮
            logout_button = self.wait.until(
                EC.element_to_be_clickable((By.XPATH, "//*[contains(text(), '退出') or contains(text(), '登出')]"))
            )
            logout_button.click()

            # 确认退出
            time.sleep(2)
            confirm_button = self.driver.find_element(By.XPATH, "//*[contains(text(), '确认')]")
            confirm_button.click()

            self.is_logged_in = False
            self.last_operation_time = datetime.now()

            logger.info("退出登录成功")

        except Exception as e:
            logger.error(f"退出登录失败: {str(e)}")
            raise Exception(f"退出登录失败: {str(e)}")

    async def search_projects(self, keyword: str, category: Optional[str] = None,
                            region: Optional[str] = None, page: int = 1,
                            page_size: int = 20) -> Dict[str, Any]:
        """搜索招标项目"""
        logger.info(f"搜索项目: {keyword}")

        if not self.is_logged_in:
            raise Exception("请先登录")

        try:
            # 导航到项目列表页面
            self.driver.get("https://ecp.sgcc.com.cn/bidding/list")

            # 等待页面加载
            time.sleep(3)

            # 输入搜索关键词
            search_input = self.wait.until(
                EC.presence_of_element_located((By.ID, "searchInput"))
            )
            search_input.clear()
            search_input.send_keys(keyword)

            # 选择分类（如果有）
            if category:
                category_select = Select(self.driver.find_element(By.ID, "category"))
                category_select.select_by_visible_text(category)

            # 选择地区（如果有）
            if region:
                region_select = Select(self.driver.find_element(By.ID, "region"))
                region_select.select_by_visible_text(region)

            # 点击搜索按钮
            search_button = self.wait.until(
                EC.element_to_be_clickable((By.ID, "searchButton"))
            )
            search_button.click()

            # 等待搜索结果加载
            time.sleep(3)

            # 获取项目列表
            projects = await self._extract_project_list()

            return {
                "success": True,
                "keyword": keyword,
                "total": len(projects),
                "projects": projects,
                "page": page,
                "page_size": page_size
            }

        except Exception as e:
            logger.error(f"搜索项目失败: {str(e)}")
            raise Exception(f"搜索项目失败: {str(e)}")

    async def _extract_project_list(self) -> List[Dict[str, Any]]:
        """提取项目列表信息"""
        projects = []

        try:
            # 查找项目列表容器
            project_list = self.driver.find_elements(By.CLASS_NAME, "project-item")

            for project in project_list:
                try:
                    project_info = {}

                    # 提取项目基本信息
                    title_elem = project.find_element(By.CLASS_NAME, "project-title")
                    project_info["title"] = title_elem.text

                    # 提取项目ID
                    id_elem = project.find_element(By.CLASS_NAME, "project-id")
                    project_info["id"] = id_elem.text

                    # 提取发布时间
                    date_elem = project.find_element(By.CLASS_NAME, "publish-date")
                    project_info["publish_date"] = date_elem.text

                    # 提取项目详情链接
                    link_elem = project.find_element(By.TAG_NAME, "a")
                    project_info["detail_url"] = link_elem.get_attribute("href")

                    # 查找分包信息
                    bid_packages = project.find_elements(By.CLASS_NAME, "bid-package")
                    project_info["bid_packages"] = [
                        {
                            "id": pkg.find_element(By.CLASS_NAME, "package-id").text,
                            "name": pkg.find_element(By.CLASS_NAME, "package-name").text
                        }
                        for pkg in bid_packages
                    ]

                    projects.append(project_info)

                except Exception as e:
                    logger.warning(f"提取项目信息失败: {str(e)}")
                    continue

        except Exception as e:
            logger.error(f"提取项目列表失败: {str(e)}")

        return projects

    async def download_bids(self, project_id: str, bid_package_ids: List[str],
                          download_dir: str = "./downloads") -> Dict[str, Any]:
        """下载标书"""
        logger.info(f"开始下载标书: 项目ID={project_id}, 分包={bid_package_ids}")

        if not self.is_logged_in:
            raise Exception("请先登录")

        try:
            # 确保下载目录存在
            if not os.path.exists(download_dir):
                os.makedirs(download_dir)

            # 导航到项目详情页
            project_url = f"https://ecp.sgcc.com.cn/bidding/detail/{project_id}"
            self.driver.get(project_url)

            # 等待页面加载
            time.sleep(3)

            # 下载结果
            download_results = []

            for package_id in bid_package_ids:
                try:
                    # 查找下载按钮
                    download_button = self.wait.until(
                        EC.element_to_be_clickable((By.ID, f"download_{package_id}"))
                    )

                    # 获取文件名
                    file_name = download_button.get_attribute("data-filename")
                    if not file_name:
                        file_name = f"bid_package_{package_id}.zip"

                    # 点击下载
                    download_button.click()

                    # 等待下载完成
                    time.sleep(5)

                    # 移动文件到指定目录（如果是自动下载）
                    downloaded_path = os.path.join(download_dir, file_name)
                    # 这里需要根据实际的下载路径来移动文件

                    download_results.append({
                        "package_id": package_id,
                        "file_name": file_name,
                        "success": True,
                        "path": downloaded_path
                    })

                    logger.info(f"下载成功: {file_name}")

                except Exception as e:
                    logger.error(f"下载分包 {package_id} 失败: {str(e)}")
                    download_results.append({
                        "package_id": package_id,
                        "success": False,
                        "error": str(e)
                    })

            self.last_operation_time = datetime.now()

            return {
                "success": True,
                "project_id": project_id,
                "total_packages": len(bid_package_ids),
                "success_count": sum(1 for r in download_results if r["success"]),
                "results": download_results
            }

        except Exception as e:
            logger.error(f"下载标书失败: {str(e)}")
            raise Exception(f"下载标书失败: {str(e)}")

    def get_current_page(self) -> str:
        """获取当前页面URL"""
        return self.driver.current_url if self.driver else ""

    def get_last_operation_time(self) -> Optional[datetime]:
        """获取最后操作时间"""
        return self.last_operation_time