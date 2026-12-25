"""官网公网模式测试使用临时库和隔离配置，不读取部署环境凭据。"""

import sys
from pathlib import Path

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
    for key in ('OPS_RESOLVE_BASE_URL', 'OPS_RESOLVE_URL', 'OPS_RECORDS_API_BASE',
                'OPS_RESOLVE_TOKEN', 'OPS_INTERNAL_TOKEN', 'OPS_RESOLVE_CA_BUNDLE',
                'OPS_RESOLVE_TIMEOUT'):
        monkeypatch.delenv(key, raising=False)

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
