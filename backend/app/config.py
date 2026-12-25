"""
应用配置加载

从 config.toml 读取配置，导出各 CONFIG 字典。
"""

import os
import tomllib
from dotenv import load_dotenv

# basedir 指向 backend/（config.toml 所在目录）
basedir = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
_repo_root = os.path.abspath(os.path.join(basedir, '..'))

# 优先加载仓库根目录及 backend 下的 .env 环境变量
load_dotenv(os.path.join(_repo_root, '.env'))
load_dotenv(os.path.join(basedir, '.env'))

_config_path = os.environ.get('BIDVOLT_CONFIG_PATH') or os.path.join(basedir, 'config.toml')
if not os.path.exists(_config_path):
    raise FileNotFoundError(
        f"配置文件不存在: {_config_path}\n"
        f"请复制 config.example.toml 为 config.toml 并按需修改。"
    )
with open(_config_path, 'rb') as _f:
    _cfg = tomllib.load(_f)

def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or str(raw).strip() == '':
        return default
    return str(raw).strip().lower() in ('1', 'true', 'yes', 'on')


def _normalize_resolve_base_url(raw: str) -> str:
    val = (raw or '').strip().rstrip('/')
    for suffix in ('/internal/v1/workstations/resolve-by-account', '/internal/v1'):
        if val.endswith(suffix):
            return val[:-len(suffix)].rstrip('/')
    return val


def build_db_engine_options(db_uri: str, db_cfg: dict | None = None, env: dict | None = None) -> dict:
    """根据数据库方言构造 SQLAlchemy 引擎连接池参数。

    支持 MySQL、PostgreSQL（psycopg / psycopg2）连接池配置与 SQLite 超时配置。
    """
    uri_lower = (db_uri or '').strip().lower()
    cfg = db_cfg or {}
    env_map = os.environ if env is None else env

    if uri_lower.startswith(('mysql', 'postgresql', 'postgres://')):
        pool_size = int(env_map.get('DB_POOL_SIZE') or cfg.get('pool_size', 10))
        max_overflow = int(env_map.get('DB_MAX_OVERFLOW') or cfg.get('max_overflow', 20))
        pool_recycle = int(env_map.get('DB_POOL_RECYCLE') or cfg.get('pool_recycle', 1800))
        return {
            'pool_pre_ping': True,
            'pool_size': pool_size,
            'max_overflow': max_overflow,
            'pool_recycle': pool_recycle,
        }

    if uri_lower.startswith('sqlite') and ':memory:' not in uri_lower:
        timeout = float(env_map.get('SQLITE_TIMEOUT') or cfg.get('sqlite_timeout', 30))
        return {
            'connect_args': {'timeout': timeout},
        }

    return {}


# Flask 配置
FLASK_CONFIG = {
    'SECRET_KEY': (
        os.environ.get('FLASK_SECRET_KEY')
        or os.environ.get('SECRET_KEY')
        or _cfg.get('flask', {}).get('secret_key', 'dev')
    ),
    'DEBUG': _env_bool('FLASK_DEBUG', bool(_cfg.get('flask', {}).get('debug', False))),
}

# 数据库配置（优先使用 DATABASE_URL 环境变量，兼容 SQLite / MySQL / PostgreSQL）
_db_cfg = _cfg['database']
_env_db_uri = (os.environ.get('DATABASE_URL') or '').strip()
if _env_db_uri:
    _db_uri = _env_db_uri
    if _db_uri.startswith('postgres://'):
        _db_uri = 'postgresql://' + _db_uri[len('postgres://'):]
    if _db_uri.startswith('sqlite:///') and _db_uri != 'sqlite:///:memory:' and not os.path.isabs(_db_uri[10:]):
        _db_uri = 'sqlite:///' + os.path.join(basedir, _db_uri[10:])
elif 'uri' in _db_cfg:
    # 方式 A: 直接配置 URI
    _db_uri = _db_cfg['uri']
    if _db_uri.startswith('postgres://'):
        _db_uri = 'postgresql://' + _db_uri[len('postgres://'):]
    if _db_uri.startswith('sqlite:///') and _db_uri != 'sqlite:///:memory:' and not os.path.isabs(_db_uri[10:]):
        _db_uri = 'sqlite:///' + os.path.join(basedir, _db_uri[10:])
