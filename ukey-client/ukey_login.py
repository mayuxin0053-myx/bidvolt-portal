"""
国网 ECP UKey 登录模块（纯 HTTP 请求方式）

登录流程：
1. 访问 https://ecp.sgcc.com.cn/isc/newlogin.html 获取 JSESSIONID 和 ran
2. 调用本地 UKey 服务 http://127.0.0.1:58902/UTCDaemon/ 验证 PIN 并获取 sessionid
3. 调用本地 UKey 服务获取证书信息（DN 等）
4. 提交登录表单到 https://ecp.sgcc.com.cn/isc/newsignin.html 获取 WEBSIDE_SID

依赖：
- gmssl: SM2/SM3/SM4 国密算法
- requests: HTTP 请求
"""

import base64
import json
import logging
import os
import random
import secrets
import time
from typing import Dict, Optional, Tuple
from urllib.parse import quote

import requests
from gmssl import func, sm2, sm3, sm4


logger = logging.getLogger(__name__)


# ─────────────────────────── 模块级 print 重定向到 logger ───────────────────────────
def print(*args, sep: str = " ", end: str = "\n", file=None, flush: bool = False):  # noqa: A001
    msg = sep.join(str(a) for a in args).rstrip()
    if msg:
        logger.info(msg)


class UKeyLoginError(Exception):
    """UKey 登录异常"""
    pass


class SecurityEncryptor:
    """
    实现 dataprotect.js 中的 securityEncrypt 算法：
    SM4(SM3(明文+盐)+明文+盐), SM2(key)
    """
    
    # 固定的 SM2 公钥（来自 generateSM2Key）
    SM2_PUBLIC_KEY = "04023586acc2eaf14cd217d7cd7cbdca3669079babeddce35551fdb045889a66c564c04cd1285fc1e861f0fed241436fc3da454863e431028894e05366a75d8ca3"
    
    def __init__(self):
        self.sm2_crypt = sm2.CryptSM2(
            public_key=self.SM2_PUBLIC_KEY,
            private_key=""  # 只需要公钥加密
        )
    
    @staticmethod
    def generate_sm4_key() -> str:
        """生成 16 字节随机 SM4 密钥，返回 32 位 hex"""
        random_bytes = secrets.token_bytes(16)
        # 对随机字节做 SM3，返回 hex（与 JS 中 SM3Digest().GetHex(A) 一致）
        sm3_hash = sm3.sm3_hash(func.bytes_to_list(random_bytes))
        return sm3_hash  # 64 位 hex，取前 32 位
    
    @staticmethod
    def generate_random_salt(length: int = 16) -> str:
        """生成指定长度的随机字符串（字母+数字）"""
        chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
        return ''.join(secrets.choice(chars) for _ in range(length))
    
    @staticmethod
    def sm3_encrypt(plaintext: str) -> str:
        """SM3 哈希，返回 64 位 hex"""
        data = plaintext.encode('utf-8')
        return sm3.sm3_hash(func.bytes_to_list(data))
    
    @staticmethod
    def sm4_encrypt_ecb(plaintext: str, key_hex: str) -> str:
        """
        SM4-ECB 加密，返回 hex
        key_hex: 32 位十六进制字符串（16 字节密钥）
        """
        # 取前 32 位作为密钥
        key_hex = key_hex[:32]
        key_bytes = bytes.fromhex(key_hex)
        
        # 使用填充模式 0（默认，与 JS 一致）
        crypt_sm4 = sm4.CryptSM4(padding_mode=0)
        crypt_sm4.set_key(key_bytes, sm4.SM4_ENCRYPT)
        
        plaintext_bytes = plaintext.encode('utf-8')
        ciphertext_bytes = crypt_sm4.crypt_ecb(plaintext_bytes)
        
        return ciphertext_bytes.hex()
    
    def sm2_encrypt(self, plaintext: str) -> str:
        """
        SM2 加密，返回 04 开头的 hex 字符串
        """
        plaintext_bytes = plaintext.encode('utf-8')
        # gmssl 的 sm2.encrypt 返回 bytes
        ciphertext_bytes = self.sm2_crypt.encrypt(plaintext_bytes)
        
        # 转换为 hex 字符串
        if isinstance(ciphertext_bytes, bytes):
            ciphertext = ciphertext_bytes.hex()
        else:
            ciphertext = str(ciphertext_bytes)
        
        # 确保以 04 开头
        if not ciphertext.startswith('04'):
            ciphertext = '04' + ciphertext
        
        return ciphertext
    
    def security_encrypt(self, plaintext: str) -> str:
        """
        实现 securityEncrypt 算法：
        1. 生成随机 SM4 密钥
        2. 生成 16 位随机盐
        3. SM3(明文+盐)
        4. SM4(SM3结果+明文+盐, SM4密钥)
        5. SM2(SM4密钥, 公钥)
        6. 返回: SM4密文,SM2密文
        """
        # 1. 生成 SM4 密钥
        sm4_key = self.generate_sm4_key()
        
        # 2. 生成 16 位盐
        salt = self.generate_random_salt(16)
        
        # 3. SM3(明文+盐)
        sm3_result = self.sm3_encrypt(plaintext + salt)
        
        # 4. SM4(SM3结果+明文+盐)
        sm4_plaintext = sm3_result + plaintext + salt
        sm4_ciphertext = self.sm4_encrypt_ecb(sm4_plaintext, sm4_key)
        
        # 5. SM2(SM4密钥)
        sm2_ciphertext = self.sm2_encrypt(sm4_key[:32])  # 只加密前 32 位
        
        # 6. 返回组合
        return f"{sm4_ciphertext},{sm2_ciphertext}"


