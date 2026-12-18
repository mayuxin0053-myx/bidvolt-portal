# -*- mode: python ; coding: utf-8 -*-

from PyInstaller.utils.hooks import collect_all

# ttkbootstrap 的主题定义位于 ttkbootstrap.themes.standard（Python 模块）；
# 用 collect_all 把包内 Python 子模块/数据文件全部打进 bundle，避免打包后无法加载主题。
_tb_datas, _tb_binaries, _tb_hiddenimports = collect_all('ttkbootstrap')
_wdm_datas, _wdm_binaries, _wdm_hiddenimports = collect_all('webdriver_manager')


a = Analysis(
    ['desktop_app.py'],
    pathex=[],
    binaries=_tb_binaries + _wdm_binaries,
    datas=[('logo.png', '.'), ('logo.ico', '.'), ('version.cfg', '.')] + _tb_datas + _wdm_datas,
    hiddenimports=[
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
    ] + _tb_hiddenimports + _wdm_hiddenimports,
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
    upx=True,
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
    upx=True,
    upx_exclude=['*.pyd'],
    name='BidCopilot',
)