else:
    # 方式 B: 独立字段配置（自动 URL 编码密码中的特殊字符）
    from urllib.parse import quote_plus
    _driver = _db_cfg.get('driver', 'mysql+pymysql')
    _user = quote_plus(_db_cfg.get('user', 'root'))
    _password = quote_plus(_db_cfg.get('password', ''))
    _host = _db_cfg.get('host', '127.0.0.1')
    _port = _db_cfg.get('port', 3306)
    _dbname = _db_cfg.get('name', 'copilot')
    if _driver.startswith('postgresql') or _driver.startswith('postgres'):
        _db_uri = f'{_driver}://{_user}:{_password}@{_host}:{_port}/{_dbname}'
    else:
        _charset = _db_cfg.get('charset', 'utf8mb4')
        _db_uri = f'{_driver}://{_user}:{_password}@{_host}:{_port}/{_dbname}?charset={_charset}'
DB_URI = _db_uri

# 数据库方言识别与连接池配置（同时支持 MySQL 与 PostgreSQL）
DB_IS_MYSQL = _db_uri.lower().startswith('mysql')
DB_IS_POSTGRES = _db_uri.lower().startswith(('postgresql', 'postgres://'))
DB_IS_SQLITE = _db_uri.lower().startswith('sqlite')
DB_ENGINE_OPTIONS = build_db_engine_options(_db_uri, _db_cfg)

# 爬虫配置
_scraper_cfg = _cfg['scraper']
_download_dir = (os.environ.get('SCRAPER_DOWNLOAD_DIR') or _scraper_cfg['download_dir']).strip()
if not os.path.isabs(_download_dir):
    _download_dir = os.path.join(basedir, _download_dir)
SCRAPER_CONFIG = {
    'download_dir': _download_dir,
    'base_url': _scraper_cfg['base_url'],
    'page_size': _scraper_cfg.get('page_size', 20),
    'initial_start_date': _scraper_cfg['initial_start_date'],
    'request_interval': _scraper_cfg.get('request_interval', 0.5),
    'menu_pages': _scraper_cfg['menu_pages'],
    'allowed_doc_types': _scraper_cfg.get('allowed_doc_types', ['doci-bid']),
    'allowed_purchase_types': _scraper_cfg.get('allowed_purchase_types', ['物资']),
}

# 预览配置
_preview_cfg = _cfg.get('preview', {})
PREVIEW_CONFIG = {
    'onlyoffice_url': _preview_cfg.get('onlyoffice_url', ''),
    'internal_url': _preview_cfg.get('internal_url', ''),
    'jwt_secret': _preview_cfg.get('jwt_secret', ''),
    'jwt_header': _preview_cfg.get('jwt_header', 'Authorization'),
}

# 解压助手配置
_unzip_cfg = _cfg.get('unzip', {})
_unzip_upload_dir = _unzip_cfg.get('upload_dir', 'unzip_uploads')
if not os.path.isabs(_unzip_upload_dir):
    _unzip_upload_dir = os.path.join(basedir, _unzip_upload_dir)
_unzip_extract_dir = _unzip_cfg.get('extract_dir', 'unzip_extracted')
if not os.path.isabs(_unzip_extract_dir):
    _unzip_extract_dir = os.path.join(basedir, _unzip_extract_dir)
os.makedirs(_unzip_upload_dir, exist_ok=True)
os.makedirs(_unzip_extract_dir, exist_ok=True)
UNZIP_CONFIG = {
    'upload_dir': _unzip_upload_dir,
    'extract_dir': _unzip_extract_dir,
    'max_size_mb': _unzip_cfg.get('max_size_mb', 500),
    'allowed_extensions': set(_unzip_cfg.get('allowed_extensions', ['zip', 'rar', '7z', 'tar', 'gz'])),
}

# 标书下载任务配置
_bid_download_cfg = _cfg.get('bid_download', {})
_bid_download_dir = _bid_download_cfg.get('upload_dir', os.path.join('downloads', 'bid_books'))
if not os.path.isabs(_bid_download_dir):
    _bid_download_dir = os.path.join(basedir, _bid_download_dir)
os.makedirs(_bid_download_dir, exist_ok=True)
BID_DOWNLOAD_CONFIG = {
    'upload_dir': _bid_download_dir,
    'allowed_extensions': set(_bid_download_cfg.get('allowed_extensions', ['zip'])),
}

# 文档深度解析配置（7 维度招标文件尽调）
_parser_cfg = _cfg.get('parser', {})
_parse_upload_dir = _parser_cfg.get('upload_dir', 'parse_uploads')
if not os.path.isabs(_parse_upload_dir):
    _parse_upload_dir = os.path.join(basedir, _parse_upload_dir)
