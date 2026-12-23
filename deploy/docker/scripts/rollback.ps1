<#
.SYNOPSIS
    一键回退 BidVolt 官网数据库与配置到指定备份点（Windows / 3090）。
.DESCRIPTION
    回退前自动核验备份集 SHA-256，并将当前现网状态留存至 backups/pre-rollback-<时间>/，
    然后停服恢复数据库与 .env，重新拉起服务并验证 /health。
#>
[CmdletBinding()]
param(
    [string]$BackupDir = "",
    [string]$EnvFile = "",
    [string]$ProjectName = "",
    [switch]$RestoreEnv,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DockerDir = Split-Path -Parent $ScriptDir
$ComposeFile = Join-Path $DockerDir "docker-compose.yml"
$BackupRoot = Join-Path $DockerDir "backups"

if ([string]::IsNullOrWhiteSpace($EnvFile)) {
    $EnvFile = Join-Path $DockerDir ".env"
}

if ([string]::IsNullOrWhiteSpace($BackupDir)) {
    if (-not (Test-Path -LiteralPath $BackupRoot -PathType Container)) {
        throw "未找到备份目录: $BackupRoot"
    }
    $Latest = Get-ChildItem -LiteralPath $BackupRoot -Directory | Where-Object { $_.Name -match '^\d{8}_\d{6}$' } | Sort-Object Name -Descending | Select-Object -First 1
    if ($null -eq $Latest) {
        throw "备份目录 $BackupRoot 中没有可用的备份快照。"
    }
    $BackupDir = $Latest.FullName
}

if (-not (Test-Path -LiteralPath $BackupDir -PathType Container)) {
    throw "指定备份目录不存在: $BackupDir"
}

Write-Host "=== [1/5] 校验备份集完整性: $BackupDir ===" -ForegroundColor Cyan
$ChecksumFile = Join-Path $BackupDir "checksums.sha256"
if (Test-Path -LiteralPath $ChecksumFile -PathType Leaf) {
    foreach ($line in Get-Content -LiteralPath $ChecksumFile -Encoding UTF8) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $parts = $line -split '\s+', 2
        if ($parts.Count -lt 2) { continue }
        $expected = $parts[0].Trim().ToLowerInvariant()
        $fname = $parts[1].Trim().TrimStart("./").TrimStart(".\")
        if ($fname -eq "checksums.sha256") { continue }
        $fpath = Join-Path $BackupDir $fname
        if (-not (Test-Path -LiteralPath $fpath -PathType Leaf)) {
            throw "备份文件缺失: $fpath"
        }
        $actual = (Get-FileHash -LiteralPath $fpath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $expected) {
            throw "备份文件校验损坏: $fname（期望 $expected，实际 $actual）"
        }
    }
    Write-Host "[OK] 备份集 SHA-256 校验全部通过" -ForegroundColor Green
}

if (-not $Force) {
    $confirm = Read-Host "确认将官网恢复到备份点 [$BackupDir]？输入 YES 继续"
    if ($confirm -ne "YES") {
        Write-Host "[ABORT] 已取消回退" -ForegroundColor Yellow
        exit 0
    }
}

$EnvMap = @{}
if (Test-Path -LiteralPath $EnvFile -PathType Leaf) {
    foreach ($line in Get-Content -LiteralPath $EnvFile -Encoding UTF8) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith("#")) { continue }
        $idx = $t.IndexOf("=")
        if ($idx -lt 1) { continue }
        $EnvMap[$t.Substring(0, $idx).Trim()] = $t.Substring($idx + 1).Trim().Trim('"').Trim("'")
    }
}

function Resolve-VolumePath {
    param([string]$RawPath)
    if ([System.IO.Path]::IsPathRooted($RawPath)) { return $RawPath }
    return [System.IO.Path]::GetFullPath((Join-Path $DockerDir $RawPath))
}

