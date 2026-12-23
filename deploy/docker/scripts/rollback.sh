#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 一键回退 BidVolt 官网数据库与配置到指定备份点（Linux 云端）
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
COMPOSE_FILE="${DOCKER_DIR}/docker-compose.yml"
BACKUP_ROOT="${DOCKER_DIR}/backups"

BACKUP_DIR=""
ENV_FILE="${DOCKER_DIR}/.env"
PROJECT_NAME=""
RESTORE_ENV=0
FORCE=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --backup-dir)   BACKUP_DIR="$2"; shift 2 ;;
        --env-file)     ENV_FILE="$2"; shift 2 ;;
        --project-name) PROJECT_NAME="$2"; shift 2 ;;
        --restore-env)  RESTORE_ENV=1; shift ;;
        --force)        FORCE=1; shift ;;
        -h|--help)
            echo "用法: $0 [--backup-dir <dir>] [--env-file .env] [--restore-env] [--force]"
            exit 0
            ;;
        *)
            echo "[ERROR] 未知参数: $1" >&2
            exit 1
            ;;
    esac
done

if [[ -z "${BACKUP_DIR}" ]]; then
    BACKUP_DIR="$(ls -1dt "${BACKUP_ROOT}"/[0-9]* 2>/dev/null | head -n 1 || true)"
    [[ -n "${BACKUP_DIR}" ]] || { echo "[ERROR] 未找到可用备份点: ${BACKUP_ROOT}" >&2; exit 1; }
fi
[[ -d "${BACKUP_DIR}" ]] || { echo "[ERROR] 备份目录不存在: ${BACKUP_DIR}" >&2; exit 1; }

echo "=== [1/5] 校验备份集完整性: ${BACKUP_DIR} ==="
if [[ -f "${BACKUP_DIR}/checksums.sha256" ]]; then
    (
        cd "${BACKUP_DIR}"
        if command -v sha256sum >/dev/null 2>&1; then
            grep -v 'checksums.sha256$' checksums.sha256 | sha256sum -c -
        elif command -v shasum >/dev/null 2>&1; then
            grep -v 'checksums.sha256$' checksums.sha256 | shasum -a 256 -c -
        fi
    )
    echo "[OK] 备份集 SHA-256 校验通过"
fi

if [[ "${FORCE}" -ne 1 ]]; then
    read -r -p "确认将官网恢复到备份点 [${BACKUP_DIR}]？输入 YES 继续: " CONFIRM
    if [[ "${CONFIRM}" != "YES" ]]; then
        echo "[ABORT] 已取消回退"
        exit 0
    fi
fi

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

PROJ_ENV="$(read_env_val COMPOSE_PROJECT_NAME || true)"
EFFECTIVE_PROJECT="${PROJECT_NAME:-${PROJ_ENV:-bidvolt-portal}}"
DATA_DIR_RAW="$(read_env_val PORTAL_DATA_DIR || true)"
DATA_DIR="$(resolve_dir "${DATA_DIR_RAW:-./volumes/db}")"
DB_URL="$(read_env_val DATABASE_URL || true)"
DB_URL="${DB_URL:-sqlite:////data/db/app.db}"
HTTP_PORT="$(read_env_val PORTAL_HTTP_PORT || true)"
HTTP_PORT="${HTTP_PORT:-18088}"

COMPOSE_CMD=(docker compose -p "${EFFECTIVE_PROJECT}" --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}")

echo "=== [2/5] 停止服务并留存回退前快照 ==="
"${COMPOSE_CMD[@]}" --profile scraper stop portal-scraper portal-backend || true

PRE_DIR="${BACKUP_ROOT}/pre-rollback-$(date +"%Y%m%d_%H%M%S")"
mkdir -p "${PRE_DIR}"
[[ -f "${ENV_FILE}" ]] && cp -f "${ENV_FILE}" "${PRE_DIR}/env.before"
[[ -f "${DATA_DIR}/app.db" ]] && cp -f "${DATA_DIR}/app.db" "${PRE_DIR}/app.db.before"

echo "=== [3/5] 恢复数据库与配置 ==="
DB_URL_LOWER="$(printf '%s' "${DB_URL}" | tr '[:upper:]' '[:lower:]')"
if [[ "${DB_URL_LOWER}" == sqlite* && -f "${BACKUP_DIR}/app.db" ]]; then
    mkdir -p "${DATA_DIR}"
    rm -f "${DATA_DIR}/app.db-wal" "${DATA_DIR}/app.db-shm"
    cp -f "${BACKUP_DIR}/app.db" "${DATA_DIR}/app.db"
    echo "[OK] SQLite 数据库已恢复: ${DATA_DIR}/app.db"
elif [[ "${DB_URL_LOWER}" == postgres* && -f "${BACKUP_DIR}/portal_pg.dump" ]]; then
    command -v pg_restore >/dev/null 2>&1 || { echo "[ERROR] 未安装 pg_restore" >&2; exit 1; }
    PG_URI="$(printf '%s' "${DB_URL}" | sed -E 's#^postgresql\+[^:]+://#postgresql://#')"
    pg_restore --clean --if-exists --dbname="${PG_URI}" "${BACKUP_DIR}/portal_pg.dump"
    echo "[OK] PostgreSQL 数据库已恢复"
fi

if [[ "${RESTORE_ENV}" -eq 1 && -f "${BACKUP_DIR}/env.backup" ]]; then
    cp -f "${BACKUP_DIR}/env.backup" "${ENV_FILE}"
    echo "[OK] .env 配置已恢复"
fi

echo "=== [4/5] 重新启动服务 ==="
"${COMPOSE_CMD[@]}" up -d portal-backend portal-nginx

echo "=== [5/5] 验证回退后健康检查 ==="
READY=0
for _ in $(seq 1 30); do
    if curl -fsS --max-time 5 "http://127.0.0.1:${HTTP_PORT}/health" >/dev/null 2>&1; then
        READY=1
        break
    fi
    sleep 2
done
if [[ "${READY}" -ne 1 ]]; then
    echo "[ERROR] 回退后 /health 未就绪！回退前现场已保留于: ${PRE_DIR}" >&2
    exit 1
fi

echo "[SUCCESS] 回退成功且服务健康！回退前快照保留于: ${PRE_DIR}"
