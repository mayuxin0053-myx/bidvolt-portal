"""优泰签章服务只读检测（整合 v1.0.9 完整四态区分能力）。只有受信下载按钮的首次请求可尝试启动。"""
from __future__ import annotations

import ctypes as c
from ctypes import wintypes as w
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import threading
import time
import uuid
import winreg

from ukey_login import UKeyClient


PRODUCT = 'UKEY ESeal System'
PUBLISHER = '优泰科技发展有限公司'
UNINSTALL = r'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8813CC7B-0F82-48D0-B323-BABFFE25FE82}_is1'
MANUAL = '请手动打开“优泰Office签章客户端”，然后点击“重新检测”。'
MESSAGES = {
    'ready': '签章服务和电子钥匙已就绪。',
    'missingKey': '签章服务已响应，未检测到可用证书。请插入国网电子钥匙，系统将自动复检。',
    'certificateError': '签章客户端已响应，证书检测异常。请检查电子钥匙连接和客户端证书列表。',
    'unknown': '暂时无法确认签章服务或电子钥匙状态。请检查客户端和电子钥匙后重新检测。',
    'starting': '正在等待优泰Office签章客户端就绪，将自动复检。',
    'notFound': '未找到优泰Office签章客户端，请确认已安装。' + MANUAL,
    'restricted': '安装来源无法验证或启动权限受限。' + MANUAL,
    'failed': '签章客户端启动失败。' + MANUAL,
    'timeout': '等待签章服务响应超时。请检查优泰 Office 签章客户端是否正常运行后重新检测。',
    'offline': '暂未连接到签章服务。' + MANUAL,
}


def _cert_list_state(data: object) -> str:
    """仅识别已核实的无钥匙响应。厂商的其他错误不能证明缺钥匙。"""
    if not isinstance(data, dict) or 'result' not in data:
        return 'unknown'
    code, certs = data.get('code'), data['result']
    if str(code) == '0':
        if certs == []:
            return 'missingKey'
        if isinstance(certs, list) and any(
            isinstance(item, dict) and isinstance(item.get('SubjectName'), str)
            and item['SubjectName'].strip() for item in certs
        ):
            return 'ready'
    error = data.get('errormsg')
    if certs is None and isinstance(error, str) and error.strip():
        if code == '0x06000000' and error.strip() == '没有读取到电子钥匙':
            return 'missingKey'
        # 结构完整的优泰错误能确认服务响应，但不能把其他错误当作未插入。
        if isinstance(code, str) and re.fullmatch(r'0x[0-9a-fA-F]{8}', code):
            return 'certificateError'
    return 'unknown'


def probe() -> str:
    """仅访问固定环回接口，无代理、无重定向，证书内容不出本机进程。"""
    conn = http.client.HTTPConnection('127.0.0.1', 58902, timeout=1.8)
    try:
        body = {
            'function': 'GetCertList',
            'value': {'proID': UKeyClient.DEFAULT_PRO_ID},
            'token': secrets.token_hex(16),
        }
        conn.request('POST', '/UTCDaemon/', json.dumps(body), {'Content-Type': 'application/json; charset=UTF-8'})
        res = conn.getresponse()
        if res.status != 200:
            return 'unknown'
        payload = res.read(1024 * 1024 + 1)
        if len(payload) > 1024 * 1024:
            return 'unknown'
        return _cert_list_state(json.loads(payload.decode('utf-8-sig')))
    except ConnectionRefusedError:
        return 'offline'
    except TimeoutError:
        return 'timeout'
    except (OSError, http.client.HTTPException, ValueError):
        return 'unknown'
    finally:
        conn.close()


def daemon_present() -> bool:
    """同名进程只能阻止重复启动，不能证明签章服务可用。"""
    class Entry(c.Structure):
        _fields_ = [
            ('size', w.DWORD), ('usage', w.DWORD), ('pid', w.DWORD), ('heap', c.c_size_t),
            ('module', w.DWORD), ('threads', w.DWORD), ('parent', w.DWORD), ('priority', w.LONG),
            ('flags', w.DWORD), ('name', w.WCHAR * 260),
        ]

    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
    handle = w.HANDLE(kernel.CreateToolhelp32Snapshot(2, 0))
    if handle.value == w.HANDLE(-1).value:
        raise OSError('process snapshot')
    try:
        entry = Entry(size=c.sizeof(Entry))
        more = kernel.Process32FirstW(handle, c.byref(entry))
        while more:
            if entry.name.lower() == 'utcdaemon.exe':
                return True
            more = kernel.Process32NextW(handle, c.byref(entry))
        if c.get_last_error() != 18:  # ERROR_NO_MORE_FILES
            raise OSError('process enumeration')
        return False
    finally:
        kernel.CloseHandle(handle)