class UKeyClient:
    """本地 UKey 服务客户端（优泰 UTC 中间件）"""
    
    DEFAULT_PRO_ID = "zRr1CJD5JHv8h0WhHsCOjyRDCy1fZb91dm9CoC2Iedea3RBqO+duK6sEhWboKIIZoLYaBdqEiVRqDMfNvHP51bd+z9LWUakNMp4+mkyI1o+EL8dsGZafl+wOYGNPMgy94Q/LxhXIIPceKzwCi/LU+cWPCnIQ6tPgGVBQNWnCiM8="
    UKEY_BASE_URL = "http://127.0.0.1:58902/UTCDaemon/"
    
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update({
            'Accept': '*/*',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Content-Type': 'application/json; charset=UTF-8',
            'Origin': 'https://ecp.sgcc.com.cn',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36'
        })
    
    def input_pwd(self, pin: str) -> Tuple[bool, str, Optional[str]]:
        """
        输入 PIN 码（InputPwd 函数）
        
        :param pin: PIN 码（Base64 编码）
        :return: (是否成功, 消息, sessionid)
        """
        token = secrets.token_hex(16)
        
        payload = {
            "function": "InputPwd",
            "value": {
                "pin": pin
            },
            "token": token
        }
        
        try:
            resp = self.session.post(self.UKEY_BASE_URL, json=payload, timeout=10)
            resp.raise_for_status()
            
            # 处理可能的 BOM
            content = resp.content
            if content.startswith(b'\xef\xbb\xbf'):
                content = content[3:]
            
            result = json.loads(content.decode('utf-8'))
            code = result.get('code', '')
            error_msg = result.get('errormsg', '')
            session_id = result.get('sessionid', '')
            
            if code == '0':
                return True, result.get('result', 'PIN 输入成功'), session_id
            else:
                return False, error_msg or f"PIN 输入失败，错误码: {code}", None
                
        except requests.RequestException as e:
            raise UKeyLoginError(f"UKey 服务连接失败: {e}")
    
    def check_pin(self, pin: str, pro_id: str) -> Tuple[bool, str, Optional[str]]:
        """
        验证 UKey PIN 码
        
        :param pin: PIN 码（Base64 编码）
        :param pro_id: proID（从登录页获取或固定值）
        :return: (是否成功, 消息, sessionid)
        """
        # 生成随机 token
        token = secrets.token_hex(16)
        
        # 生成随机数（13 位时间戳）
        rand = int(time.time() * 1000)
        
        payload = {
            "function": "ChkUKeyPin",
            "value": {
                "pin": pin,
                "rand": rand,
                "proID": pro_id
            },
            "token": token
        }
        
        try:
            resp = self.session.post(self.UKEY_BASE_URL, json=payload, timeout=10)
            resp.raise_for_status()
            
            # 处理可能的 BOM
            content = resp.content
            if content.startswith(b'\xef\xbb\xbf'):  # UTF-8 BOM
                content = content[3:]
            
            result = json.loads(content.decode('utf-8'))
            code = result.get('code', '')
            error_msg = result.get('errormsg', '')
            session_id = result.get('sessionid', '')
            
            if code == '0':
                return True, result.get('result', 'PIN 验证成功'), session_id
            else:
                return False, error_msg or f"PIN 验证失败，错误码: {code}", None
                
        except requests.RequestException as e:
            raise UKeyLoginError(f"UKey 服务连接失败: {e}")
    
    def get_cert_list(self, pro_id: str) -> Dict:
        """
        获取证书列表（GetCertList）
        
        :param pro_id: proID
        :return: 证书信息字典
        """
        token = secrets.token_hex(16)
        
        payload = {
            "function": "GetCertList",
            "value": {
                "proID": pro_id
            }
        }
        
        try:
            resp = self.session.post(self.UKEY_BASE_URL, json=payload, timeout=10)
            resp.raise_for_status()
            
            # 处理可能的 BOM
            content = resp.content
            if content.startswith(b'\xef\xbb\xbf'):
                content = content[3:]
            
            result = json.loads(content.decode('utf-8'))
            code = result.get('code', '')
            
            if code == '0':
                # 获取证书列表
                cert_list = result.get('result', [])
                if not cert_list:
                    raise UKeyLoginError("证书列表为空")
                
                # 返回第一个证书
                return cert_list[0]
            else:
                error_msg = result.get('errormsg', '')
                raise UKeyLoginError(f"获取证书列表失败: {error_msg or code}")
                
        except requests.RequestException as e:
            raise UKeyLoginError(f"UKey 服务连接失败: {e}")
    
    def get_cert_info(self, session_id: str) -> Dict:
        """
        获取证书信息
        
        :param session_id: ChkUKeyPin 返回的 sessionid
        :return: 证书信息字典（包含 DN、有效期等）
        """
        token = secrets.token_hex(16)
        
        payload = {
            "function": "GetCertInfo",
            "value": {
                "sessionid": session_id
            },
            "token": token
        }
        
        try:
            resp = self.session.post(self.UKEY_BASE_URL, json=payload, timeout=10)
            resp.raise_for_status()
            
            # 处理可能的 BOM
            content = resp.content
            if content.startswith(b'\xef\xbb\xbf'):  # UTF-8 BOM
                content = content[3:]
            
            result = json.loads(content.decode('utf-8'))
            code = result.get('code', '')
            
            # 调试输出
            print(f"  [调试] GetCertInfo 返回码: {code}")
            print(f"  [调试] 完整响应: {result}")
            
            if code == '0':
                # 解析证书信息（可能是 JSON 字符串）
                cert_data = result.get('result', {})
                if isinstance(cert_data, str):
                    try:
                        cert_data = json.loads(cert_data)
                    except:
                        pass
                
                return cert_data
            else:
                error_msg = result.get('errormsg', '')
                raise UKeyLoginError(f"获取证书信息失败: {error_msg or code}")
                
        except requests.RequestException as e:
            raise UKeyLoginError(f"UKey 服务连接失败: {e}")
    
    def check_ukey_available(self, pro_id: str = None) -> Tuple[bool, str]:
        """
        检查 UKey 是否已插入且可用
        
        1. 检查本地 UKey 服务（UTCDaemon）是否运行
        2. 尝试获取证书列表，验证 UKey 已插入且证书可读
        
        :param pro_id: proID（可选，默认使用固定值）
        :return: (是否可用, 状态消息)
        """
        if pro_id is None:
            pro_id = self.DEFAULT_PRO_ID
        
        # Step 1: 检查 UKey 服务是否运行
        try:
            token = secrets.token_hex(16)
            payload = {
                "function": "GetCertList",
                "value": {
                    "proID": pro_id
                },
                "token": token
            }
            resp = self.session.post(self.UKEY_BASE_URL, json=payload, timeout=5)
            resp.raise_for_status()
        except requests.ConnectionError:
            return False, "UKey 服务未运行，请确认 UTCDaemon 已启动"
        except requests.Timeout:
            return False, "UKey 服务连接超时，请检查 UTCDaemon 状态"
        except requests.RequestException as e:
            return False, f"UKey 服务异常: {e}"
        
        # Step 2: 解析响应，判断 UKey 是否插入
        try:
            content = resp.content
            if content.startswith(b'\xef\xbb\xbf'):
                content = content[3:]
            result = json.loads(content.decode('utf-8'))
            code = result.get('code', '')
            error_msg = result.get('errormsg', '')
            
            if code == '0':
                cert_list = result.get('result', [])
                if cert_list and len(cert_list) > 0:
                    cert = cert_list[0]
                    subject = cert.get('SubjectName', '')
                    not_before = cert.get('NotBefore', '')
                    not_after = cert.get('NotAfter', '')
                    detail = "UKey 已插入，证书可用"
                    if subject:
                        cn = subject.split(',')[0].strip()
                        detail = f"UKey 可用 ({cn})"
                    if not_before and not_after:
                        detail += f" 有效期至 {not_after}"
                    return True, detail
                else:
                    return False, "UKey 已插入但证书列表为空"
            else:
                if not error_msg:
                    error_msg = f"错误码 {code}"
                return False, f"UKey 不可用: {error_msg}"
        except Exception as e:
            return False, f"UKey 响应解析失败: {e}"


