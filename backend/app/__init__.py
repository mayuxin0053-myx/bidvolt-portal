"""Flask 应用工厂"""

import logging

from flask import Flask, jsonify, redirect, request, url_for
from flask_sqlalchemy import SQLAlchemy
from flask_login import LoginManager

db = SQLAlchemy()
login_manager = LoginManager()
login_manager.login_view = 'auth.login'
login_manager.login_message = '请先登录后再访问该页面。'
logger = logging.getLogger(__name__)


@login_manager.unauthorized_handler
def handle_unauthorized():
    """API 请求返回 401 JSON，页面路由维持原 302 跳转至 /login。"""
    path = request.path or ''
    accept = request.headers.get('Accept', '')
    if path.startswith('/api/') or 'application/json' in accept:
        return jsonify({'error': '请先登录'}), 401
    return redirect(url_for('auth.login', next=request.full_path if request.query_string else request.path))


# 最近一次 create_app() 产出的实例，供 gunicorn post_fork 等钩子使用
_flask_app = None


def create_app(test_config=None):
    global _flask_app, _DB_INITIALIZED
    app = Flask(__name__)

    from app.config import (
        ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL,
        CLIENT_PACKAGES_DIR,
        CHUNKED_UPLOAD_CONFIG,
        DB_ENGINE_OPTIONS,
        DB_IS_MYSQL,
        DB_URI,
        ENABLE_SCRAPER,
        FLASK_CONFIG,
        NGINX_X_ACCEL_PREFIX,
        NOTICE_DOWNLOAD_ALL_MAX_MB,
        PORTAL_PUBLIC_MODE,
        UNZIP_CONFIG,
        USE_NGINX_X_ACCEL,
        setup_logging,
    )
    setup_logging('app')

    app.config['SECRET_KEY'] = FLASK_CONFIG['SECRET_KEY']
    app.config['DEBUG'] = FLASK_CONFIG['DEBUG']
    app.config['SQLALCHEMY_DATABASE_URI'] = DB_URI
    app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
    app.config['MAX_CONTENT_LENGTH'] = UNZIP_CONFIG['max_size_mb'] * 1024 * 1024
    app.config['PORTAL_PUBLIC_MODE'] = PORTAL_PUBLIC_MODE
    app.config['CLIENT_PACKAGES_DIR'] = CLIENT_PACKAGES_DIR
    app.config['USE_NGINX_X_ACCEL'] = USE_NGINX_X_ACCEL
    app.config['NGINX_X_ACCEL_PREFIX'] = NGINX_X_ACCEL_PREFIX
    app.config['ENABLE_SCRAPER'] = ENABLE_SCRAPER
    app.config['ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL'] = ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL
    app.config['NOTICE_DOWNLOAD_ALL_MAX_MB'] = NOTICE_DOWNLOAD_ALL_MAX_MB
    if DB_ENGINE_OPTIONS:
        app.config['SQLALCHEMY_ENGINE_OPTIONS'] = DB_ENGINE_OPTIONS
    if test_config:
        app.config.update(test_config)
        _DB_INITIALIZED = False

    # MySQL: auto-create database if not exists (only first time)
    if DB_IS_MYSQL and not _DB_INITIALIZED and not test_config:
        _ensure_mysql_database(DB_URI)

    db.init_app(app)
    login_manager.init_app(app)

    # SQLite 文件库自动启用 WAL 模式，降低 3090 单机并发读写锁冲突
    effective_uri = str(app.config.get('SQLALCHEMY_DATABASE_URI') or '')
    if effective_uri.startswith('sqlite:///') and ':memory:' not in effective_uri:
        with app.app_context():
            _configure_sqlite_wal(db.engine)

    # 分片上传服务单例（解压助手 & 下载回调共用）
    from app.services.chunked_upload import ChunkedUploader, start_cleanup_thread
    app.chunked_uploader = ChunkedUploader(
        chunks_dir=CHUNKED_UPLOAD_CONFIG['chunks_dir'],
        ttl_hours=CHUNKED_UPLOAD_CONFIG['ttl_hours'],
    )
    start_cleanup_thread(
        app.chunked_uploader,
        interval_minutes=CHUNKED_UPLOAD_CONFIG['cleanup_interval_minutes'],
    )

    from app.routes import register_blueprints
    register_blueprints(app)

    # 客户端版本更新响应头中间件
    @app.after_request
    def inject_update_header(response):
        v = request.headers.get('X-Client-Version', '')
        if not v:
            return response
        try:
            from app.services.update_cache import get_cached_latest, compare_versions
            cached = get_cached_latest()
            if cached and cached.get('version') and compare_versions(v, cached['version']):
                response.headers['X-Update-Available'] = 'true'
                response.headers['X-Latest-Version'] = cached['version']
                if cached.get('mandatory'):
                    response.headers['X-Update-Mandatory'] = 'true'
        except Exception:
            pass
        return response

    with app.app_context():
        _init_db()

    # 预热 Jinja2 模板编译，避免首次请求慢
    with app.app_context():
        import os
        tpl_dir = os.path.join(app.root_path, 'templates')
        for dirpath, _, filenames in os.walk(tpl_dir):
            for fn in filenames:
                if fn.endswith('.html'):
                    rel = os.path.relpath(os.path.join(dirpath, fn), tpl_dir)
                    try:
                        app.jinja_env.get_template(rel)
                    except Exception:
                        pass

    _flask_app = app
    return app


