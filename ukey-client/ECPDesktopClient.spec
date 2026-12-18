# -*- mode: python ; coding: utf-8 -*-

from PyInstaller.utils.hooks import collect_all, collect_submodules

# ttkbootstrap 的主题定义位于 ttkbootstrap.themes.standard（Python 模块）；
# 用 collect_all 把包内 Python 子模块/数据文件全部打进 bundle，避免打包后无法加载主题。
_tb_datas, _tb_binaries, _tb_hiddenimports = collect_all('ttkbootstrap')
_wdm_datas, _wdm_binaries, _wdm_hiddenimports = collect_all('webdriver_manager')
_certifi_datas, _certifi_binaries, _certifi_hiddenimports = collect_all('certifi')
_gmssl_datas, _gmssl_binaries, _gmssl_hiddenimports = collect_all('gmssl')
_pystray_hiddenimports = collect_submodules('pystray')
_pil_hiddenimports = collect_submodules('PIL')

# 严禁将开发机本地的 config.toml 或任何敏感凭据打进安装包！
_app_datas = [
    ('logo.png', '.'),
    ('logo.ico', '.'),
    ('version.cfg', '.'),
]


a = Analysis(
    ['desktop_app.py'],
    pathex=['.'],
    binaries=_tb_binaries + _wdm_binaries + _certifi_binaries + _gmssl_binaries,
    datas=_app_datas + _tb_datas + _wdm_datas + _certifi_datas + _gmssl_datas,
    hiddenimports=[
        # 本地核心模块（含官网直连桥接、精简配置窗、本机递归解压与直推任务队列）
        'app_config',
        'logging_setup',
        'portal_settings_dialog',
        'local_extractor',
        'local_tasks',
        'server_client',
        'task_runner',
        'ecp_flow',
        'ecp_robot',
        'ukey_login',
        # 标准库与 UI / 网络 / 配置 / 协议注册模块
        'http.server',
        'socketserver',
        'tkinter',
        'tkinter.ttk',
        'tkinter.font',
        'tkinter.filedialog',
        'tkinter.messagebox',
        'tomllib',
        'tomlkit',
        'winreg',
        'ctypes.wintypes',
        'zipfile',
        'tarfile',
        'gzip',
        'webbrowser',
        # Selenium 自动化驱动子模块
        'selenium.webdriver.chrome.webdriver',
        'selenium.webdriver.chrome.service',
        'selenium.webdriver.chrome.options',
        'selenium.webdriver.common.by',
        'selenium.webdriver.common.keys',
        'selenium.webdriver.support.ui',
        'selenium.webdriver.support.expected_conditions',
        'selenium.webdriver.remote.webdriver',
        'selenium.webdriver.remote.webelement',
        'selenium.common.exceptions',
    ]
    + _tb_hiddenimports
    + _wdm_hiddenimports
    + _certifi_hiddenimports
    + _gmssl_hiddenimports
    + _pystray_hiddenimports
    + _pil_hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='BidCopilot',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon='logo.ico',
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=['*.pyd'],
    name='BidCopilot',
)
