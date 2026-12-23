"""公网官网 → 运营平台 工作站查址代理路由（/api/workbench/resolve-by-account）。

严格遵循《公网官网与内网工作台 · 跨网跳转与静默送标技术方案》§3.1 与机主补充细则：
1. 严格字段白名单：仅允许 `username`（必填字符串）和可选 `company_name`（字符串）；
   出现任何多余字段（尤其是 `password` 等敏感字段）立即返回 400 INVALID_REQUEST；
2. 严禁读取、打印或转发密码，严禁在日志中记录请求体；
3. 按 `username` 与来源 IP 做内存滑动窗口限流，超限返回 429 RATE_LIMITED 并附带 Retry-After；
4. 携带服务凭据 `Authorization: Bearer <token>` 转发到运营平台
   `POST /internal/v1/workstations/resolve-by-account`；
5. 准确透传 200 `{workstations:[...]}`、409 `ACCOUNT_AMBIGUOUS`（不返回任何企业名单）、
   404 `WORKSTATION_UNAVAILABLE`、429 `RATE_LIMITED`、503 `RESOLVE_UNAVAILABLE`；
6. 所有响应加 `Cache-Control: no-store`。
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from urllib.parse import urlparse

from flask import Blueprint, current_app, jsonify, make_response, request

from app.config import PORTAL_CONFIG

logger = logging.getLogger(__name__)

bp = Blueprint('workbench_resolve', __name__)

_ALLOWED_FIELDS = frozenset({'username', 'company_name'})


class _SlidingWindowLimiter:
    """进程内线程安全滑动窗口限流器。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}

    def check_and_record(self, key: str, limit: int, window_sec: float) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - window_sec
        with self._lock:
            dq = self._buckets.get(key)
            if dq is None:
                dq = deque()
                self._buckets[key] = dq
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= limit:
                retry_after = max(1, int(window_sec - (now - dq[0])) + 1)
                return False, retry_after
            dq.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


_limiter = _SlidingWindowLimiter()


def reset_resolve_rate_limiter() -> None:
    """仅供单元测试重置限流窗口。"""
    _limiter.reset()


def _no_store_json(payload: dict, status: int, extra_headers: dict[str, str] | None = None):
    resp = make_response(jsonify(payload), status)
    resp.headers['Cache-Control'] = 'no-store'
    resp.headers['Pragma'] = 'no-cache'
    if extra_headers:
        for k, v in extra_headers.items():
            resp.headers[k] = v
    return resp


def _sanitize_workstations(raw_list) -> list[dict[str, str]]:
    """仅保留必要名称和合法 http(s) origin 地址，过滤任何多余字段。"""
    if not isinstance(raw_list, list):
        return []
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        name = str(item.get('name') or '').strip()
        raw_url = str(item.get('workbench_url') or '').strip()
        if not raw_url:
            continue
        parsed = urlparse(raw_url)
        if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password:
            continue
        if parsed.path not in ('', '/') or parsed.query or parsed.fragment:
            continue
        port = parsed.port
        default_port = 80 if parsed.scheme == 'http' else 443
        host = parsed.hostname.lower()
        norm_url = f'{parsed.scheme}://{host}:{port}' if (port and port != default_port) else f'{parsed.scheme}://{host}'
        if norm_url in seen:
            continue
        seen.add(norm_url)
        out.append({
            'name': name or host,
            'workbench_url': norm_url,
        })
    return out


def _client_ip() -> str:
    # 仅在显式配置受信代理时读 X-Forwarded-For；默认采信 remote_addr 防伪造
    if os.environ.get('PORTAL_TRUST_PROXY', '').strip().lower() in ('1', 'true', 'yes'):
        xff = (request.headers.get('X-Forwarded-For') or '').split(',')[0].strip()
        if xff:
            return xff
    return (request.remote_addr or '127.0.0.1').strip()