_parse_extract_dir = _parser_cfg.get('extract_dir', 'parse_extracted')
if not os.path.isabs(_parse_extract_dir):
    _parse_extract_dir = os.path.join(basedir, _parse_extract_dir)
os.makedirs(_parse_upload_dir, exist_ok=True)
os.makedirs(_parse_extract_dir, exist_ok=True)
PARSER_CONFIG = {
    'engine': _parser_cfg.get('engine', 'pymupdf'),
    'docling': {
        'timeout': _parser_cfg.get('docling', {}).get('timeout', 300),
        'table_structure': _parser_cfg.get('docling', {}).get('table_structure', True),
    },
    'docling_remote': {
        'base_url': _parser_cfg.get('docling_remote', {}).get('base_url', 'http://localhost:5001'),
        'timeout': _parser_cfg.get('docling_remote', {}).get('timeout', 600),
    },
}
PARSE_UPLOAD_CONFIG = {
    'upload_dir': _parse_upload_dir,
    'extract_dir': _parse_extract_dir,
    'max_size_mb': _parser_cfg.get('max_size_mb', 500),
    'allowed_extensions': set(_parser_cfg.get('allowed_extensions', [
        'pdf', 'docx', 'doc', 'pptx', 'ppt', 'xlsx', 'xls',
        'wps', 'et', 'dps', 'zip', 'rar', '7z', 'tar', 'gz',
    ])),
}

# 分片上传配置（解压助手 & 下载回调共用）
_chunked_cfg = _cfg.get('chunked_upload', {})
_chunks_dir = _chunked_cfg.get('chunks_dir', 'chunked_uploads')
if not os.path.isabs(_chunks_dir):
    _chunks_dir = os.path.join(basedir, _chunks_dir)
os.makedirs(_chunks_dir, exist_ok=True)
CHUNKED_UPLOAD_CONFIG = {
    'chunks_dir': _chunks_dir,
    'ttl_hours': _chunked_cfg.get('ttl_hours', 24),
    'cleanup_interval_minutes': _chunked_cfg.get('cleanup_interval_minutes', 60),
}

# LLM 配置
# 仅支持多 provider 格式：
#   [llm]
#   default = "doubao"
#   [llm.doubao]
#   api_key = "..."
#   ...
_llm_cfg = _cfg.get('llm', {})

def _load_provider(p):
    # LLM 单次输入字符上限：bid_analyzer（公告分析分块）和 parser（章节分块）
    # 语义一致，统一用 max_chars；max_chunk_chars 仅作历史别名兜底。
    max_chars = p.get('max_chars', p.get('max_chunk_chars', 30000))
    return {
        'api_key':       p.get('api_key', ''),
        'base_url':      p.get('base_url', 'https://api.openai.com/v1'),
        'model':         p.get('model', 'gpt-4o'),
        'max_chars':     max_chars,
        'max_chunk_chars': max_chars,  # alias：供 parser/llm_agents 读取
        'max_tokens':    p.get('max_tokens', 16384),
        'context_chars': p.get('context_chars', 3000),  # 仅 bid_analyzer 使用
        'max_concurrent':           p.get('max_concurrent', 8),  # 仅 parser 使用
        'temperature':              p.get('temperature', 0.1),
        'timeout':                  p.get('timeout', 180),  # 单次 LLM 调用超时（秒）
        'max_retries':              p.get('max_retries', 0),  # 保留字段，当前 SDK 层固定 0
        'chunk_retry':              p.get('chunk_retry', 1),  # 多块分析单块失败重试次数
        'max_rows_tabular':         p.get('max_rows_tabular', 50),  # 高重复表格按行分块的每块行数
        'fail_fast_consecutive':    p.get('fail_fast_consecutive', 3),  # 多块分析连续 N 块失败则跳过剩余块
        'input_price_per_million':  p.get('input_price_per_million', 1.0),
        'output_price_per_million': p.get('output_price_per_million', 2.0),
    }

_llm_sub = {k: v for k, v in _llm_cfg.items() if isinstance(v, dict)}

if not _llm_sub:
    raise ValueError(
        "config.toml [llm] 必须使用多 provider 格式：\n"
        "  [llm]\n"
        "  default = \"doubao\"\n"
        "  [llm.doubao]\n"
        "  api_key = \"...\"\n"
        "  base_url = \"...\"\n"
        "  model = \"...\"\n"
        "请参考 config.example.toml。"
    )

