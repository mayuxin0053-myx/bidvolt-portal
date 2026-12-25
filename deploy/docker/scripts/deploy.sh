#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# BidVolt 官网 Docker 一键部署与自动化验收脚本（Linux 纯云端适用）
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
COMPOSE_FILE="${DOCKER_DIR}/docker-compose.yml"

ENV_FILE="${DOCKER_DIR}/.env"
PROJECT_NAME=""
CLIENT_VERSION="${CLIENT_VERSION:-}"
EXPECTED_SHA256="${CLIENT_PACKAGE_SHA256:-}"
WITH_SCRAPER=0
SKIP_BUILD=0
SKIP_PKG=0
ALLOW_DEFAULT_SECRETS=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --env-file)              ENV_FILE="$2"; shift 2 ;;
        --project-name)          PROJECT_NAME="$2"; shift 2 ;;
        --client-version)        CLIENT_VERSION="$2"; shift 2 ;;
        --expected-sha256)       EXPECTED_SHA256="$2"; shift 2 ;;
        --with-scraper)          WITH_SCRAPER=1; shift ;;
        --skip-build)            SKIP_BUILD=1; shift ;;
        --skip-pkg)              SKIP_PKG=1; shift ;;
        --allow-default-secrets) ALLOW_DEFAULT_SECRETS=1; shift ;;
        -h|--help)
            echo "用法: $0 [--env-file .env] [--project-name name] [--with-scraper] [--skip-build] [--skip-pkg]"
            exit 0
            ;;
        *)
            echo "[ERROR] 未知参数: $1" >&2
            exit 1
            ;;
    esac
done

read_env_val() {
    local key="$1"
    local line
    line="$(grep -E "^[[:space:]]*${key}=" "${ENV_FILE}" | tail -n 1 || true)"
    line="${line#*=}"
    line="${line%$'\r'}"
    line="${line#\"}"
    line="${line%\"}"
    line="${line#\'}"
    line="${line%\'}"
    printf '%s' "${line}"
}