def _valid_signature(path: Path) -> bool:
    """WinVerifyTrust 本机缓存验证并读取实际签名者。拒绝未知、无签名或过期信任。"""
    ptr = c.c_void_p

    class FileInfo(c.Structure):
        _fields_ = [('size', w.DWORD), ('path', w.LPCWSTR), ('handle', ptr), ('subject', ptr)]

    class Verify(c.Structure):
        _fields_ = [
            ('size', w.DWORD), ('policy', ptr), ('sip', ptr), ('ui', w.DWORD),
            ('revocation', w.DWORD), ('choice', w.DWORD), ('file', c.POINTER(FileInfo)),
            ('action', w.DWORD), ('state', ptr), ('url', ptr), ('flags', w.DWORD),
            ('context', w.DWORD), ('settings', ptr),
        ]

    class ProviderCert(c.Structure):
        _fields_ = [('size', w.DWORD), ('cert', ptr)]

    class Signer(c.Structure):
        _fields_ = [
            ('size', w.DWORD), ('time', w.FILETIME), ('count', w.DWORD),
            ('chain', c.POINTER(ProviderCert)),
        ]

    lib = c.WinDLL('wintrust.dll', winmode=0x800)
    lib.WTHelperProvDataFromStateData.restype = ptr
    lib.WTHelperGetProvSignerFromChain.restype = c.POINTER(Signer)
    policy = c.create_string_buffer(uuid.UUID('00AAC56B-CD44-11d0-8CC2-00C04FC295EE').bytes_le)
    file = FileInfo(c.sizeof(FileInfo), str(path))
    verify = Verify(size=c.sizeof(Verify), ui=2, choice=1, file=c.pointer(file), action=1, flags=0x1000)
    try:
        if lib.WinVerifyTrust(ptr(-1), policy, c.byref(verify)) != 0:
            return False
        provider = lib.WTHelperProvDataFromStateData(ptr(verify.state))
        if not provider:
            return False
        signer = lib.WTHelperGetProvSignerFromChain(ptr(provider), 0, False, 0)
        if not signer or not signer.contents.count or not signer.contents.chain:
            return False
        name = c.create_unicode_buffer(256)
        cert = signer.contents.chain.contents.cert
        return (
            c.WinDLL('crypt32.dll', winmode=0x800).CertGetNameStringW(ptr(cert), 4, 0, None, name, len(name)) > 1
            and name.value == PUBLISHER
        )
    finally:
        verify.action = 2
        lib.WinVerifyTrust(ptr(-1), policy, c.byref(verify))


def _registered_path() -> Path:
    for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
        try:
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, UNINSTALL, 0, winreg.KEY_READ | view)
        except FileNotFoundError:
            continue
        with key:
            def field(name):
                value, kind = winreg.QueryValueEx(key, name)
                if kind != winreg.REG_SZ or not value:
                    raise PermissionError()
                return value
            root = Path(field('InstallLocation'))
            if (
                field('Publisher') != PUBLISHER
                or field('DisplayName').split(' 版本')[0] != PRODUCT
                or Path(field('Inno Setup: App Path')) != root
                or root.name != PRODUCT
            ):
                raise PermissionError()
            return root / 'UTCDaemon.exe'
    raise FileNotFoundError()


def _protected(path: Path) -> bool:
    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.restype = w.HANDLE
    for access in (2, 0x10000, 0x40000):  # FILE_WRITE_DATA / FILE_ADD_FILE, DELETE, WRITE_DAC
        handle = w.HANDLE(kernel.CreateFileW(str(path), access, 7, None, 3, 0x02000000, None))
        if handle.value != w.HANDLE(-1).value:
            kernel.CloseHandle(handle)
            return False
        if c.get_last_error() != 5:
            return False
    return True


def trusted_program() -> Path:
    exe = _registered_path()
    if (
        not exe.is_absolute()
        or len(exe.drive) != 2
        or '..' in exe.parts
        or ':' in str(exe)[2:]
        or c.windll.kernel32.GetDriveTypeW(exe.anchor) != 3
        or any(x.lower() in {'users', 'downloads', 'temp', 'tmp', 'appdata', 'desktop', '下载'} for x in exe.parts)
    ):
        raise PermissionError()
    if not exe.is_file():
        raise FileNotFoundError()
    for part in [exe, *list(exe.parents)[:-1]]:
        if part.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT or not _protected(part):
            raise PermissionError()
    if exe.resolve(strict=True) != exe or not _valid_signature(exe):
        raise PermissionError()
    return exe


def launch() -> None:
    if c.windll.shell32.IsUserAnAdmin():
        raise PermissionError()
    exe = trusted_program()
    if not daemon_present():
        subprocess.Popen([str(exe)], executable=str(exe), cwd=str(exe.parent), shell=False, close_fds=True)


class SigningPrecheck:
    def __init__(self):
        self._lock = threading.Lock()
        self._waiting = None
        self._retry_after = 0.0
        self._last = 'offline'

    def check(self, allow_start: bool) -> dict:
        with self._lock:
            try:
                state = self._check(allow_start)
            except Exception:
                state = 'unknown'
            if state == 'certificateError':
                return {'ok': True, 'state': 'unknown', 'clientResponded': True, 'message': MESSAGES[state]}
            return {'ok': True, 'state': state, 'message': MESSAGES[state]}

    def _check(self, allow_start: bool) -> str:
        state = probe()
        now = time.monotonic()
        if state != 'offline':
            self._waiting = None
            self._last = 'offline'
            return state
        if self._waiting is not None:
            if now - self._waiting < 15:
                return 'starting'
            self._last = 'timeout'
            self._waiting = None
        if not allow_start or now < self._retry_after:
            return self._last
        self._retry_after = now + 30
        try:
            if state == 'offline' and not daemon_present():
                launch()
            self._waiting = time.monotonic()
            self._last = 'starting'
        except FileNotFoundError:
            self._last = 'notFound'
        except PermissionError:
            self._last = 'restricted'
        except OSError as exc:
            self._last = 'restricted' if getattr(exc, 'winerror', None) in (5, 740) else 'failed'
        return self._last