def _ensure_mysql_database(uri):
    """Connect to MySQL server (without db) and CREATE DATABASE IF NOT EXISTS."""
    from sqlalchemy import create_engine, text
    try:
        # Split off the database name: mysql+pymysql://user:pass@host/dbname?...
        # -> connect to mysql+pymysql://user:pass@host/ first
        parts = uri.rsplit('/', 1)
        if len(parts) < 2:
            return
        server_uri = parts[0] + '/'
        db_and_params = parts[1]  # e.g. "mydb?charset=utf8mb4"
        db_name = db_and_params.split('?')[0]
        if not db_name:
            return

        engine = create_engine(server_uri)
        with engine.connect() as conn:
            conn.execute(text(
                f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                f"CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            ))
            conn.commit()
        engine.dispose()
        logger.info('MySQL database ensured: %s', db_name)
    except Exception as e:
        logger.warning('Failed to auto-create MySQL database: %s', e)


@login_manager.user_loader
def load_user(user_id):
    from app.models import User
    return User.query.get(int(user_id))


# 已存在表需要补齐的列：{table_name: [(column_name, ddl_type), ...]}
_COLUMN_MIGRATIONS = {
    'notice_scan_cache': [
        ('files_json', 'LONGTEXT'),
        ('files_sig', 'VARCHAR(64)'),
    ],
}


def _configure_sqlite_wal(engine):
    """为文件型 SQLite 启用 WAL 日志与 busy_timeout（幂等、防重复注册）。"""
    from sqlalchemy import event

    if getattr(engine, '_bidvolt_wal_configured', False):
        return

    @event.listens_for(engine, 'connect')
    def _set_sqlite_pragma(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute('PRAGMA journal_mode=WAL')
            cursor.execute('PRAGMA synchronous=NORMAL')
            cursor.execute('PRAGMA busy_timeout=30000')
        finally:
            cursor.close()

    engine._bidvolt_wal_configured = True


def _ensure_columns(insp):
    """为已存在的表补齐模型新增的字段（幂等、跨 MySQL/PostgreSQL/SQLite 兼容）。"""
    from sqlalchemy import text
    existing_tables = set(insp.get_table_names())
    dialect = db.engine.dialect.name  # 'mysql' | 'postgresql' | 'sqlite' | ...
    for table, columns in _COLUMN_MIGRATIONS.items():
        if table not in existing_tables:
            continue
        have = {c['name'] for c in insp.get_columns(table)}
        for col_name, ddl_type in columns:
            if col_name in have:
                continue
            # SQLite 与 PostgreSQL 均不支持 LONGTEXT，退化为 TEXT
            text_fallback = 'TEXT' if ddl_type.upper() == 'LONGTEXT' else ddl_type
            col_type = text_fallback if dialect in ('sqlite', 'postgresql') else ddl_type
            try:
                with db.engine.begin() as conn:
                    conn.execute(text(
                        f'ALTER TABLE {table} ADD COLUMN {col_name} {col_type}'
                    ))
                logger.info('Added column %s.%s (%s)', table, col_name, col_type)
            except Exception as e:
                logger.warning('Failed to add column %s.%s: %s', table, col_name, e)


_DB_INITIALIZED = False


def _init_db():
    """Create tables if not exist and seed default admin user.

    Uses a module-level flag so that db.create_all() and seed queries
    only run once per process — subsequent calls are no-ops.
    """
    global _DB_INITIALIZED
    if _DB_INITIALIZED:
        return

    from app.models import (
        User, Enterprise,
        ROLE_SUPER_ADMIN, STATUS_ACTIVE,
    )
    from app.config import DEFAULT_ADMIN

    # 仅当表不存在时才 create_all（避免每次启动都 SHOW FULL COLUMNS）
    from sqlalchemy import inspect as sa_inspect
    insp = sa_inspect(db.engine)
    existing_tables = set(insp.get_table_names())
    # 始终调用 create_all，它只会创建不存在的表（增量安全）
    db.create_all()
    new_tables = set(insp.get_table_names()) - existing_tables
    if new_tables:
        logger.info('New database tables created: %s', ', '.join(sorted(new_tables)))

    # 幂等补列（针对已存在表的新增字段）
    _ensure_columns(insp)

    # 创建默认企业（仅当系统中没有任何企业时）
    enterprise_count = Enterprise.query.count() if 'enterprise' in existing_tables else 0
    if enterprise_count == 0:
        default_enterprise = Enterprise(
            credit_code='DEFAULT_ENTERPRISE',
            name='默认企业',
            short_name='默认',
            status=STATUS_ACTIVE,
            remark='系统初始化时创建的占位企业，请由系统管理员更新为真实企业信息',
        )
        db.session.add(default_enterprise)
        db.session.commit()
        logger.info('Created default enterprise (credit_code=DEFAULT_ENTERPRISE)')

    # 创建默认 admin 账号（仅当不存在时）
    admin = User.query.filter_by(username=DEFAULT_ADMIN.get('username', 'admin')).first()
    if not admin:
        admin = User(
            username=DEFAULT_ADMIN.get('username', 'admin'),
            name=DEFAULT_ADMIN.get('name', '系统管理员'),
            email=DEFAULT_ADMIN.get('email', 'admin@localhost'),
            role=ROLE_SUPER_ADMIN,
            status=STATUS_ACTIVE,
            enterprise_id=None,
        )
        admin.set_password(DEFAULT_ADMIN.get('password', 'admin123'))
        db.session.add(admin)
        db.session.commit()
        logger.info('Created default admin user (role=super_admin)')

    _DB_INITIALIZED = True

    # 初始化客户端版本更新缓存
    try:
        from app.services.update_cache import refresh_all
        refresh_all()
    except Exception as e:
        logger.warning('初始化更新缓存失败: %s', e)
