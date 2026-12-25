"""Docker 生产部署配套加固单元测试。

覆盖项：
1. PostgreSQL / MySQL / SQLite 连接池参数（DB_ENGINE_OPTIONS）与 DATABASE_URL 覆盖；
2. 客户端安装包下载 X-Accel-Redirect 可选开关（默认关闭走 send_file，开启后返回内部重定向头）；
3. 单点爬虫开关 ENABLE_SCRAPER 与文件互斥锁；
4. /health 健康检查探针；
5. 公网模式安全封口（/api/unzip/tasks/*/raw 等返回 410）与公告全量打包下载开关/体积保护；
6. 运营平台查址环境变量别名（OPS_RESOLVE_URL / OPS_INTERNAL_TOKEN）。
"""

import hashlib
import io
import importlib
import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _write_minimal_config(tmp_path: Path, db_uri: str) -> Path:
    cfg_file = tmp_path / 'config.toml'
    cfg_file.write_text(
        f"""
[flask]
secret_key = "unit-test-secret"
debug = false

[default_admin]
username = "admin"
name = "测试管理员"
email = "admin@test.local"
password = "TestAdminPassword123"

[database]
uri = "{db_uri}"

[scraper]
download_dir = "{(tmp_path / 'downloads').as_posix()}"
base_url = "https://ecp.sgcc.com.cn/ecp2.0/ecpwcmcore/"
page_size = 20
initial_start_date = "2026-01-01"
request_interval = 0.5

[logging]
dir = "{(tmp_path / 'logs').as_posix()}"
level = "WARNING"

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
    return cfg_file


@pytest.fixture()
def hardened_app(tmp_path, monkeypatch):
    db_file = tmp_path / 'hardened.db'
    pkg_dir = tmp_path / 'client_packages'
    pkg_dir.mkdir(parents=True, exist_ok=True)
    cfg_file = _write_minimal_config(tmp_path, f'sqlite:///{db_file.as_posix()}')

    monkeypatch.setenv('BIDVOLT_CONFIG_PATH', str(cfg_file))
    monkeypatch.setenv('CLIENT_PACKAGES_DIR', str(pkg_dir))
    monkeypatch.setenv('PORTAL_PUBLIC_MODE', '1')
    monkeypatch.setenv('ENABLE_SCRAPER', '0')
    monkeypatch.delenv('DATABASE_URL', raising=False)
    monkeypatch.delenv('USE_NGINX_X_ACCEL', raising=False)

    import app.config as app_config_mod
    importlib.reload(app_config_mod)

    from app import create_app, db
    from app.models import ClientVersion, Notice

    flask_app = create_app(
        test_config={
            'TESTING': True,
            'SQLALCHEMY_DATABASE_URI': f'sqlite:///{db_file.as_posix()}',
            'CLIENT_PACKAGES_DIR': str(pkg_dir),
            'PORTAL_PUBLIC_MODE': True,
            'ENABLE_SCRAPER': False,
        }
    )

    installer = pkg_dir / 'BidCopilot_Setup_1.1.1.exe'
    payload = b'MOCK-BIDCOPILOT-INSTALLER-PAYLOAD-1.1.1' * 64
    installer.write_bytes(payload)
    file_hash = hashlib.sha256(payload).hexdigest()

    notice_dir = tmp_path / 'downloads' / 'notice_9001'
    notice_dir.mkdir(parents=True, exist_ok=True)
    (notice_dir / 'tender_spec.txt').write_bytes(b'A' * 4096)

    with flask_app.app_context():
        db.session.add(ClientVersion(
            version='1.1.1',
            file_path=str(installer),
            file_size=len(payload),
            file_hash=file_hash,
            release_notes='测试版 1.1.1',
            is_mandatory=False,
            is_published=True,
        ))
        db.session.add(Notice(
            notice_id=9001,
            project_code='SGCC-TEST-9001',
            project_name='国网测试招标公告',
            notice_type=1,
            notice_type_name='招标公告',
            doc_type='doci-bid',
            purchase_type='物资',
            file_path=str(notice_dir),
        ))
        db.session.commit()

    yield flask_app, pkg_dir, payload, file_hash


def test_db_engine_options_for_postgresql_mysql_and_sqlite(tmp_path, monkeypatch):
    """验证 PostgreSQL、MySQL 与 SQLite 连接池参数构造正确。"""
    cfg_file = _write_minimal_config(tmp_path, 'sqlite:///:memory:')
    monkeypatch.setenv('BIDVOLT_CONFIG_PATH', str(cfg_file))
    from app.config import build_db_engine_options

    for pg_uri in (
        'postgresql://portal:pass@127.0.0.1:5432/bidvolt_portal',
        'postgresql+psycopg://portal:pass@127.0.0.1:5432/bidvolt_portal',
        'postgresql+psycopg2://portal:pass@127.0.0.1:5432/bidvolt_portal',
        'postgres://portal:pass@127.0.0.1:5432/bidvolt_portal',
    ):
        opts = build_db_engine_options(
            pg_uri,
            db_cfg={'pool_size': 12, 'max_overflow': 24, 'pool_recycle': 900},
            env={},
        )
        assert opts['pool_pre_ping'] is True
        assert opts['pool_size'] == 12
        assert opts['max_overflow'] == 24
        assert opts['pool_recycle'] == 900

    env_override = build_db_engine_options(
        'postgresql+psycopg://u:p@pg:5432/db',
        db_cfg={'pool_size': 5},
        env={'DB_POOL_SIZE': '8', 'DB_MAX_OVERFLOW': '16', 'DB_POOL_RECYCLE': '1200'},
    )
    assert env_override == {
        'pool_pre_ping': True,
        'pool_size': 8,
        'max_overflow': 16,
        'pool_recycle': 1200,
    }

    mysql_opts = build_db_engine_options('mysql+pymysql://u:p@127.0.0.1:3306/db', env={})
    assert mysql_opts['pool_pre_ping'] is True
    assert mysql_opts['pool_size'] == 10
    assert mysql_opts['max_overflow'] == 20
    assert mysql_opts['pool_recycle'] == 1800

    sqlite_opts = build_db_engine_options('sqlite:////data/db/app.db', env={})
    assert sqlite_opts == {'connect_args': {'timeout': 30.0}}

    mem_opts = build_db_engine_options('sqlite:///:memory:', env={})
    assert mem_opts == {}


def test_database_url_and_ops_env_aliases(tmp_path, monkeypatch):
    """验证 DATABASE_URL、OPS_RESOLVE_URL、OPS_INTERNAL_TOKEN、OPS_RECORDS_API_BASE 生效。"""
    cfg_file = _write_minimal_config(tmp_path, 'sqlite:///unused.db')
    monkeypatch.setenv('BIDVOLT_CONFIG_PATH', str(cfg_file))
    monkeypatch.setenv('DATABASE_URL', 'postgres://portal:secret@pg-host:5432/portal_db')
    monkeypatch.setenv('OPS_RESOLVE_URL', 'http://host.docker.internal:8000/internal/v1/workstations/resolve-by-account')
    monkeypatch.setenv('OPS_INTERNAL_TOKEN', 'placeholder-ops-token')
    monkeypatch.setenv('OPS_RECORDS_API_BASE', 'http://host.docker.internal:8000/internal/v1/')
    monkeypatch.delenv('OPS_RESOLVE_BASE_URL', raising=False)
    monkeypatch.delenv('OPS_RESOLVE_TOKEN', raising=False)

    import app.config as app_config_mod
    importlib.reload(app_config_mod)

    assert app_config_mod.DB_URI == 'postgresql://portal:secret@pg-host:5432/portal_db'
    assert app_config_mod.DB_IS_POSTGRES is True
    assert app_config_mod.DB_IS_MYSQL is False
    assert app_config_mod.DB_ENGINE_OPTIONS['pool_pre_ping'] is True
    assert app_config_mod.PORTAL_CONFIG['ops_resolve_base_url'] == 'http://host.docker.internal:8000'
    assert app_config_mod.PORTAL_CONFIG['ops_resolve_token'] == 'placeholder-ops-token'
    assert app_config_mod.PORTAL_CONFIG['ops_records_api_base'] == 'http://host.docker.internal:8000/internal/v1'


def test_health_endpoint_and_public_security_blocks(hardened_app):
    """验证 /health 探针与公网高危入口 410 封堵。"""
    flask_app, _, _, _ = hardened_app
    client = flask_app.test_client()

    r_health = client.get('/health')
    assert r_health.status_code == 200
    assert r_health.headers.get('Cache-Control') == 'no-store'
    hdata = r_health.get_json()
    assert hdata['status'] == 'ok'
    assert hdata['database'] == 'ok'
    assert hdata['scraper_enabled'] is False

    # 公网模式强制封堵旧上传/解压原文/回传入口
    assert client.get('/api/unzip/tasks/1/raw').status_code == 410
    assert client.post('/api/unzip/upload').status_code == 410
    assert client.post('/api/bid-download/tasks/callback').status_code == 410
    assert client.post('/parse/upload').status_code == 410
    assert client.post('/api/parse/upload/init').status_code == 410
    assert client.post('/api/parse/from-unzip/1').status_code == 410


def test_client_download_x_accel_redirect_toggle(hardened_app):
    """验证客户端安装包下载在关闭/开启 USE_NGINX_X_ACCEL 时的双模式行为。"""
    flask_app, pkg_dir, payload, file_hash = hardened_app
    client = flask_app.test_client()

    # 模式 1：默认关闭（兼容本地 8080 直跑）-> 直接返回安装包内容
    flask_app.config['USE_NGINX_X_ACCEL'] = False
    r_direct = client.get('/api/client/download/1.1.1')
    assert r_direct.status_code == 200
    assert 'X-Accel-Redirect' not in r_direct.headers
    assert hashlib.sha256(r_direct.data).hexdigest() == file_hash
    assert r_direct.data == payload
    assert 'BidCopilot_Setup_1.1.1.exe' in r_direct.headers['Content-Disposition']
    r_direct.close()

    # 模式 2：开启 USE_NGINX_X_ACCEL=True -> 返回 Nginx 内部转发头，响应体为空
    flask_app.config['USE_NGINX_X_ACCEL'] = True
    flask_app.config['NGINX_X_ACCEL_PREFIX'] = '/_internal_client_packages'
    r_accel = client.get('/api/client/download/1.1.1')
    assert r_accel.status_code == 200
    assert r_accel.data == b''
    assert 'BidCopilot_Setup_1.1.1.exe' in r_accel.headers['Content-Disposition']
    assert r_accel.headers['X-Accel-Redirect'] == '/_internal_client_packages/BidCopilot_Setup_1.1.1.exe'
    assert r_accel.headers['Cache-Control'] == 'no-store'
    assert f'"{file_hash}"' == r_accel.headers.get('ETag')

    # 模式 3：模拟数据库从 Windows 迁移到 Linux 容器（原路径失效但 CLIENT_PACKAGES_DIR 存在同名包）
    from app import db
    from app.models import ClientVersion
    with flask_app.app_context():
        v = ClientVersion.query.filter_by(version='1.1.1').first()
        v.file_path = r'C:\nonexistent\legacy\BidCopilot_Setup_1.1.1.exe'
        db.session.commit()

    r_migrated = client.get('/api/client/download/1.1.1')
    assert r_migrated.status_code == 200
    assert r_migrated.headers['X-Accel-Redirect'] == '/_internal_client_packages/BidCopilot_Setup_1.1.1.exe'

    # 验证 /api/portal/config 与 /api/client/check-update 带 no-store 且返回 1.1.1
    r_cfg = client.get('/api/portal/config')
    assert r_cfg.status_code == 200
    assert r_cfg.headers.get('Cache-Control') == 'no-store'
    assert r_cfg.get_json()['latest_client']['version'] == '1.1.1'
    assert r_cfg.get_json()['latest_client']['file_available'] is True

    r_chk = client.get('/api/client/check-update?current_version=0.0.0')
    assert r_chk.status_code == 200
    assert r_chk.headers.get('Cache-Control') == 'no-store'
    assert r_chk.get_json()['available'] is True
    assert r_chk.get_json()['version'] == '1.1.1'
    assert r_chk.get_json()['file_available'] is True
    assert r_chk.get_json()['download_url'] == '/api/client/download/1.1.1'
    assert client.get('/api/client/check-update?current_version=1.1.1').get_json() == {'available': False}


def test_about_installer_link_with_and_without_published_release(hardened_app):
    from app import db
    from app.models import ClientVersion

    app, _, _, _ = hardened_app
    client = app.test_client()
    with app.app_context():
        release = ClientVersion.query.one()
        release.version = '1.2.3'
        db.session.commit()
        published = client.get('/about').get_data(as_text=True)
        assert '/api/client/check-update?current_version=0.0.0' in published
        assert 'href="/api/client/download/1.2.3"' in published
        assert 'download="BidCopilot_Setup_1.2.3.exe"' in published
        release.is_published = False
        db.session.commit()
        fallback = client.get('/about').get_data(as_text=True)
        assert 'href="/api/client/download/1.1.1"' in fallback
        assert 'download="BidCopilot_Setup_1.1.1.exe"' in fallback
        assert client.get('/api/client/download/1.2.3').status_code == 404


def test_admin_upload_rename_publish_and_revoke_installer(hardened_app):
    app, pkg_dir, _, _ = hardened_app
    client = app.test_client()
    auth = client.post('/api/portal/login', json={'username': 'admin', 'password': 'TestAdminPassword123'})
    assert auth.status_code == 200
    base = '/api/admin/client-versions'
    upload = client.post(base, data={'version': '1.2.3', 'file': (io.BytesIO(b'mock exe'), 'sample.exe')})
    assert upload.status_code == 200
    entry = f"{base}/{upload.get_json()['id']}"
    assert (pkg_dir / 'BidCopilot_Setup_1.2.3.exe').is_file()
    assert client.put(entry, json={'version': '1.2.4'}).status_code == 200
    assert (pkg_dir / 'BidCopilot_Setup_1.2.4.exe').is_file()
    assert client.get('/api/client/download/1.2.4').status_code == 404
    assert client.post(entry + '/publish').status_code == 200
    latest = client.get('/api/client/check-update?current_version=1.1.1').get_json()
    assert latest['version'] == '1.2.4'
    assert latest['download_url'] == '/api/client/download/1.2.4'
    with client.get(latest['download_url']) as download:
        assert download.data == b'mock exe'
        assert 'BidCopilot_Setup_1.2.4.exe' in download.headers['Content-Disposition']
    assert client.post(entry + '/revoke').status_code == 200
    assert client.get(latest['download_url']).status_code == 404


def test_portal_config_reflects_notice_download_all(hardened_app):
    """运行时切换打包开关，配置接口只改变对应的布尔字段。"""
    flask_app, _, _, _ = hardened_app
    client = flask_app.test_client()

    def read_config(allowed):
        flask_app.config['ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL'] = allowed
        response = client.get('/api/portal/config')
        assert response.status_code == 200
        assert response.headers['Cache-Control'] == 'no-store'
        config = response.get_json()
        assert config.pop('allow_public_notice_download_all') is allowed
        return config

    original_fields = read_config(False)
    assert {
        'workbench_default_url', 'ops_auth_mode', 'ops_auth_url',
        'ukey_daemon_url', 'onlyoffice_configured', 'latest_client',
    } <= original_fields.keys()
    assert read_config(True) == original_fields


def test_notice_download_all_public_guard(hardened_app):
    """验证 /api/notices/<id>/files/download_all 的公网开关保护。"""
    flask_app, _, _, _ = hardened_app
    client = flask_app.test_client()

    flask_app.config['ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL'] = False
    r_blocked = client.get('/api/notices/9001/files/download_all')
    assert r_blocked.status_code == 410
    assert r_blocked.headers['Cache-Control'] == 'no-store'
    assert r_blocked.get_json()['code'] == 'PUBLIC_DOWNLOAD_ALL_DISABLED'

    flask_app.config['ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL'] = True
    r_ok = client.get('/api/notices/9001/files/download_all')
    assert r_ok.status_code == 200
    assert r_ok.mimetype == 'application/zip'


def test_scraper_single_instance_toggle_and_lock(tmp_path, monkeypatch):
    """验证单点爬虫开关 ENABLE_SCRAPER 与互斥文件锁。"""
    from scraper import scheduler as sched_mod

    assert sched_mod.is_scraper_enabled({'ENABLE_SCRAPER': '0'}) is False
    assert sched_mod.is_scraper_enabled({'ENABLE_SCRAPER': 'false'}) is False
    assert sched_mod.is_scraper_enabled({'ENABLE_SCRAPER': 'off'}) is False
    assert sched_mod.is_scraper_enabled({'ENABLE_SCRAPER': '1'}) is True
    assert sched_mod.is_scraper_enabled({'ENABLE_SCRAPER': 'true'}) is True
    assert sched_mod.is_scraper_enabled({}) is True

    # ENABLE_SCRAPER=0 时调用 main() 应直接退出而不触发抓取
    called = []
    monkeypatch.setenv('ENABLE_SCRAPER', '0')
    monkeypatch.setattr(sys, 'argv', ['scheduler.py'])
    monkeypatch.setattr(sched_mod, 'run_scrape_job', lambda *a, **kw: called.append(True))
    sched_mod.main()
    assert called == []

    # 文件锁：同一路径不可重复并发获取
    lock_file = tmp_path / 'ecp_scraper.lock'
    with sched_mod.acquire_scraper_lock(str(lock_file)):
        with pytest.raises(RuntimeError, match='持有锁'):
            with sched_mod.acquire_scraper_lock(str(lock_file)):
                pass


def test_seed_client_version_script_idempotent(hardened_app, monkeypatch):
    """验证 deploy/docker/scripts/seed_client_version.py 幂等注册、更新与摘要校验。"""
    import importlib.util

    flask_app, pkg_dir, _, _ = hardened_app
    script_path = BACKEND_DIR.parent / 'deploy' / 'docker' / 'scripts' / 'seed_client_version.py'
    spec = importlib.util.spec_from_file_location('seed_client_version', script_path)
    seed_mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(seed_mod)

    monkeypatch.delenv('CLIENT_PACKAGE_SHA256', raising=False)
    monkeypatch.setenv('CLIENT_PACKAGES_DIR', str(pkg_dir))
    defaults = seed_mod._parse_args([])
    assert defaults.version == '1.1.1'
    assert Path(defaults.file) == pkg_dir / 'BidCopilot_Setup_1.1.1.exe'
    new_pkg = pkg_dir / 'BidCopilot_Setup_1.1.2.exe'
    new_bytes = b'BIDCOPILOT-1.1.2-HOT-UPDATE' * 32
    new_pkg.write_bytes(new_bytes)
    new_sha = hashlib.sha256(new_bytes).hexdigest()

    # 1. 首次创建
    r1 = seed_mod.seed_client_version(
        version='1.1.2',
        file_path=new_pkg,
        expected_sha256=new_sha,
        release_notes='热更新 1.1.2',
        flask_app=flask_app,
    )
    assert r1['ok'] is True
    assert r1['action'] == 'created'
    assert r1['file_hash'] == new_sha

    # 2. 重复执行完全幂等
    r2 = seed_mod.seed_client_version(
        version='1.1.2',
        file_path=new_pkg,
        expected_sha256=new_sha,
        release_notes='热更新 1.1.2',
        flask_app=flask_app,
    )
    assert r2['action'] == 'unchanged'
    assert r2['id'] == r1['id']

    # 3. 摘要不匹配直接拒绝
    with pytest.raises(ValueError, match='SHA-256 校验失败'):
        seed_mod.seed_client_version(
            version='1.1.2',
            file_path=new_pkg,
            expected_sha256='0' * 64,
            flask_app=flask_app,
        )

    # 4. 发布流程可直接使用同目录摘要或环境变量，未指定时实时计算。
    kwargs = dict(version='1.1.2', file_path=new_pkg, flask_app=flask_app)
    assert seed_mod.seed_client_version(**kwargs)['file_hash'] == new_sha
    sidecar = new_pkg.with_suffix('.exe.sha256')
    sidecar.write_text('0' * 64, encoding='utf-8')
    with pytest.raises(ValueError, match='SHA-256 校验失败'):
        seed_mod.seed_client_version(**kwargs)
    monkeypatch.setenv('CLIENT_PACKAGE_SHA256', new_sha)
    assert seed_mod.seed_client_version(**kwargs)['action'] == 'unchanged'
    monkeypatch.delenv('CLIENT_PACKAGE_SHA256')
    sidecar.write_text(f'{new_sha.upper()}  {new_pkg.name}', encoding='utf-8-sig')
    assert seed_mod.seed_client_version(**kwargs)['action'] == 'unchanged'
