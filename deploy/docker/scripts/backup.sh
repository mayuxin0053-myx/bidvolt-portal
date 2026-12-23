#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 一键备份 BidVolt 官网标讯库、环境配置与客户端版本元数据（Linux 云端）
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
COMPOSE_FILE="${DOCKER_DIR}/docker-compose.yml"

ENV_FILE="${DOCKER_DIR}/.env"
BACKUP_ROOT="${DOCKER_DIR}/backups"
KEEP_COUNT=14

while [[ $# -gt 0 ]]; do
    case "$1" in
        --env-file)    ENV_FILE="$2"; shift 2 ;;
        --backup-root) BACKUP_ROOT="$2"; shift 2 ;;
        --keep)        KEEP_COUNT="$2"; shift 2 ;;
        -h|--help)
            echo "用法: $0 [--env-file .env] [--backup-root ./backups] [--keep 14]"
            exit 0
            ;;
        *)
            echo "[ERROR] 未知参数: $1" >&2
            exit 1
            ;;
    esac
done

[[ -f "${ENV_FILE}" ]] || { echo "[ERROR] 环境文件不存在: ${ENV_FILE}" >&2; exit 1; }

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

DB_URL="$(read_env_val DATABASE_URL)"
DB_URL="${DB_URL:-sqlite:////data/db/app.db}"
DATA_DIR_RAW="$(read_env_val PORTAL_DATA_DIR)"
PKG_DIR_RAW="$(read_env_val PORTAL_CLIENT_PACKAGES_DIR)"
DATA_DIR="$(resolve_dir "${DATA_DIR_RAW:-./volumes/db}")"
PKG_DIR="$(resolve_dir "${PKG_DIR_RAW:-./volumes/client_packages}")"

TS="$(date +"%Y%m%d_%H%M%S")"
TARGET_DIR="${BACKUP_ROOT}/${TS}"
mkdir -p "${TARGET_DIR}"

echo "=== 开始备份至 ${TARGET_DIR} ==="

cp -f "${ENV_FILE}" "${TARGET_DIR}/env.backup"
chmod 0600 "${TARGET_DIR}/env.backup"

DB_URL_LOWER="$(printf '%s' "${DB_URL}" | tr '[:upper:]' '[:lower:]')"
if [[ "${DB_URL_LOWER}" == sqlite* ]]; then
    SRC_DB="${DATA_DIR}/app.db"
    DST_DB="${TARGET_DIR}/app.db"
    if [[ -f "${SRC_DB}" ]]; then
        if command -v python3 >/dev/null 2>&1; then
            python3 -c 'import sqlite3, sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()' "${SRC_DB}" "${DST_DB}"
        else
            cp -f "${SRC_DB}" "${DST_DB}"
        fi
        echo "[OK] SQLite 一致性快照已备份: ${DST_DB}"
    else
        echo "[WARN] 未找到 SQLite 文件 ${SRC_DB}，跳过数据库文件备份"
    fi
elif [[ "${DB_URL_LOWER}" == postgres* ]]; then
    command -v pg_dump >/dev/null 2>&1 || { echo "[ERROR] 未安装 pg_dump" >&2; exit 1; }
    PG_URI="$(printf '%s' "${DB_URL}" | sed -E 's#^postgresql\+[^:]+://#postgresql://#')"
    pg_dump --format=custom --file="${TARGET_DIR}/portal_pg.dump" "${PG_URI}"
    echo "[OK] PostgreSQL 逻辑备份已完成: ${TARGET_DIR}/portal_pg.dump"
fi

if [[ -f "${PKG_DIR}/manifest.json" ]]; then
    cp -f "${PKG_DIR}/manifest.json" "${TARGET_DIR}/client_packages_manifest.json"
fi

if command -v docker >/dev/null 2>&1; then
    docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" config > "${TARGET_DIR}/compose.resolved.yml" 2>/dev/null || true
fi

(
    cd "${TARGET_DIR}"
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum ./* > checksums.sha256
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 ./* > checksums.sha256
    fi
)

if [[ "${KEEP_COUNT}" -gt 0 ]]; then
    mapfile -t OLD_DIRS < <(ls -1dt "${BACKUP_ROOT}"/[0-9]* 2>/dev/null | tail -n +"$((KEEP_COUNT + 1))" || true)
    for d in "${OLD_DIRS[@]:-}"; do
        [[ -n "${d}" && -d "${d}" ]] || continue
        rm -rf "${d}"
        echo "[INFO] 已清理过期备份: $(basename "${d}")"
    done
fi

echo "[SUCCESS] 备份完成: ${TARGET_DIR}"
