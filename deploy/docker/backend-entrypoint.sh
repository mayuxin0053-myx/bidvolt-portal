#!/bin/sh
set -eu

# ==============================================================================
# BidVolt 官网后端容器统一入口
# 支持两种标准角色：
#   - web     : 启动 Gunicorn（强制 ENABLE_SCRAPER=0，禁止多 Worker 重复启爬虫）
#   - scraper : 启动单点标讯采集调度器（python -m scraper.scheduler）
#   - 其他参数 : 原样透传执行（如 seed_client_version.py 或健康检查命令）
# ==============================================================================

mkdir -p /data/db /data/downloads /data/logs /data/uploads/unzip_uploads \
    /data/uploads/unzip_extracted /data/uploads/parse_uploads \
    /data/uploads/parse_extracted /data/uploads/chunked_uploads \
    /data/downloads/bid_books

# 若未外部挂载自定义 config.toml，则按当前环境变量动态生成运行配置
GENERATED_CFG="/tmp/portal-config.toml"
if [ "${BIDVOLT_CONFIG_PATH:-$GENERATED_CFG}" = "$GENERATED_CFG" ] || [ ! -f "${BIDVOLT_CONFIG_PATH}" ]; then
    python - "${GENERATED_CFG}" <<'PY'
import json
import os
import sys

out_path = sys.argv[1]

def s(val: str) -> str:
    return json.dumps(str(val), ensure_ascii=False)

db_uri = os.environ.get("DATABASE_URL", "sqlite:////data/db/app.db").strip()
secret_key = os.environ.get("FLASK_SECRET_KEY") or os.environ.get("SECRET_KEY") or "change-me-before-production"
admin_user = os.environ.get("DEFAULT_ADMIN_USERNAME", "admin")
admin_pass = os.environ.get("DEFAULT_ADMIN_PASSWORD", "change-me-admin-password")
admin_email = os.environ.get("DEFAULT_ADMIN_EMAIL", "admin@localhost")
log_level = os.environ.get("LOG_LEVEL", "INFO")
public_mode = os.environ.get("PORTAL_PUBLIC_MODE", "1").strip().lower() not in ("0", "false", "no", "off")
use_x_accel = os.environ.get("USE_NGINX_X_ACCEL", "1").strip().lower() in ("1", "true", "yes", "on")
allow_dl_all = os.environ.get("ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL", "0").strip().lower() in ("1", "true", "yes", "on")

content = f"""[flask]
secret_key = {s(secret_key)}
debug = false

[default_admin]
username = {s(admin_user)}
name = "系统管理员"
email = {s(admin_email)}
password = {s(admin_pass)}

[database]
uri = {s(db_uri)}
pool_size = {int(os.environ.get("DB_POOL_SIZE", "10"))}
max_overflow = {int(os.environ.get("DB_MAX_OVERFLOW", "20"))}
pool_recycle = {int(os.environ.get("DB_POOL_RECYCLE", "1800"))}

[scraper]
download_dir = "/data/downloads"
base_url = "https://ecp.sgcc.com.cn/ecp2.0/ecpwcmcore/"
page_size = 20
initial_start_date = {s(os.environ.get("SCRAPER_INITIAL_START_DATE", "2026-01-01"))}
request_interval = {float(os.environ.get("SCRAPER_REQUEST_INTERVAL", "0.5"))}
allowed_doc_types = ["doci-bid"]
allowed_purchase_types = ["物资"]

[preview]
onlyoffice_url = {s(os.environ.get("ONLYOFFICE_URL", ""))}
internal_url = {s(os.environ.get("ONLYOFFICE_INTERNAL_URL", ""))}
jwt_secret = {s(os.environ.get("ONLYOFFICE_JWT_SECRET", ""))}
jwt_header = "Authorization"

[unzip]
upload_dir = "/data/uploads/unzip_uploads"
extract_dir = "/data/uploads/unzip_extracted"
max_size_mb = 500
allowed_extensions = ["zip", "rar", "7z", "tar", "gz"]

[parser]
engine = "pymupdf"
upload_dir = "/data/uploads/parse_uploads"
extract_dir = "/data/uploads/parse_extracted"
max_size_mb = 500

[bid_download]
upload_dir = "/data/downloads/bid_books"
allowed_extensions = ["zip"]

[chunked_upload]
chunks_dir = "/data/uploads/chunked_uploads"
ttl_hours = 24
cleanup_interval_minutes = 60

[wecom]
enabled = false
webhook_url = ""

[logging]
dir = "/data/logs"
level = {s(log_level)}
max_bytes = 10485760
backup_count = 5

[portal]
public_mode = {"true" if public_mode else "false"}
client_packages_dir = {s(os.environ.get("CLIENT_PACKAGES_DIR", "/data/client_packages"))}
use_nginx_x_accel = {"true" if use_x_accel else "false"}
nginx_x_accel_prefix = {s(os.environ.get("NGINX_X_ACCEL_PREFIX", "/_internal_client_packages"))}
allow_public_notice_download_all = {"true" if allow_dl_all else "false"}
notice_download_all_max_mb = {int(os.environ.get("NOTICE_DOWNLOAD_ALL_MAX_MB", "50"))}

[llm]
default = "openai_compat"

[llm.openai_compat]
api_key = {s(os.environ.get("LLM_API_KEY", ""))}
base_url = {s(os.environ.get("LLM_BASE_URL", "https://api.openai.com/v1"))}
model = {s(os.environ.get("LLM_MODEL", "gpt-4o-mini"))}

[[scraper.menu_pages]]
menu_id = "2018032700291334"
name = "招标公告"

[[scraper.menu_pages]]
menu_id = "2018032900295987"
name = "采购公告"
"""

os.umask(0o077)
with open(out_path, "w", encoding="utf-8") as f:
    f.write(content)
PY
    export BIDVOLT_CONFIG_PATH="${GENERATED_CFG}"
fi

ROLE="${1:-web}"
if [ "${ROLE}" = "web" ]; then
    # 红线兜底：Web 容器强制关闭爬虫，避免 Gunicorn 多 Worker 重复采集国网
    export ENABLE_SCRAPER=0
    WORKERS="${GUNICORN_WORKERS:-2}"
    THREADS="${GUNICORN_THREADS:-4}"
    LOG_LEVEL_LOWER="$(printf '%s' "${LOG_LEVEL:-info}" | tr '[:upper:]' '[:lower:]')"
    exec gunicorn -c /app/backend/gunicorn.conf.py \
        --bind 0.0.0.0:8080 \
        --workers "${WORKERS}" \
        --threads "${THREADS}" \
        --access-logfile - \
        --error-logfile - \
        --log-level "${LOG_LEVEL_LOWER}" \
        "app:create_app()"
elif [ "${ROLE}" = "scraper" ]; then
    shift
    exec python -m scraper.scheduler "$@"
else
    exec "$@"
fi
