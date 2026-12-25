#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 将 BidCopilot 客户端安装包复制到 Docker 外挂卷目录并校验 SHA-256（幂等）
# 校验优先级为 --expected-sha256、CLIENT_PACKAGE_SHA256、安装包同目录摘要文件。
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${DOCKER_DIR}/../.." && pwd)"

VERSION="1.1.1"
SOURCE_FILE=""
TARGET_DIR="${DOCKER_DIR}/volumes/client_packages"
EXPECTED_SHA256="${CLIENT_PACKAGE_SHA256:-}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --version)         VERSION="$2"; shift 2 ;;
        --source)          SOURCE_FILE="$2"; shift 2 ;;
        --target-dir)      TARGET_DIR="$2"; shift 2 ;;
        --expected-sha256) EXPECTED_SHA256="$2"; shift 2 ;;
        -h|--help)
            echo "用法: $0 [--version 1.1.1] [--source <path>] [--target-dir <dir>] [--expected-sha256 <hash>]"
            exit 0
            ;;
        *)
            echo "[ERROR] 未知参数: $1" >&2
            exit 1
            ;;
    esac
done

if [[ ! "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "[ERROR] 无效的客户端版本号" >&2
    exit 1
fi
if [[ -z "${SOURCE_FILE}" ]]; then
    SOURCE_FILE="${REPO_ROOT}/deliverables/BidCopilot_${VERSION}/BidCopilot_Setup_${VERSION}.exe"
fi

if [[ ! -f "${SOURCE_FILE}" ]]; then
    echo "[ERROR] 未找到源安装包文件: ${SOURCE_FILE}" >&2
    exit 1
fi

calc_sha256() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print tolower($1)}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print tolower($1)}'
    else
        python3 -c 'import hashlib, sys; h=hashlib.sha256(); fh=open(sys.argv[1],"rb"); [h.update(c) for c in iter(lambda: fh.read(1048576), b"")]; print(h.hexdigest())' "$1"
    fi
}

if [[ -z "${EXPECTED_SHA256}" ]]; then
    for sidecar in "${SOURCE_FILE}.sha256" "${SOURCE_FILE%.*}.sha256"; do
        if [[ -f "$sidecar" ]]; then
            EXPECTED_SHA256="$(awk 'NR == 1 {print $1; exit}' "$sidecar" | sed $'s/^\xef\xbb\xbf//;s/\\r$//')"
            if [[ ! "$EXPECTED_SHA256" =~ ^[0-9a-fA-F]{64}$ ]]; then
                echo "[ERROR] 无效的 SHA-256 文件: $sidecar" >&2
                exit 1
            fi
            break
        fi
    done
fi

EXPECTED_NORM="$(printf '%s' "${EXPECTED_SHA256}" | tr '[:upper:]' '[:lower:]')"
SOURCE_HASH="$(calc_sha256 "${SOURCE_FILE}")"
if [[ -n "${EXPECTED_NORM}" && "${SOURCE_HASH}" != "${EXPECTED_NORM}" ]]; then
    echo "[ERROR] 源安装包 SHA-256 不匹配！期望=${EXPECTED_NORM} 实际=${SOURCE_HASH}" >&2
    exit 1
fi

mkdir -p "${TARGET_DIR}"
FILE_NAME="BidCopilot_Setup_${VERSION}.exe"
TARGET_FILE="${TARGET_DIR}/${FILE_NAME}"

NEED_COPY=1
if [[ -f "${TARGET_FILE}" ]]; then
    EXISTING_HASH="$(calc_sha256 "${TARGET_FILE}")"
    if [[ "${EXISTING_HASH}" == "${SOURCE_HASH}" ]]; then
        NEED_COPY=0
        echo "[OK] 目标安装包已存在且 SHA-256 一致，跳过复制: ${TARGET_FILE}"
    fi
fi

if [[ "${NEED_COPY}" -eq 1 ]]; then
    TMP_FILE="${TARGET_FILE}.tmp.$$"
    trap 'rm -f "${TMP_FILE}"' EXIT
    cp -f "${SOURCE_FILE}" "${TMP_FILE}"
    TMP_HASH="$(calc_sha256 "${TMP_FILE}")"
    if [[ "${TMP_HASH}" != "${SOURCE_HASH}" ]]; then
        echo "[ERROR] 复制后 SHA-256 校验失败！期望=${SOURCE_HASH} 实际=${TMP_HASH}" >&2
        exit 1
    fi
    chmod 0644 "${TMP_FILE}"
    mv -f "${TMP_FILE}" "${TARGET_FILE}"
    trap - EXIT
    echo "[OK] 安装包已原子写入并校验通过: ${TARGET_FILE}"
fi

FILE_SIZE="$(wc -c < "${TARGET_FILE}" | tr -d ' ')"
UPDATED_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
MANIFEST_PATH="${TARGET_DIR}/manifest.json"
cat > "${MANIFEST_PATH}" <<EOF
{
  "version": "${VERSION}",
  "filename": "${FILE_NAME}",
  "file_size": ${FILE_SIZE},
  "sha256": "${SOURCE_HASH}",
  "updated_at": "${UPDATED_AT}"
}
EOF

echo "[INFO] version=${VERSION} size=${FILE_SIZE} sha256=${SOURCE_HASH}"
echo "[INFO] 清单已更新: ${MANIFEST_PATH}"