LLM_PROVIDERS = {name: _load_provider(p) for name, p in _llm_sub.items()}
_default = _llm_cfg.get('default', next(iter(LLM_PROVIDERS)))
if _default not in LLM_PROVIDERS:
    raise ValueError(
        f"config.toml [llm] default='{_default}' "
        f"未找到对应的 [llm.{_default}] 节，"
        f"可选: {list(LLM_PROVIDERS)}"
    )
LLM_ACTIVE_PROVIDER = _default
LLM_CONFIG = LLM_PROVIDERS[_default]

# 日志配置
_log_cfg = _cfg.get('logging', {})
_log_dir = (os.environ.get('LOG_DIR') or _log_cfg.get('dir', 'logs')).strip()
if not os.path.isabs(_log_dir):
    _log_dir = os.path.join(basedir, _log_dir)
os.makedirs(_log_dir, exist_ok=True)
LOG_CONFIG = {
    'dir': _log_dir,
    'level': (os.environ.get('LOG_LEVEL') or _log_cfg.get('level', 'INFO')).strip(),
    'max_bytes': _log_cfg.get('max_bytes', 10 * 1024 * 1024),  # 10 MB
    'backup_count': _log_cfg.get('backup_count', 5),
}

# 企业微信通知配置
_wecom_cfg = _cfg.get('wecom', {})
WECOM_CONFIG = {
    'enabled':             _wecom_cfg.get('enabled', False),
    'webhook_url':         _wecom_cfg.get('webhook_url', ''),
    'notify_scrape':       _wecom_cfg.get('notify_scrape', True),
    'notify_scan':         _wecom_cfg.get('notify_scan', True),
    'notify_analyze':      _wecom_cfg.get('notify_analyze', True),
    'notify_agent_match':              _wecom_cfg.get('notify_agent_match', True),
    'notify_agent_match_notice_types': _wecom_cfg.get('notify_agent_match_notice_types', ['招标']),
    'notify_agent_match_purchase_types': _wecom_cfg.get('notify_agent_match_purchase_types', ['物资']),
    'notify_agent_match_bidder_keywords': _wecom_cfg.get('notify_agent_match_bidder_keywords', ['代理']),
    'app_name':            _wecom_cfg.get('app_name', '招标助手'),
    'notice_url_prefix':   _wecom_cfg.get('notice_url_prefix', ''),
}

# 默认管理员配置（支持环境变量覆盖）
_default_admin_cfg = dict(_cfg.get('default_admin', {}))
if os.environ.get('DEFAULT_ADMIN_USERNAME'):
    _default_admin_cfg['username'] = os.environ['DEFAULT_ADMIN_USERNAME'].strip()
if os.environ.get('DEFAULT_ADMIN_PASSWORD'):
    _default_admin_cfg['password'] = os.environ['DEFAULT_ADMIN_PASSWORD']
if os.environ.get('DEFAULT_ADMIN_EMAIL'):
    _default_admin_cfg['email'] = os.environ['DEFAULT_ADMIN_EMAIL'].strip()
DEFAULT_ADMIN = _default_admin_cfg

# 客户端安装包目录与 Nginx X-Accel-Redirect 直出开关（默认关闭以保持本地 8080 行为不变）
_client_pkg_dir_raw = (
    os.environ.get('CLIENT_PACKAGES_DIR')
    or _cfg.get('portal', {}).get('client_packages_dir')
    or os.path.join(basedir, 'app', 'client_versions')
).strip()
if not os.path.isabs(_client_pkg_dir_raw):
    _client_pkg_dir_raw = os.path.join(basedir, _client_pkg_dir_raw)
CLIENT_PACKAGES_DIR = _client_pkg_dir_raw
USE_NGINX_X_ACCEL = _env_bool(
    'USE_NGINX_X_ACCEL',
    bool(_cfg.get('portal', {}).get('use_nginx_x_accel', False)),
)
NGINX_X_ACCEL_PREFIX = (
    os.environ.get('NGINX_X_ACCEL_PREFIX')
    or _cfg.get('portal', {}).get('nginx_x_accel_prefix')
    or '/_internal_client_packages'
).strip().rstrip('/')

# 单点标讯采集开关（Web 容器固定关闭 ENABLE_SCRAPER=0，仅独立 portal-scraper 容器开启）
ENABLE_SCRAPER = _env_bool(
    'ENABLE_SCRAPER',
    bool(_cfg.get('scraper', {}).get('enabled', False)),
)