class ECPUKeyLogin:
    """国网 ECP UKey 登录"""
    
    LOGIN_PAGE_URL = "https://ecp.sgcc.com.cn/isc/newlogin.html"
    SIGNIN_URL = "https://ecp.sgcc.com.cn/isc/newsignin.html"
    
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update({
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        })
        
        self.encryptor = SecurityEncryptor()
        self.ukey_client = UKeyClient()
        
        self.jsessionid: Optional[str] = None
        self.ran: Optional[str] = None
        self.webside_sid: Optional[str] = None
    
    def step1_get_cookies(self) -> Tuple[str, str]:
        """
        步骤 1: 访问登录页获取 JSESSIONID 和 ran
        
        :return: (JSESSIONID, ran)
        """
        print("步骤 1: 访问登录页获取 Cookie...")
        
        try:
            resp = self.session.get(self.LOGIN_PAGE_URL, timeout=10)
            resp.raise_for_status()
            
            # 从 Set-Cookie 中提取
            cookies = resp.cookies
            self.jsessionid = cookies.get('JSESSIONID', '')
            self.ran = cookies.get('ran', '')
            
            if not self.jsessionid or not self.ran:
                raise UKeyLoginError(f"未能获取必要的 Cookie: JSESSIONID={self.jsessionid}, ran={self.ran}")
            
            print(f"  ✓ JSESSIONID: {self.jsessionid}")
            print(f"  ✓ ran: {self.ran}")
            
            return self.jsessionid, self.ran
            
        except requests.RequestException as e:
            raise UKeyLoginError(f"访问登录页失败: {e}")
    
    def step2_verify_pin(self, pin: str, pro_id: Optional[str] = None) -> str:
        """
        步骤 2: 调用本地 UKey 服务验证 PIN
        
        :param pin: PIN 码（明文）
        :param pro_id: proID（可选，默认使用固定值）
        :return: sessionid
        """
        print("步骤 2: 验证 UKey PIN...")
        
        # PIN 码 Base64 编码
        pin_b64 = base64.b64encode(pin.encode('utf-8')).decode('ascii')
        
        # 使用固定的 proID（从你的 curl 示例中提取）
        if pro_id is None:
            pro_id = "zRr1CJD5JHv8h0WhHsCOjyRDCy1fZb91dm9CoC2Iedea3RBqO+duK6sEhWboKIIZoLYaBdqEiVRqDMfNvHP51bd+z9LWUakNMp4+mkyI1o+EL8dsGZafl+wOYGNPMgy94Q/LxhXIIPceKzwCi/LU+cWPCnIQ6tPgGVBQNWnCiM8="
        
        success, message, session_id = self.ukey_client.check_pin(pin_b64, pro_id)
        
        if not success or not session_id:
            raise UKeyLoginError(f"PIN 验证失败: {message}")
        
        print(f"  ✓ PIN 验证成功")
        print(f"  ✓ sessionid: {session_id}")
        
        return session_id
    
    def step3_get_cert_info(self, session_id: str = None, pro_id: str = None) -> Dict:
        """
        步骤 3: 获取证书信息
        
        :param session_id: 步骤 2 返回的 sessionid（可选，使用 GetCertList 时不需要）
        :param pro_id: proID（使用 GetCertList 时需要）
        :return: 证书信息字典
        """
        print("步骤 3: 获取证书信息...")
        
        # 使用 GetCertList（与浏览器实际调用一致）
        if pro_id is None:
            pro_id = "zRr1CJD5JHv8h0WhHsCOjyRDCy1fZb91dm9CoC2Iedea3RBqO+duK6sEhWboKIIZoLYaBdqEiVRqDMfNvHP51bd+z9LWUakNMp4+mkyI1o+EL8dsGZafl+wOYGNPMgy94Q/LxhXIIPceKzwCi/LU+cWPCnIQ6tPgGVBQNWnCiM8="
        
        cert_info = self.ukey_client.get_cert_list(pro_id)
        
        # 从 SubjectName 中提取 DN
        subject_name = cert_info.get('SubjectName', '')
        if not subject_name:
            raise UKeyLoginError("未能从证书中获取 SubjectName")
        
        # SubjectName 格式: CN=041@N91110111318157964Q@北京图客未来科技有限公司@00000003, OU=...
        # 提取 CN 部分作为 DN（完整的 CN 部分，不去掉字符）
        cn_part = subject_name.split(',')[0].strip()  # 取 CN 部分
        dn = cn_part  # 使用完整的 CN 部分
        
        print(f"  ✓ 证书 SubjectName: {subject_name}")
        print(f"  ✓ 提取的 DN: {dn}")
        print(f"  ✓ 证书有效期: {cert_info.get('NotBefore')} ~ {cert_info.get('NotAfter')}")
        
        cert_info['DN'] = dn
        return cert_info
    
    def step4_submit_login(
        self,
        account: str,
        password: str,
        dn: str,
        local_ip: str = ""
    ) -> str:
        """
        步骤 4: 提交登录表单
        
        :param account: 统一社会信用代码/组织机构代码
        :param password: 登录密码
        :param dn: 证书 DN
        :param local_ip: 本机 IP（可选，对应 hibO）
        :return: WEBSIDE_SID
        """
        print("步骤 4: 提交登录表单...")
        
        if not self.ran:
            raise UKeyLoginError("ran 未初始化，请先执行 step1_get_cookies")
        
        # 加密字段
        cipher = self.encryptor.security_encrypt(password)
        ip_address = self.encryptor.security_encrypt(self.ran)
        r_value = self.encryptor.security_encrypt(f"{self.ran},{local_ip}")
        
        # 构造表单数据
        form_data = {
            'ipAddress': ip_address,
            'loginType': 'ukey',
            'backUrl': '+',
            'portalErrBackUrl': '+',
            'r': r_value,
            'uKeyPin': account,
            'cipher': cipher,
            'pinNumber': '',
            'DNNumber': dn
        }
        
        # 调试输出
        print(f"  [调试] 表单数据:")
        for key, value in form_data.items():
            if key in ['cipher', 'ipAddress', 'r']:
                print(f"    {key}: {value[:80]}...")
            else:
                print(f"    {key}: {value}")
        
        # 设置请求头
        headers = {
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
            'Content-Type': 'application/x-www-form-urlencoded',
            'Origin': 'https://ecp.sgcc.com.cn',
            'Referer': self.LOGIN_PAGE_URL,
            'Upgrade-Insecure-Requests': '1',
        }
        
        # 打开日志文件
        log_file = open('web.out.txt', 'w', encoding='utf-8')
        
        try:
            # 记录请求信息
            log_file.write("=" * 80 + "\n")
            log_file.write("HTTP 请求\n")
            log_file.write("=" * 80 + "\n\n")
            log_file.write(f"POST {self.SIGNIN_URL} HTTP/1.1\n")
            log_file.write(f"Host: ecp.sgcc.com.cn\n")
            
            # 记录所有请求头
            for key, value in headers.items():
                log_file.write(f"{key}: {value}\n")
            
            # 记录 Cookie
            cookies_str = "; ".join([f"{k}={v}" for k, v in self.session.cookies.items()])
            log_file.write(f"Cookie: {cookies_str}\n")
            
            log_file.write("\n")
            
            # 记录请求体
            from urllib.parse import urlencode
            body = urlencode(form_data)
            log_file.write(f"Content-Length: {len(body)}\n\n")
            log_file.write("请求体:\n")
            log_file.write(body + "\n\n")
            
            # 记录表单数据（可读格式）
            log_file.write("表单数据（解析后）:\n")
            for key, value in form_data.items():
                log_file.write(f"  {key}: {value}\n")
            log_file.write("\n")
            
            # 发送请求
            resp = self.session.post(
                self.SIGNIN_URL,
                data=form_data,
                headers=headers,
                allow_redirects=False,  # 不自动跟随重定向
                timeout=15
            )
            
            # 记录响应信息
            log_file.write("=" * 80 + "\n")
            log_file.write("HTTP 响应\n")
            log_file.write("=" * 80 + "\n\n")
            log_file.write(f"HTTP/1.1 {resp.status_code} {resp.reason}\n")
            
            # 记录所有响应头
            for key, value in resp.headers.items():
                log_file.write(f"{key}: {value}\n")
            
            log_file.write("\n")
            
            # 记录响应体
            log_file.write("响应体:\n")
            log_file.write(resp.text)
            log_file.write("\n")
            
            log_file.close()
            print(f"  [调试] 完整请求/响应已保存到 web.out.txt")
            
            # 调试输出
            print(f"  [调试] 响应状态码: {resp.status_code}")
            print(f"  [调试] 响应头: {dict(resp.headers)}")
            if resp.status_code == 200:
                print(f"  [调试] 响应内容（前 500 字符）: {resp.text[:500]}")
            
            # 检查响应状态
            if resp.status_code not in [200, 302, 303]:
                raise UKeyLoginError(f"登录请求失败，状态码: {resp.status_code}")
            
            # 如果是 200，可能是登录失败，检查页面内容
            if resp.status_code == 200:
                # 保存响应内容用于调试
                with open('login_response_debug.html', 'w', encoding='utf-8') as f:
                    f.write(resp.text)
                print(f"  [调试] 响应已保存到 login_response_debug.html")
                
                # 检查是否有错误提示
                if 'error' in resp.text.lower() or '错误' in resp.text or '失败' in resp.text:
                    # 尝试提取错误信息
                    import re
                    error_pattern = r'layer\.alert\([\'"]([^\'"]+)[\'"]'
                    match = re.search(error_pattern, resp.text)
                    if match:
                        error_msg = match.group(1)
                        raise UKeyLoginError(f"登录失败：{error_msg}")
                    raise UKeyLoginError(f"登录失败：页面返回错误信息")
                # 如果没有明显错误，可能是需要其他处理
                print(f"  ⚠ 状态码 200，可能需要检查响应内容")
            
            # 从 Set-Cookie 中提取 WEBSIDE_SID
            cookies = resp.cookies
            self.webside_sid = cookies.get('WEBSIDE_SID', '')
            
            if not self.webside_sid:
                # 尝试从响应头中查找
                for cookie in resp.headers.get('Set-Cookie', '').split(';'):
                    if 'WEBSIDE_SID=' in cookie:
                        self.webside_sid = cookie.split('WEBSIDE_SID=')[1].split(';')[0]
                        break
            
            if not self.webside_sid and resp.status_code in [302, 303]:
                raise UKeyLoginError("登录失败：未获取到 WEBSIDE_SID")
            
            # 检查重定向位置
            location = resp.headers.get('Location', '')
            if location:
                print(f"  ✓ 登录成功")
                print(f"  ✓ WEBSIDE_SID: {self.webside_sid}")
                print(f"  ✓ 重定向到: {location}")
            elif self.webside_sid:
                print(f"  ✓ 获取到 WEBSIDE_SID: {self.webside_sid}")
            
            return self.webside_sid
            
        except requests.RequestException as e:
            raise UKeyLoginError(f"提交登录表单失败: {e}")
    
    def login(
        self,
        account: str,
        password: str,
        pin: str,
        pro_id: Optional[str] = None,
        local_ip: str = ""
    ) -> Dict[str, str]:
        """
        完整登录流程
        
        :param account: 统一社会信用代码/组织机构代码
        :param password: 登录密码
        :param pin: UKey PIN 码
        :param pro_id: proID（可选）
        :param local_ip: 本机 IP（可选）
        :return: 登录结果字典
        """
        print("=" * 60)
        print("国网 ECP UKey 登录")
        print("=" * 60)
        
        try:
            # 步骤 1: 获取 Cookie
            self.step1_get_cookies()
            
            # 步骤 2: 验证 PIN
            session_id = self.step2_verify_pin(pin, pro_id)
            
            # 步骤 3: 获取证书信息
            cert_info = self.step3_get_cert_info(session_id, pro_id)
            dn = cert_info.get('DN', '')
            
            # 步骤 4: 提交登录
            webside_sid = self.step4_submit_login(account, password, dn, local_ip)
            
            print("=" * 60)
            print("✓ 登录完成")
            print("=" * 60)
            
            return {
                'success': True,
                'JSESSIONID': self.jsessionid,
                'WEBSIDE_SID': webside_sid,
                'ran': self.ran,
                'DN': dn
            }
            
        except UKeyLoginError as e:
            print(f"\n✗ 登录失败: {e}")
            return {
                'success': False,
                'error': str(e)
            }


