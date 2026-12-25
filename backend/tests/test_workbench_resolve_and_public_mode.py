"""公网模式 410 关闭旧收包/解压/解析回传口 + /api/workbench/resolve-by-account 安全代理单测。"""

from __future__ import annotations

import io
import json
import urllib.error
from unittest.mock import patch


class _DummyResp:
    status = 200

    def __init__(self, payload: dict):
        self._data = json.dumps(payload, ensure_ascii=False).encode('utf-8')

    def read(self, _n: int = -1) -> bytes:
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_public_mode_blocks_legacy_upload_and_parse_routes_with_410(public_client):
    _, client, _ = public_client

    checks = [
        ('POST', '/api/bid-download/tasks/callback', 'PUBLIC_UPLOAD_DISABLED'),
        ('POST', '/api/bid-download/tasks/callback/init', 'PUBLIC_UPLOAD_DISABLED'),
        ('POST', '/api/unzip/upload', 'PUBLIC_UNZIP_DISABLED'),
        ('GET', '/api/unzip/tasks/1/raw', 'PUBLIC_UNZIP_DISABLED'),
        ('POST', '/parse/upload', 'PUBLIC_PARSE_DISABLED'),
        ('POST', '/api/parse/upload/init', 'PUBLIC_PARSE_DISABLED'),
        ('POST', '/api/parse/from-unzip/1', 'PUBLIC_PARSE_DISABLED'),
    ]
    for method, path, expected_code in checks:
        resp = client.open(path, method=method)
        assert resp.status_code == 410, f'{method} {path} expected 410 got {resp.status_code}'
        assert resp.headers.get('Cache-Control') == 'no-store'
        assert resp.get_json()['code'] == expected_code


def test_resolve_rejects_extra_fields_and_password(public_client):
    _, client, _ = public_client

    resp = client.post(
        '/api/workbench/resolve-by-account',
        json={'username': 'alice', 'password': 'never-allowed'},
    )
    assert resp.status_code == 400
    assert resp.headers.get('Cache-Control') == 'no-store'
    assert resp.get_json()['code'] == 'INVALID_REQUEST'

    resp_empty = client.post('/api/workbench/resolve-by-account', json={'username': '   '})
    assert resp_empty.status_code == 400


def test_resolve_returns_503_when_upstream_not_configured(public_client):
    _, client, _ = public_client
    resp = client.post('/api/workbench/resolve-by-account', json={'username': 'alice'})
    assert resp.status_code == 503
    assert resp.get_json()['code'] == 'RESOLVE_UNAVAILABLE'


def test_resolve_proxies_workstations_and_handles_409_and_rate_limit(public_client):
    app, client, reset_limiter = public_client
    app.config['OPS_RESOLVE_BASE_URL'] = 'https://ops.internal.test:9000'
    app.config['OPS_RESOLVE_TOKEN'] = 'svc-test-token'
    app.config['WORKBENCH_RESOLVE_RATE_LIMIT_IP'] = 5
    app.config['WORKBENCH_RESOLVE_RATE_LIMIT_USER'] = 3

    captured = {}

    class _FakeOpener:
        def open(self, req, timeout=5.0):
            captured['url'] = req.full_url
            captured['auth'] = req.get_header('Authorization')
            captured['body'] = json.loads(req.data.decode('utf-8'))
            return _DummyResp({
                'workstations': [
                    {'name': '主工作站', 'workbench_url': 'http://192.168.10.20:8000/', 'extra': 'strip-me'},
                    {'name': '非法协议', 'workbench_url': 'javascript:alert(1)'},
                    {'name': '错误端口', 'workbench_url': 'http://box.test:not-a-port'},
                    {'name': '带凭据', 'workbench_url': 'https://user@box.test'},
                    {'name': '无效地址', 'workbench_url': 'http://[broken'},
                    {'name': {'data': 'unexpected'}, 'workbench_url': 'https://other.test'},
                ]
            })

    with patch('urllib.request.build_opener', return_value=_FakeOpener()):
        resp = client.post(
            '/api/workbench/resolve-by-account',
            json={'username': 'alice', 'company_name': '测试电力有限公司'},
        )
    assert resp.status_code == 200
    assert resp.headers.get('Cache-Control') == 'no-store'
    assert captured['url'] == 'https://ops.internal.test:9000/internal/v1/workstations/resolve-by-account'
    assert captured['auth'] == 'Bearer svc-test-token'
    assert captured['body'] == {'username': 'alice', 'company_name': '测试电力有限公司'}
    assert resp.get_json() == {
        'workstations': [{'name': '主工作站', 'workbench_url': 'http://192.168.10.20:8000'}]
    }

    # 409 ACCOUNT_AMBIGUOUS passes through without leaking company list
    class _AmbiguousOpener:
        def open(self, req, timeout=5.0):
            raise urllib.error.HTTPError(
                req.full_url,
                409,
                'Conflict',
                {},
                io.BytesIO(json.dumps({'code': 'ACCOUNT_AMBIGUOUS', 'companies': ['A', 'B']}).encode('utf-8')),
            )

    with patch('urllib.request.build_opener', return_value=_AmbiguousOpener()):
        resp_409 = client.post('/api/workbench/resolve-by-account', json={'username': 'alice'})
    assert resp_409.status_code == 409
    body_409 = resp_409.get_json()
    assert body_409['code'] == 'ACCOUNT_AMBIGUOUS'
    assert 'companies' not in body_409

    # Rate limit triggers on 4th request for same user (limit=3)
    with patch('urllib.request.build_opener', return_value=_FakeOpener()):
        assert client.post('/api/workbench/resolve-by-account', json={'username': 'alice'}).status_code == 200
        resp_429 = client.post('/api/workbench/resolve-by-account', json={'username': 'alice'})
    assert resp_429.status_code == 429
    assert resp_429.get_json()['code'] == 'RATE_LIMITED'
    assert int(resp_429.headers.get('Retry-After', '0')) >= 1
    reset_limiter()
