<#
.SYNOPSIS
    一键备份 BidVolt 官网标讯库、环境配置与客户端版本元数据（Windows / 3090）。
.DESCRIPTION
    SQLite 模式通过在线 sqlite3.backup() API 生成一致快照（兼容 WAL 模式），
    PostgreSQL 模式调用 pg_dump 导出；同时备份 .env、client_packages/manifest.json 与校验清单。
#>
[CmdletBinding()]
param(
    [string]$EnvFile = "",
    [string]$BackupRoot = "",
    [int]$KeepCount = 14
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DockerDir = Split-Path -Parent $ScriptDir
$ComposeFile = Join-Path $DockerDir "docker-compose.yml"

if ([string]::IsNullOrWhiteSpace($EnvFile)) {
    $EnvFile = Join-Path $DockerDir ".env"
}
if ([string]::IsNullOrWhiteSpace($BackupRoot)) {
    $BackupRoot = Join-Path $DockerDir "backups"
}
if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
    throw "未找到环境文件: $EnvFile"
}

$EnvMap = @{}
foreach ($line in Get-Content -LiteralPath $EnvFile -Encoding UTF8) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith("#")) { continue }
    $idx = $t.IndexOf("=")
    if ($idx -lt 1) { continue }
    $k = $t.Substring(0, $idx).Trim()
    $v = $t.Substring($idx + 1).Trim().Trim('"').Trim("'")
    $EnvMap[$k] = $v
}

function Resolve-VolumePath {
    param([string]$RawPath)
    if ([System.IO.Path]::IsPathRooted($RawPath)) { return $RawPath }
    return [System.IO.Path]::GetFullPath((Join-Path $DockerDir $RawPath))
}

$Timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$TargetDir = Join-Path $BackupRoot $Timestamp
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

$DbUrl = if ($EnvMap["DATABASE_URL"]) { $EnvMap["DATABASE_URL"] } else { "sqlite:////data/db/app.db" }
$DataDir = Resolve-VolumePath -RawPath $(if ($EnvMap["PORTAL_DATA_DIR"]) { $EnvMap["PORTAL_DATA_DIR"] } else { "./volumes/db" })
$PkgDir = Resolve-VolumePath -RawPath $(if ($EnvMap["PORTAL_CLIENT_PACKAGES_DIR"]) { $EnvMap["PORTAL_CLIENT_PACKAGES_DIR"] } else { "./volumes/client_packages" })

Write-Host "=== 开始备份至 $TargetDir ===" -ForegroundColor Cyan

# 1. 备份配置文件
Copy-Item -LiteralPath $EnvFile -Destination (Join-Path $TargetDir "env.backup") -Force

# 2. 备份标讯库与客户端版本元数据
if ($DbUrl.ToLowerInvariant().StartsWith("sqlite")) {
    $SrcDb = Join-Path $DataDir "app.db"
    $DstDb = Join-Path $TargetDir "app.db"
    if (Test-Path -LiteralPath $SrcDb -PathType Leaf) {
        if (Get-Command python -ErrorAction SilentlyContinue) {
            python -c "import sqlite3, sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()" $SrcDb $DstDb
            if ($LASTEXITCODE -ne 0) { throw "SQLite 在线备份失败" }
        } else {
            Copy-Item -LiteralPath $SrcDb -Destination $DstDb -Force
        }
        Write-Host "[OK] SQLite 一致性快照已备份: $DstDb" -ForegroundColor Green
    } else {
        Write-Host "[WARN] 未找到 SQLite 文件 $SrcDb，跳过数据库文件备份" -ForegroundColor Yellow
    }
} elseif ($DbUrl.ToLowerInvariant().StartsWith("postgres")) {
    if (-not (Get-Command pg_dump -ErrorAction SilentlyContinue)) {
        throw "DATABASE_URL 为 PostgreSQL，但宿主机未安装 pg_dump。"
    }
    $PgUri = $DbUrl -replace '^postgresql\+[^:]+://', 'postgresql://'
    $DstDump = Join-Path $TargetDir "portal_pg.dump"
    & pg_dump --format=custom --file=$DstDump $PgUri
    if ($LASTEXITCODE -ne 0) { throw "pg_dump 备份失败" }
    Write-Host "[OK] PostgreSQL 逻辑备份已完成: $DstDump" -ForegroundColor Green
}

# 3. 备份安装包元数据清单
$ManifestSrc = Join-Path $PkgDir "manifest.json"
if (Test-Path -LiteralPath $ManifestSrc -PathType Leaf) {
    Copy-Item -LiteralPath $ManifestSrc -Destination (Join-Path $TargetDir "client_packages_manifest.json") -Force
}

# 4. 备份 Compose 展开配置快照（脱敏外仅做运维留档）
if (Get-Command docker -ErrorAction SilentlyContinue) {
    $ComposeSnap = Join-Path $TargetDir "compose.resolved.yml"
    docker compose --env-file $EnvFile -f $ComposeFile config > $ComposeSnap 2>$null
}

# 5. 生成 SHA-256 校验清单
$ChecksumLines = @()
foreach ($f in Get-ChildItem -LiteralPath $TargetDir -File | Sort-Object Name) {
    $h = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $ChecksumLines += "$h  $($f.Name)"
}
$ChecksumLines | Set-Content -LiteralPath (Join-Path $TargetDir "checksums.sha256") -Encoding UTF8

# 6. 保留最近 N 份备份
if ($KeepCount -gt 0) {
    $AllBackups = Get-ChildItem -LiteralPath $BackupRoot -Directory | Sort-Object Name -Descending
    $ToRemove = $AllBackups | Select-Object -Skip $KeepCount
    foreach ($old in $ToRemove) {
        Remove-Item -LiteralPath $old.FullName -Recurse -Force
        Write-Host "[INFO] 已清理过期备份: $($old.Name)"
    }
}

Write-Host "[SUCCESS] 备份完成: $TargetDir" -ForegroundColor Green