resolve_dir() {
    local raw="$1"
    if [[ "${raw}" == /* ]]; then
        printf '%s' "${raw}"
    else
        printf '%s' "${DOCKER_DIR}/${raw#./}"
    fi
}

calc_sha256() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print tolower($1)}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print tolower($1)}'
    else
        python3 -c 'import hashlib, sys; h=hashlib.sha256(); fh=open(sys.argv[1],"rb"); [h.update(c) for c in iter(lambda: fh.read(1048576), b"")]; print(h.hexdigest())' "$1"
    fi
}

echo "=== [1/7] 检查 Docker 引擎与环境文件 ==="
command -v docker >/dev/null 2>&1 || { echo "[ERROR] 未找到 docker 命令" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "[ERROR] 未找到 curl 命令" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "[ERROR] Docker 守护进程未运行" >&2; exit 1; }

if [[ ! -f "${ENV_FILE}" ]]; then
    echo "[ERROR] 环境文件不存在: ${ENV_FILE}（请先复制 env/.env.cloud.example 为 .env）" >&2
    exit 1
fi

FLASK_SECRET_KEY_VAL="$(read_env_val FLASK_SECRET_KEY)"
ADMIN_PASSWORD_VAL="$(read_env_val DEFAULT_ADMIN_PASSWORD)"
CLIENT_VERSION="${CLIENT_VERSION:-$(read_env_val CLIENT_VERSION)}"
CLIENT_VERSION="${CLIENT_VERSION:-1.1.1}"
EXPECTED_SHA256="${EXPECTED_SHA256:-$(read_env_val CLIENT_PACKAGE_SHA256)}"
if [[ ! "${CLIENT_VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "[ERROR] 无效的客户端版本号" >&2
    exit 1
fi
HTTP_PORT="$(read_env_val PORTAL_HTTP_PORT)"
DATABASE_URL_VAL="$(read_env_val DATABASE_URL)"
COMPOSE_PROJ_ENV="$(read_env_val COMPOSE_PROJECT_NAME)"

for pair in "DEFAULT_ADMIN_PASSWORD:${ADMIN_PASSWORD_VAL}" "FLASK_SECRET_KEY:${FLASK_SECRET_KEY_VAL}" "PORTAL_HTTP_PORT:${HTTP_PORT}" "DATABASE_URL:${DATABASE_URL_VAL}"; do
    k="${pair%%:*}"
    v="${pair#*:}"
    if [[ -z "${v}" ]]; then
        echo "[ERROR] .env 缺少必填项: ${k}" >&2
        exit 1
    fi
done

if [[ "${ALLOW_DEFAULT_SECRETS}" -eq 0 ]]; then
    if [[ "${ADMIN_PASSWORD_VAL}" == *"CHANGE_ME"* || "${ADMIN_PASSWORD_VAL}" == *"change-me-admin-password"* ]]; then
        echo "[ERROR] 请替换 DEFAULT_ADMIN_PASSWORD 占位符。" >&2
        exit 1
    fi
    if [[ "${FLASK_SECRET_KEY_VAL}" == *"CHANGE_ME"* || "${FLASK_SECRET_KEY_VAL}" == *"change-me-before-production"* ]]; then
        echo "[ERROR] FLASK_SECRET_KEY 仍为占位符，请使用 openssl rand -hex 32 生成随机密钥。" >&2
        exit 1
    fi
fi

EFFECTIVE_PROJECT="${PROJECT_NAME:-${COMPOSE_PROJ_ENV:-bidvolt-portal}}"
COMPOSE_CMD=(docker compose -p "${EFFECTIVE_PROJECT}" --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}")

echo "=== [2/7] 检查宿主机端口 ${HTTP_PORT} 占用 ==="
EXISTING_NGINX="$("${COMPOSE_CMD[@]}" ps -q portal-nginx 2>/dev/null || true)"
if [[ -z "${EXISTING_NGINX}" ]]; then
    if command -v ss >/dev/null 2>&1 && ss -ltn | awk '{print $4}' | grep -Eq "[:.]${HTTP_PORT}$"; then
        echo "[ERROR] 端口 ${HTTP_PORT} 已被其他进程占用，请调整 PORTAL_HTTP_PORT" >&2
        exit 1
    fi
fi

echo "=== [3/7] 校验 docker compose 配置 ==="
"${COMPOSE_CMD[@]}" config -q

DATA_DIR="$(resolve_dir "$(read_env_val PORTAL_DATA_DIR || true)")"
DOWNLOADS_DIR="$(resolve_dir "$(read_env_val PORTAL_DOWNLOADS_DIR || true)")"
PKG_DIR="$(resolve_dir "$(read_env_val PORTAL_CLIENT_PACKAGES_DIR || true)")"
LOGS_DIR="$(resolve_dir "$(read_env_val PORTAL_LOGS_DIR || true)")"
CA_DIR="${OPS_RESOLVE_CA_DIR-$(read_env_val OPS_RESOLVE_CA_DIR)}"
CA_DIR="$(resolve_dir "${CA_DIR:-./volumes/ops-ca}")"
[[ "${DATA_DIR}" == "${DOCKER_DIR}/" ]] && DATA_DIR="${DOCKER_DIR}/volumes/db"
[[ "${DOWNLOADS_DIR}" == "${DOCKER_DIR}/" ]] && DOWNLOADS_DIR="${DOCKER_DIR}/volumes/downloads"
[[ "${PKG_DIR}" == "${DOCKER_DIR}/" ]] && PKG_DIR="${DOCKER_DIR}/volumes/client_packages"
[[ "${LOGS_DIR}" == "${DOCKER_DIR}/" ]] && LOGS_DIR="${DOCKER_DIR}/volumes/logs"
mkdir -p "${DATA_DIR}" "${DOWNLOADS_DIR}" "${PKG_DIR}" "${LOGS_DIR}" "${CA_DIR}"

echo "=== [4/7] 准备外挂客户端安装包 ==="
if [[ "${SKIP_PKG}" -eq 0 ]]; then
    bash "${SCRIPT_DIR}/prepare_client_pkg.sh" \
        --version "${CLIENT_VERSION}" \
        --target-dir "${PKG_DIR}" \
        --expected-sha256 "${EXPECTED_SHA256}"
    # 将本次准备的摘要传给容器登记脚本与下载探针。
    EXPECTED_SHA256="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["sha256"])' < "${PKG_DIR}/manifest.json")"
else
    echo "[SKIP] 已跳过安装包复制检查（--skip-pkg）"
fi

echo "=== [5/7] 拉起 Docker 服务（项目=${EFFECTIVE_PROJECT}） ==="
UP_ARGS=(up -d --remove-orphans)
if [[ "${SKIP_BUILD}" -eq 0 ]]; then
    UP_ARGS+=(--build)
fi
if [[ "${WITH_SCRAPER}" -eq 1 ]]; then
    "${COMPOSE_CMD[@]}" --profile scraper "${UP_ARGS[@]}"
else
    "${COMPOSE_CMD[@]}" "${UP_ARGS[@]}"
fi

echo "=== [6/7] 等待健康检查并注册安装包元数据 ==="
BASE_URL="http://127.0.0.1:${HTTP_PORT}"
READY=0
for _ in $(seq 1 45); do
    if curl -fsS --max-time 5 "${BASE_URL}/health" >/dev/null 2>&1; then
        READY=1
        break
    fi
    sleep 2
done
if [[ "${READY}" -ne 1 ]]; then
    echo "[ERROR] 等待 ${BASE_URL}/health 超时，请检查日志" >&2
    exit 1
fi

if [[ -f "${PKG_DIR}/BidCopilot_Setup_${CLIENT_VERSION}.exe" ]]; then
    if [[ -z "${EXPECTED_SHA256}" ]]; then
        EXPECTED_SHA256="$(calc_sha256 "${PKG_DIR}/BidCopilot_Setup_${CLIENT_VERSION}.exe")"
    fi
    SEED_CMD=(exec -T portal-backend python /app/deploy_scripts/seed_client_version.py
        --version "${CLIENT_VERSION}"
        --file "/data/client_packages/BidCopilot_Setup_${CLIENT_VERSION}.exe")
    if [[ -n "${EXPECTED_SHA256}" ]]; then
        SEED_CMD+=(--expected-sha256 "${EXPECTED_SHA256}")
    fi
    "${COMPOSE_CMD[@]}" "${SEED_CMD[@]}"
fi

echo "=== [7/7] 执行自动化验收探针 ==="
# 探针 1：首页 200
HOME_CODE="$(curl -s -o /dev/null -w '%{http_code}' "${BASE_URL}/")"
[[ "${HOME_CODE}" == "200" ]] || { echo "[FAIL] 首页返回 ${HOME_CODE}" >&2; exit 1; }
echo "[PASS] 1. 首页 GET / -> 200"

# 探针 2：/api/portal/config 版本 1.1.1
CFG_JSON="$(curl -fsS "${BASE_URL}/api/portal/config")"
python3 - "${CFG_JSON}" "${CLIENT_VERSION}" <<'PY'
import json, sys
data = json.loads(sys.argv[1])
ver = (data.get("latest_client") or {}).get("version")
if ver != sys.argv[2]:
    raise SystemExit(f"expected version {sys.argv[2]}, got {ver}")
PY
echo "[PASS] 2. /api/portal/config -> 200, latest_client.version=${CLIENT_VERSION}"

# 探针 3：/api/portal/notices 缓存头 X-Cache-Status
HDR1="$(curl -sS -D - -o /dev/null "${BASE_URL}/api/portal/notices?page=1&per_page=5")"
HDR2="$(curl -sS -D - -o /dev/null "${BASE_URL}/api/portal/notices?page=1&per_page=5")"
CACHE1="$(printf '%s\n' "${HDR1}" | grep -i '^X-Cache-Status:' | awk '{print $2}' | tr -d '\r' || true)"
CACHE2="$(printf '%s\n' "${HDR2}" | grep -i '^X-Cache-Status:' | awk '{print $2}' | tr -d '\r' || true)"
[[ -n "${CACHE2}" ]] || { echo "[FAIL] /api/portal/notices 缺少 X-Cache-Status 缓存头" >&2; exit 1; }
echo "[PASS] 3. /api/portal/notices -> 200, X-Cache-Status: 1st=${CACHE1} -> 2nd=${CACHE2}"

# 探针 4：/api/unzip/tasks/1/raw 被拦截
RAW_CODE="$(curl -s -o /dev/null -w '%{http_code}' "${BASE_URL}/api/unzip/tasks/1/raw")"
if [[ "${RAW_CODE}" != "410" && "${RAW_CODE}" != "403" ]]; then
    echo "[FAIL] /api/unzip/tasks/1/raw 期望 410/403，实际 ${RAW_CODE}" >&2
    exit 1
fi
echo "[PASS] 4. /api/unzip/tasks/1/raw -> ${RAW_CODE} (已安全封口)"

# 探针 5：客户端安装包下载流 + SHA-256 校验
TMP_DL="$(mktemp /tmp/bidcopilot_probe.XXXXXX.exe)"
trap 'rm -f "${TMP_DL}"' EXIT
curl -fsS --max-time 120 -o "${TMP_DL}" "${BASE_URL}/api/client/download/${CLIENT_VERSION}"
DL_HASH="$(calc_sha256 "${TMP_DL}")"
EXPECTED_NORM="$(printf '%s' "${EXPECTED_SHA256}" | tr '[:upper:]' '[:lower:]')"
if [[ -n "${EXPECTED_NORM}" && "${DL_HASH}" != "${EXPECTED_NORM}" ]]; then
    echo "[FAIL] 安装包下载 SHA-256 不一致！期望=${EXPECTED_NORM} 实际=${DL_HASH}" >&2
    exit 1
fi
echo "[PASS] 5. /api/client/download/${CLIENT_VERSION} -> 200, SHA-256=${DL_HASH}"

echo ""
echo "[SUCCESS] 全部部署与 5 项自动化验收探针通过！访问入口: ${BASE_URL}"