def main():
    """测试入口"""
    # 从 config.toml 读取配置
    import tomlkit
    config_path = Path(__file__).parent / 'config.toml'
    cfg = {}
    if config_path.exists():
        try:
            cfg = tomlkit.parse(config_path.read_text(encoding='utf-8'))
            print(f"✓ 已加载配置文件: {config_path}\n")
        except Exception as e:
            print(f"⚠ 配置文件读取失败: {e}\n")

    account = cfg.get('account', {}).get('ecp_username', '')
    password = cfg.get('account', {}).get('ecp_password', '')
    pin = cfg.get('account', {}).get('ukey_pin', '')
    pro_id = os.getenv('ECP_PRO_ID')  # 可选
    local_ip = os.getenv('ECP_LOCAL_IP', '')  # 可选

    if not account or not password or not pin:
        print("错误: 请在 config.toml 中配置账号信息")
        print("\nconfig.toml 示例:")
        print('  [account]')
        print('  ecp_username = "91110111318157964Q"')
        print('  ecp_password = "your_password"')
        print('  ukey_pin = "370240"')
        return
    
    # 执行登录
    client = ECPUKeyLogin()
    result = client.login(account, password, pin, pro_id, local_ip)
    
    if result['success']:
        print("\n登录信息:")
        print(f"  JSESSIONID: {result['JSESSIONID']}")
        print(f"  WEBSIDE_SID: {result['WEBSIDE_SID']}")
        print(f"  ran: {result['ran']}")
        print(f"  DN: {result['DN']}")
    else:
        print(f"\n登录失败: {result['error']}")


if __name__ == '__main__':
    main()
