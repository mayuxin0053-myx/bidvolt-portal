"""官网到运营平台的内部 HTTPS 客户端。仅使用服务端配置，禁止转发浏览器请求头。"""

import json
import math
import os
import ssl
import time
import urllib.error
import urllib.request
from http.client import HTTPException
from urllib.parse import urlsplit

from flask import current_app

from app.config import PORTAL_CONFIG, _normalize_resolve_base_url


class OpsUnavailable(Exception):
    """上游不可用。异常内容不得传给浏览器或写入日志。"""


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # 防止 30x 将服务凭据或客户资料带到另一台服务器。
        return None


def _setting(name, *aliases):
    for key in (name, *aliases):
        configured = current_app.config.get(key)
        if isinstance(configured, str):
            # 显式空字符串可关闭服务或清除 CA 覆盖，不能再从别名或启动配置取回。
            return configured.strip()
        value = str(configured if configured is not None else os.environ.get(key, '')).strip()
        if value:
            return value
    return str(PORTAL_CONFIG.get(name.lower()) or '').strip()


def _credentials():
    base = _normalize_resolve_base_url(
        _setting('OPS_RESOLVE_BASE_URL', 'OPS_RESOLVE_URL', 'OPS_RECORDS_API_BASE')
    )
    token = _setting('OPS_RESOLVE_TOKEN', 'OPS_INTERNAL_TOKEN')
    parsed = urlsplit(base)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None
            or parsed.query or parsed.fragment or '\\' in base or not token
            or not token.isascii() or not token.isprintable() or ' ' in token):
        raise OpsUnavailable()
    return base, token


def ops_configured() -> bool:
    try:
        _credentials()
        return True
    except (ValueError, OpsUnavailable):
        return False


def post_ops(path: str, payload: dict, *, idempotency_key: str = '') -> tuple[int, dict]:
    """仅对有幂等键的写入重试一次，重用完全相同的正文和服务端时间。"""
    base, token = _credentials()
    timeout = float(_setting('OPS_RESOLVE_TIMEOUT') or 5)
    if not math.isfinite(timeout) or timeout <= 0:
        raise OpsUnavailable()
    ca = _setting('OPS_RESOLVE_CA_BUNDLE')
    context = ssl.create_default_context(cafile=ca or None)
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        urllib.request.HTTPSHandler(context=context),
        _RejectRedirects(),
    )
    headers = {
        'Authorization': f'Bearer {token}',
        'Accept': 'application/json',
        'Content-Type': 'application/json',
    }
    if idempotency_key:
        headers['Idempotency-Key'] = idempotency_key
    body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    attempts = 2 if idempotency_key else 1
    for attempt in range(attempts):
        req = urllib.request.Request(f'{base}/internal/v1{path}', data=body, headers=headers, method='POST')
        try:
            with opener.open(req, timeout=timeout) as response:
                raw = response.read(512 * 1024 + 1)
                if len(raw) > 512 * 1024:
                    raise OpsUnavailable()
                result = json.loads(raw) if raw else {}
                if not isinstance(result, dict):
                    raise OpsUnavailable()
                return response.status, result
        except urllib.error.HTTPError as exc:
            if not 500 <= exc.code < 600 or attempt + 1 == attempts:
                raise
            exc.close()
        except (OSError, HTTPException) as exc:
            if isinstance(getattr(exc, 'reason', exc), ssl.SSLError) or attempt + 1 == attempts:
                raise OpsUnavailable() from None
        time.sleep(0.2)
    raise OpsUnavailable()