$EffectiveProject = if ($ProjectName) { $ProjectName } elseif ($EnvMap["COMPOSE_PROJECT_NAME"]) { $EnvMap["COMPOSE_PROJECT_NAME"] } else { "bidvolt-portal" }
$DataDir = Resolve-VolumePath -RawPath $(if ($EnvMap["PORTAL_DATA_DIR"]) { $EnvMap["PORTAL_DATA_DIR"] } else { "./volumes/db" })
$DbUrl = if ($EnvMap["DATABASE_URL"]) { $EnvMap["DATABASE_URL"] } else { "sqlite:////data/db/app.db" }
$HttpPort = if ($EnvMap["PORTAL_HTTP_PORT"]) { [int]$EnvMap["PORTAL_HTTP_PORT"] } else { 18088 }

Write-Host "=== [2/5] 停止运行中的服务并留存回退前快照 ===" -ForegroundColor Cyan
$ComposeArgs = @("compose", "-p", $EffectiveProject, "--env-file", $EnvFile, "-f", $ComposeFile)
& docker @ComposeArgs --profile scraper stop portal-scraper portal-backend 2>$null

$PreDir = Join-Path $BackupRoot ("pre-rollback-" + (Get-Date -Format "yyyyMMdd_HHmmss"))
New-Item -ItemType Directory -Path $PreDir -Force | Out-Null
if (Test-Path -LiteralPath $EnvFile) { Copy-Item -LiteralPath $EnvFile -Destination (Join-Path $PreDir "env.before") -Force }
$LiveDb = Join-Path $DataDir "app.db"
if (Test-Path -LiteralPath $LiveDb) { Copy-Item -LiteralPath $LiveDb -Destination (Join-Path $PreDir "app.db.before") -Force }

Write-Host "=== [3/5] 恢复数据库与配置 ===" -ForegroundColor Cyan
$BackupSqlite = Join-Path $BackupDir "app.db"
$BackupPg = Join-Path $BackupDir "portal_pg.dump"

if ($DbUrl.ToLowerInvariant().StartsWith("sqlite") -and (Test-Path -LiteralPath $BackupSqlite -PathType Leaf)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    Remove-Item -LiteralPath (Join-Path $DataDir "app.db-wal") -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $DataDir "app.db-shm") -Force -ErrorAction SilentlyContinue
    Copy-Item -LiteralPath $BackupSqlite -Destination $LiveDb -Force
    Write-Host "[OK] SQLite 数据库已恢复: $LiveDb" -ForegroundColor Green
} elseif ($DbUrl.ToLowerInvariant().StartsWith("postgres") -and (Test-Path -LiteralPath $BackupPg -PathType Leaf)) {
    if (-not (Get-Command pg_restore -ErrorAction SilentlyContinue)) {
        throw "未安装 pg_restore，无法恢复 PostgreSQL 备份。"
    }
    $PgUri = $DbUrl -replace '^postgresql\+[^:]+://', 'postgresql://'
    & pg_restore --clean --if-exists --dbname=$PgUri $BackupPg
    if ($LASTEXITCODE -ne 0) { throw "pg_restore 执行失败" }
    Write-Host "[OK] PostgreSQL 数据库已恢复" -ForegroundColor Green
}

if ($RestoreEnv) {
    $BackupEnv = Join-Path $BackupDir "env.backup"
    if (Test-Path -LiteralPath $BackupEnv -PathType Leaf) {
        Copy-Item -LiteralPath $BackupEnv -Destination $EnvFile -Force
        Write-Host "[OK] .env 配置已恢复" -ForegroundColor Green
    }
}

Write-Host "=== [4/5] 重新启动服务 ===" -ForegroundColor Cyan
& docker @ComposeArgs up -d portal-backend portal-nginx
if ($LASTEXITCODE -ne 0) { throw "重启服务失败" }

Write-Host "=== [5/5] 验证回退后健康检查 ===" -ForegroundColor Cyan
$Ready = $false
for ($i = 0; $i -lt 30; $i++) {
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$HttpPort/health" -UseBasicParsing -TimeoutSec 5
        if ($r.StatusCode -eq 200) { $Ready = $true; break }
    } catch { }
    Start-Sleep -Seconds 2
}
if (-not $Ready) {
    throw "回退后 /health 未就绪，请检查日志！回退前现场已保留于: $PreDir"
}

Write-Host "[SUCCESS] 回退成功且服务健康！回退前快照保留于: $PreDir" -ForegroundColor Green
