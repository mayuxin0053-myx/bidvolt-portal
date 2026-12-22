"""公网模式 410 关闭旧收包/解压/解析回传口 + /api/workbench/resolve-by-account 安全代理单测。"""

from __future__ import annotations

import io
import json
import sys
import urllib.error
from pathlib import Path
from unittest.mock import patch

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture()
def public_client(tmp_path, monkeypatch):
    db_file = tmp_path / 'public_mode.db'
    cfg_file = tmp_path / 'config.toml'
    cfg_file.write_text(
        f"""
[flask]
secret_key = "test-public-secret"
debug = false

[default_admin]
username = "admin"
name = "测试管理员"
email = "admin@test.local"
password = "TestAdminPassword123"

[database]
uri = "sqlite:///{db_file.as_posix()}"

[scraper]
download_dir = "{(tmp_path / 'downloads').as_posix()}"
base_url = "https://ecp.sgcc.com.cn/ecp2.0/ecpwcmcore/"
page_size = 20
initial_start_date = "2026-01-01"
request_interval = 0.5
allowed_doc_types = ["doci-bid"]
allowed_purchase_types = ["物资"]

[unzip]
upload_dir = "{(tmp_path / 'unzip_uploads').as_posix()}"
extract_dir = "{(tmp_path / 'unzip_extracted').as_posix()}"
max_size_mb = 500
allowed_extensions = ["zip"]

[parser]
engine = "pymupdf"
upload_dir = "{(tmp_path / 'parse_uploads').as_posix()}"
extract_dir = "{(tmp_path / 'parse_extracted').as_posix()}"
max_size_mb = 500

[bid_download]
upload_dir = "{(tmp_path / 'downloads' / 'bid_books').as_posix()}"
allowed_extensions = ["zip"]

[chunked_upload]
chunks_dir = "{(tmp_path / 'chunked_uploads').as_posix()}"
ttl_hours = 24
cleanup_interval_minutes = 60

[logging]
dir = "{(tmp_path / 'logs').as_posix()}"
level = "WARNING"

[preview]
onlyoffice_url = ""
internal_url = ""
jwt_secret = ""
jwt_header = "Authorization"

[wecom]
enabled = false
webhook_url = ""

[llm]
default = "mock"

[llm.mock]
api_key = ""
base_url = "https://api.openai.com/v1"
model = "gpt-4o-mini"

[[scraper.menu_pages]]
menu_id = "2018032700291334"
name = "招标公告"
""".strip(),
        encoding='utf-8',
    )

    monkeypatch.setenv('BIDVOLT_CONFIG_PATH', str(cfg_file))
    monkeypatch.setenv('PORTAL_PUBLIC_MODE', '1')
    monkeypatch.delenv('OPS_RESOLVE_BASE_URL', raising=False)
    monkeypatch.delenv('OPS_RESOLVE_TOKEN', raising=False)

    for mod_name in list(sys.modules.keys()):
        if mod_name == 'app' or mod_name.startswith('app.'):
            sys.modules.pop(mod_name, None)

    from app import create_app
    from app.routes.workbench_resolve import reset_resolve_rate_limiter

    reset_resolve_rate_limiter()
    app = create_app()
    app.config['TESTING'] = True
    app.config['PORTAL_PUBLIC_MODE'] = True
    return app, app.test_client(), reset_resolve_rate_limiter


class _DummyResp:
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
    app.config['OPS_RESOLVE_BASE_URL'] = 'http://ops.internal.test:9000'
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
                ]
            })

    with patch('urllib.request.build_opener', return_value=_FakeOpener()):
        resp = client.post(
            '/api/workbench/resolve-by-account',
            json={'username': 'alice', 'company_name': '测试电力有限公司'},
        )
    assert resp.status_code == 200
    assert resp.headers.get('Cache-Control') == 'no-store'
    assert captured['url'] == 'http://ops.internal.test:9000/internal/v1/workstations/resolve-by-account'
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