@bp.route('/api/workbench/resolve-by-account', methods=['POST'])
def api_resolve_workstation_by_account():
    # 严格要求 JSON 对象正文，禁止表单提交或非对象结构
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _no_store_json({'code': 'INVALID_REQUEST', 'message': '非法请求参数'}, 400)

    # 严格字段白名单：仅允许 username 与可选 company_name；含 password 等多余字段立即 400
    extra_keys = set(data.keys()) - _ALLOWED_FIELDS
    if extra_keys:
        return _no_store_json({'code': 'INVALID_REQUEST', 'message': '非法请求参数'}, 400)

    raw_username = data.get('username')
    if not isinstance(raw_username, str):
        return _no_store_json({'code': 'INVALID_REQUEST', 'message': '请输入有效的账号'}, 400)
    username = raw_username.strip()
    if not username or len(username) > 128:
        return _no_store_json({'code': 'INVALID_REQUEST', 'message': '请输入有效的账号'}, 400)

    company_name = ''
    if 'company_name' in data and data['company_name'] is not None:
        if not isinstance(data['company_name'], str):
            return _no_store_json({'code': 'INVALID_REQUEST', 'message': '企业名称格式无效'}, 400)
        company_name = data['company_name'].strip()
        if len(company_name) > 200:
            return _no_store_json({'code': 'INVALID_REQUEST', 'message': '企业名称过长'}, 400)

    # 按来源 IP 与账号做双维度内存滑动窗口限流
    window_sec = float(
        current_app.config.get('WORKBENCH_RESOLVE_RATE_WINDOW_SEC')
        or os.environ.get('WORKBENCH_RESOLVE_RATE_WINDOW_SEC')
        or 60
    )
    ip_limit = int(
        current_app.config.get('WORKBENCH_RESOLVE_RATE_LIMIT_IP')
        or os.environ.get('WORKBENCH_RESOLVE_RATE_LIMIT_IP')
        or 30
    )
    user_limit = int(
        current_app.config.get('WORKBENCH_RESOLVE_RATE_LIMIT_USER')
        or os.environ.get('WORKBENCH_RESOLVE_RATE_LIMIT_USER')
        or 15
    )

    ip = _client_ip()
    ok_ip, retry_ip = _limiter.check_and_record(f'ip:{ip}', ip_limit, window_sec)
    if not ok_ip:
        return _no_store_json(
            {'code': 'RATE_LIMITED', 'message': '查询过于频繁，请稍后再试'},
            429,
            {'Retry-After': str(retry_ip)},
        )

    ok_user, retry_user = _limiter.check_and_record(f'user:{username.lower()}', user_limit, window_sec)
    if not ok_user:
        return _no_store_json(
            {'code': 'RATE_LIMITED', 'message': '查询过于频繁，请稍后再试'},
            429,
            {'Retry-After': str(retry_user)},
        )

    raw_upstream_base = (
        str(current_app.config.get('OPS_RESOLVE_BASE_URL') or '').strip()
        or str(current_app.config.get('OPS_RESOLVE_URL') or '').strip()
        or os.environ.get('OPS_RESOLVE_BASE_URL', '').strip()
        or os.environ.get('OPS_RESOLVE_URL', '').strip()
        or PORTAL_CONFIG.get('ops_resolve_base_url', '').strip()
    ).rstrip('/')
    _resolve_suffix = '/internal/v1/workstations/resolve-by-account'
    upstream_base = (
        raw_upstream_base[:-len(_resolve_suffix)].rstrip('/')
        if raw_upstream_base.endswith(_resolve_suffix)
        else raw_upstream_base
    )
    upstream_token = (
        str(current_app.config.get('OPS_RESOLVE_TOKEN') or '').strip()
        or str(current_app.config.get('OPS_INTERNAL_TOKEN') or '').strip()
        or os.environ.get('OPS_RESOLVE_TOKEN', '').strip()
        or os.environ.get('OPS_INTERNAL_TOKEN', '').strip()
        or PORTAL_CONFIG.get('ops_resolve_token', '').strip()
    )
    timeout_sec = float(PORTAL_CONFIG.get('ops_resolve_timeout') or 5.0)

    if not upstream_base:
        return _no_store_json(
            {'code': 'RESOLVE_UNAVAILABLE', 'message': '企业工作站查址服务暂不可用，请稍后再试'},
            503,
        )

    forward_payload: dict[str, str] = {'username': username}
    if company_name:
        forward_payload['company_name'] = company_name

    target_url = f'{upstream_base}/internal/v1/workstations/resolve-by-account'
    headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
    }
    if upstream_token:
        headers['Authorization'] = f'Bearer {upstream_token}'

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(
        target_url,
        data=json.dumps(forward_payload, ensure_ascii=False).encode('utf-8'),
        headers=headers,
        method='POST',
    )

    try:
        with opener.open(req, timeout=timeout_sec) as resp:
            raw_body = resp.read(512 * 1024)
            parsed = json.loads(raw_body.decode('utf-8')) if raw_body else {}
            workstations = _sanitize_workstations(parsed.get('workstations') if isinstance(parsed, dict) else [])
            if not workstations:
                return _no_store_json(
                    {
                        'code': 'WORKSTATION_UNAVAILABLE',
                        'message': '请检查账号或企业名称是否填写正确，或确认公司工作站是否在线',
                    },
                    404,
                )
            return _no_store_json({'workstations': workstations}, 200)
    except urllib.error.HTTPError as exc:
        status = int(exc.code)
        try:
            err_body = exc.read(128 * 1024)
            err_json = json.loads(err_body.decode('utf-8')) if err_body else {}
            if not isinstance(err_json, dict):
                err_json = {}
        except Exception:
            err_json = {}

        if status == 409 and err_json.get('code') == 'ACCOUNT_AMBIGUOUS':
            return _no_store_json(
                {
                    'code': 'ACCOUNT_AMBIGUOUS',
                    'message': '该账号在多家企业存在重名，请输入所在企业全称',
                },
                409,
            )
        if status == 404:
            return _no_store_json(
                {
                    'code': 'WORKSTATION_UNAVAILABLE',
                    'message': '请检查账号或企业名称是否填写正确，或确认公司工作站是否在线',
                },
                404,
            )
        if status == 429:
            retry_after = exc.headers.get('Retry-After') or '10'
            return _no_store_json(
                {'code': 'RATE_LIMITED', 'message': '查询过于频繁，请稍后再试'},
                429,
                {'Retry-After': str(retry_after)},
            )
        if status == 400:
            return _no_store_json({'code': 'INVALID_REQUEST', 'message': '非法请求参数'}, 400)
        logger.warning('上游查址服务返回异常状态码: %d', status)
        return _no_store_json(
            {'code': 'RESOLVE_UNAVAILABLE', 'message': '企业工作站查址服务暂不可用，请稍后再试'},
            503,
        )
    except Exception:
        logger.warning('调用上游工作站查址服务失败')
        return _no_store_json(
            {'code': 'RESOLVE_UNAVAILABLE', 'message': '企业工作站查址服务暂不可用，请稍后再试'},
            503,
        )