# 公网公告附件全量内存打包下载开关与体积保护（默认开启兼容本地 8080，Docker 生产建议设为 0）
ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL = _env_bool(
    'ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL',
    bool(_cfg.get('portal', {}).get('allow_public_notice_download_all', True)),
)
NOTICE_DOWNLOAD_ALL_MAX_MB = int(
    os.environ.get('NOTICE_DOWNLOAD_ALL_MAX_MB')
    or _cfg.get('portal', {}).get('notice_download_all_max_mb', 50)
)

# 官网门户跨系统配置（只读环境变量/配置，不改变既有业务表结构）
_portal_cfg = _cfg.get('portal', {})
_public_mode_raw = os.environ.get('PORTAL_PUBLIC_MODE')
if _public_mode_raw is None:
    _public_mode_val = _portal_cfg.get('public_mode', True)
    PORTAL_PUBLIC_MODE = bool(_public_mode_val)
else:
    PORTAL_PUBLIC_MODE = str(_public_mode_raw).strip().lower() not in ('0', 'false', 'no', 'off')

PORTAL_CONFIG = {
    'public_mode': PORTAL_PUBLIC_MODE,
    'workbench_default_url': (
        os.environ.get('BIDVOLT_WORKBENCH_URL')
        or _portal_cfg.get('workbench_default_url')
        or ''
    ).strip(),
    'ops_auth_mode': (
        os.environ.get('BIDVOLT_OPS_AUTH_MODE')
        or _portal_cfg.get('ops_auth_mode')
        or 'bidvolt_ops'
    ).strip(),
    'ops_auth_url': (
        os.environ.get('BIDVOLT_OPS_AUTH_URL')
        or _portal_cfg.get('ops_auth_url')
        or ''
    ).strip(),
    'ops_resolve_base_url': _normalize_resolve_base_url(
        os.environ.get('OPS_RESOLVE_BASE_URL')
        or os.environ.get('OPS_RESOLVE_URL')
        or os.environ.get('OPS_RECORDS_API_BASE')
        or _portal_cfg.get('ops_resolve_base_url')
        or _portal_cfg.get('ops_records_api_base')
        or ''
    ),
    'ops_resolve_token': (
        os.environ.get('OPS_RESOLVE_TOKEN')
        or os.environ.get('OPS_INTERNAL_TOKEN')
        or ''
    ).strip(),
    'ops_records_api_base': (
        os.environ.get('OPS_RECORDS_API_BASE')
        or _portal_cfg.get('ops_records_api_base')
        or ''
    ).strip().rstrip('/'),
    'ops_resolve_ca_bundle': os.environ.get('OPS_RESOLVE_CA_BUNDLE', '').strip(),
    'ops_resolve_timeout': (
        os.environ.get('OPS_RESOLVE_TIMEOUT')
        or _portal_cfg.get('ops_resolve_timeout')
        or 5.0
    ),
    'ukey_daemon_url': (
        os.environ.get('BIDVOLT_UKEY_DAEMON_URL')
        or _portal_cfg.get('ukey_daemon_url')
        or 'http://127.0.0.1:58902/UTCDaemon/'
    ).strip(),
}


# ---------------------------------------------------------------------------
# 统一日志初始化
# ---------------------------------------------------------------------------
import logging
from logging.handlers import RotatingFileHandler

_logging_initialized = False


def setup_logging(name='app'):
    """配置全局日志：控制台 + 滚动文件。

    可多次调用，但只初始化一次。
    name 仅影响日志文件名（如 app.log / scheduler.log）。
    """
    global _logging_initialized
    if _logging_initialized:
        return
    _logging_initialized = True

    level = getattr(logging, LOG_CONFIG['level'].upper(), logging.INFO)
    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(name)s: %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    root = logging.getLogger()
    root.setLevel(level)

    # 控制台
    console = logging.StreamHandler()
    console.setLevel(level)
    console.setFormatter(fmt)
    root.addHandler(console)

    # 文件（滚动）
    log_file = os.path.join(LOG_CONFIG['dir'], f'{name}.log')
    fh = RotatingFileHandler(
        log_file,
        maxBytes=LOG_CONFIG['max_bytes'],
        backupCount=LOG_CONFIG['backup_count'],
        encoding='utf-8',
    )
    fh.setLevel(level)
    fh.setFormatter(fmt)
    root.addHandler(fh)

    # 降低第三方库日志级别
    for noisy in ('urllib3', 'apscheduler', 'httpx', 'httpcore', 'openai'):
        logging.getLogger(noisy).setLevel(logging.WARNING)
