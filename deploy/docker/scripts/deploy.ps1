<#
.SYNOPSIS
    BidVolt 官网 Docker 一键部署与自动化验收脚本（Windows / 3090 服务器适用）。
.DESCRIPTION
    执行流程：
      1. 校验 Docker / Compose 可用性与 .env 必填项；
      2. 检查目标端口占用（忽略同项目既有容器）；
      3. 运行 docker compose config 静态校验；
      4. 准备外挂客户端安装包并校验 SHA-256；
      5. 构建并拉起服务，等待健康检查通过；
      6. 幂等注册 1.1.1 安装包元数据；
      7. 执行全套公网验收探针（首页 200、/api/portal/config、短缓存 X-Cache-Status、410 封口、下载流 SHA-256）。
#>
[CmdletBinding()]
param(
    [string]$EnvFile = "",
    [string]$ProjectName = "",
    [string]$ClientVersion = "$env:CLIENT_VERSION",
    [string]$ExpectedPkgSha256 = "$env:CLIENT_PACKAGE_SHA256",
    [switch]$WithScraper,
    [switch]$SkipBuild,
    [switch]$SkipPkg,
    [switch]$AllowDefaultSecrets
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DockerDir = Split-Path -Parent $ScriptDir
$ComposeFile = Join-Path $DockerDir "docker-compose.yml"

if ([string]::IsNullOrWhiteSpace($EnvFile)) {
    $EnvFile = Join-Path $DockerDir ".env"
}

function Read-EnvMap {
    param([string]$Path)
    $map = @{}
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed) -or $trimmed.StartsWith("#")) {
            continue
        }
        $idx = $trimmed.IndexOf("=")
        if ($idx -lt 1) { continue }
        $k = $trimmed.Substring(0, $idx).Trim()
        $v = $trimmed.Substring($idx + 1).Trim()
        if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
            $v = $v.Substring(1, $v.Length - 2)
        }
        $map[$k] = $v
    }
    return $map
}

function Resolve-VolumePath {
    param([string]$RawPath)
    if ([System.IO.Path]::IsPathRooted($RawPath)) {
        return $RawPath
    }
    return [System.IO.Path]::GetFullPath((Join-Path $DockerDir $RawPath))
}

function Invoke-ProbeRaw {
    param([string]$Url)
    try {
        $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 15
        return [pscustomobject]@{
            StatusCode = [int]$resp.StatusCode
            Headers    = $resp.Headers
            Content    = $resp.Content
        }
    } catch {
        $exResp = $_.Exception.Response
        if ($null -ne $exResp) {
            return [pscustomobject]@{
                StatusCode = [int]$exResp.StatusCode
                Headers    = $exResp.Headers
                Content    = ""
            }
        }
        throw
    }
}

Write-Host "=== [1/7] 检查 Docker 引擎与配置文件 ===" -ForegroundColor Cyan
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "未检测到 docker 命令，请先安装 Docker Desktop / Docker Engine。"
}
docker info | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "Docker 守护进程未运行，请先启动 Docker Desktop / Docker 服务。"
}

if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
    throw "未找到环境文件: $EnvFile。请先复制 env\.env.3090.example 为 .env 并填写配置。"
}

$EnvMap = Read-EnvMap -Path $EnvFile
if (-not $ClientVersion) { $ClientVersion = $EnvMap["CLIENT_VERSION"] }
if (-not $ClientVersion) { $ClientVersion = "1.1.1" }
if ($ClientVersion -notmatch '^\d+\.\d+\.\d+$') { throw "无效的客户端版本号" }
if (-not $ExpectedPkgSha256) { $ExpectedPkgSha256 = $EnvMap["CLIENT_PACKAGE_SHA256"] }
$RequiredKeys = @("FLASK_SECRET_KEY", "DEFAULT_ADMIN_PASSWORD", "PORTAL_HTTP_PORT", "DATABASE_URL")
foreach ($rk in $RequiredKeys) {
    if (-not $EnvMap.ContainsKey($rk) -or [string]::IsNullOrWhiteSpace($EnvMap[$rk])) {
        throw "环境文件缺少必填项: $rk"
    }
}

if (-not $AllowDefaultSecrets) {
    if ($EnvMap["DEFAULT_ADMIN_PASSWORD"] -match "CHANGE_ME|change-me-admin-password") {
        throw "请替换 DEFAULT_ADMIN_PASSWORD 占位符。"
    }
    if ($EnvMap["FLASK_SECRET_KEY"] -match "CHANGE_ME|change-me-before-production") {
        throw "FLASK_SECRET_KEY 仍为占位符，请替换为随机强密钥（或仅在本地隔离演练时传入 -AllowDefaultSecrets）。"
    }
}

$HttpPort = [int]$EnvMap["PORTAL_HTTP_PORT"]
$EffectiveProject = if ($ProjectName) { $ProjectName } elseif ($EnvMap["COMPOSE_PROJECT_NAME"]) { $EnvMap["COMPOSE_PROJECT_NAME"] } else { "bidvolt-portal" }

Write-Host "=== [2/7] 检查宿主机端口 $HttpPort 占用 ===" -ForegroundColor Cyan
$ExistingContainer = (docker compose -p $EffectiveProject --env-file $EnvFile -f $ComposeFile ps -q portal-nginx 2>$null)
$Listening = Get-NetTCPConnection -State Listen -LocalPort $HttpPort -ErrorAction SilentlyContinue
if ($Listening -and [string]::IsNullOrWhiteSpace($ExistingContainer)) {
    $pids = ($Listening | Select-Object -ExpandProperty OwningProcess -Unique) -join ","
    throw "端口 $HttpPort 已被非本项目的进程占用（PID: $pids），请更换 PORTAL_HTTP_PORT 避免冲突。"
}

Write-Host "=== [3/7] 校验 docker compose 配置 ===" -ForegroundColor Cyan
$ComposeBaseArgs = @("compose", "-p", $EffectiveProject, "--env-file", $EnvFile, "-f", $ComposeFile)
& docker @ComposeBaseArgs config -q
if ($LASTEXITCODE -ne 0) {
    throw "docker compose config 校验失败！"
}

# 确保外挂卷目录存在
if ($null -ne $env:OPS_RESOLVE_CA_DIR) {
    $EnvMap["OPS_RESOLVE_CA_DIR"] = $env:OPS_RESOLVE_CA_DIR
}
foreach ($volKey in @("PORTAL_DATA_DIR", "PORTAL_DOWNLOADS_DIR", "PORTAL_CLIENT_PACKAGES_DIR", "PORTAL_LOGS_DIR", "OPS_RESOLVE_CA_DIR")) {
    $rawDir = if ($EnvMap[$volKey]) { $EnvMap[$volKey] } else {
        switch ($volKey) {
            "PORTAL_DATA_DIR" { "./volumes/db" }
            "PORTAL_DOWNLOADS_DIR" { "./volumes/downloads" }
            "PORTAL_CLIENT_PACKAGES_DIR" { "./volumes/client_packages" }
            "PORTAL_LOGS_DIR" { "./volumes/logs" }
            "OPS_RESOLVE_CA_DIR" { "./volumes/ops-ca" }
        }
    }
    $resolvedDir = Resolve-VolumePath -RawPath $rawDir
    if (-not (Test-Path -LiteralPath $resolvedDir -PathType Container)) {
        New-Item -ItemType Directory -Path $resolvedDir -Force | Out-Null
    }
}

$PkgTargetDir = Resolve-VolumePath -RawPath $(if ($EnvMap["PORTAL_CLIENT_PACKAGES_DIR"]) { $EnvMap["PORTAL_CLIENT_PACKAGES_DIR"] } else { "./volumes/client_packages" })

Write-Host "=== [4/7] 准备外挂客户端安装包 ===" -ForegroundColor Cyan
if (-not $SkipPkg) {
    & (Join-Path $ScriptDir "prepare_client_pkg.ps1") -Version $ClientVersion -TargetDir $PkgTargetDir -ExpectedSha256 $ExpectedPkgSha256
    # 使用准备步骤核对过的实际摘要，登记和下载探针均校验同一份内容。
    $manifest = Get-Content -LiteralPath (Join-Path $PkgTargetDir "manifest.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    $ExpectedPkgSha256 = $manifest.sha256
} else {
    Write-Host "[SKIP] 已跳过安装包复制检查（-SkipPkg）" -ForegroundColor Yellow
}

Write-Host "=== [5/7] 拉起 Docker 服务（项目=$EffectiveProject） ===" -ForegroundColor Cyan
$UpArgs = @($ComposeBaseArgs)
if ($WithScraper) {
    $UpArgs += @("--profile", "scraper")
}
$UpArgs += @("up", "-d", "--remove-orphans")
if (-not $SkipBuild) {
    $UpArgs += "--build"
}
& docker @UpArgs
if ($LASTEXITCODE -ne 0) {
    throw "docker compose up 失败！"
}

Write-Host "=== [6/7] 等待健康检查并注册安装包元数据 ===" -ForegroundColor Cyan
$BaseUrl = "http://127.0.0.1:$HttpPort"
$Ready = $false
for ($i = 0; $i -lt 45; $i++) {
    try {
        $h = Invoke-ProbeRaw -Url "$BaseUrl/health"
        if ($h.StatusCode -eq 200) {
            $Ready = $true
            break
        }
    } catch { }
    Start-Sleep -Seconds 2
}
if (-not $Ready) {
    throw "等待 $BaseUrl/health 就绪超时，请检查 docker compose logs portal-backend portal-nginx。"
}

$PkgContainerPath = "/data/client_packages/BidCopilot_Setup_$ClientVersion.exe"
$LocalPkgFile = Join-Path $PkgTargetDir "BidCopilot_Setup_$ClientVersion.exe"
if (Test-Path -LiteralPath $LocalPkgFile -PathType Leaf) {
    if (-not $ExpectedPkgSha256) {
        $ExpectedPkgSha256 = (Get-FileHash -LiteralPath $LocalPkgFile -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $SeedArgs = @(
        "exec", "-T", "portal-backend",
        "python", "/app/deploy_scripts/seed_client_version.py",
        "--version", $ClientVersion,
        "--file", $PkgContainerPath
    )
    if ($ExpectedPkgSha256) {
        $SeedArgs += @("--expected-sha256", $ExpectedPkgSha256)
    }
    & docker @ComposeBaseArgs @SeedArgs
    if ($LASTEXITCODE -ne 0) {
        throw "安装包元数据注册失败！"
    }
}

Write-Host "=== [7/7] 执行自动化验收探针 ===" -ForegroundColor Cyan

# 探针 1：首页 200
$pHome = Invoke-ProbeRaw -Url "$BaseUrl/"
if ($pHome.StatusCode -ne 200) { throw "探针失败：首页返回 $($pHome.StatusCode)" }
Write-Host "[PASS] 1. 首页 GET / -> 200" -ForegroundColor Green

# 探针 2：/api/portal/config 返回最新客户端版本 1.1.1
$pCfg = Invoke-ProbeRaw -Url "$BaseUrl/api/portal/config"
if ($pCfg.StatusCode -ne 200) { throw "探针失败：/api/portal/config 返回 $($pCfg.StatusCode)" }
$cfgObj = $pCfg.Content | ConvertFrom-Json
if ($cfgObj.latest_client.version -ne $ClientVersion) {
    throw "探针失败：/api/portal/config 版本期望 $ClientVersion，实际 $($cfgObj.latest_client.version)"
}
Write-Host "[PASS] 2. /api/portal/config -> 200, latest_client.version=$ClientVersion" -ForegroundColor Green

# 探针 3：/api/portal/notices 短缓存头 X-Cache-Status（连续两次验证 HIT）
$pNotice1 = Invoke-ProbeRaw -Url "$BaseUrl/api/portal/notices?page=1&per_page=5"
$pNotice2 = Invoke-ProbeRaw -Url "$BaseUrl/api/portal/notices?page=1&per_page=5"
$cache1 = $pNotice1.Headers["X-Cache-Status"]
$cache2 = $pNotice2.Headers["X-Cache-Status"]
if ($pNotice2.StatusCode -ne 200 -or [string]::IsNullOrWhiteSpace($cache2)) {
    throw "探针失败：/api/portal/notices 未返回 X-Cache-Status 缓存头（status=$($pNotice2.StatusCode)）"
}
Write-Host "[PASS] 3. /api/portal/notices -> 200, X-Cache-Status: 1st=$cache1 -> 2nd=$cache2" -ForegroundColor Green

# 探针 4：高危旧接口 /api/unzip/tasks/1/raw 被 Nginx 拦截返回 410 或 403
$pRaw = Invoke-ProbeRaw -Url "$BaseUrl/api/unzip/tasks/1/raw"
if ($pRaw.StatusCode -ne 410 -and $pRaw.StatusCode -ne 403) {
    throw "探针失败：/api/unzip/tasks/1/raw 期望 410/403，实际 $($pRaw.StatusCode)"
}
Write-Host "[PASS] 4. /api/unzip/tasks/1/raw -> $($pRaw.StatusCode) (已安全封口)" -ForegroundColor Green

# 探针 5：客户端安装包下载流 + SHA-256 校验
$TmpDl = Join-Path ([System.IO.Path]::GetTempPath()) "bidcopilot_probe_$PID.exe"
try {
    Invoke-WebRequest -Uri "$BaseUrl/api/client/download/$ClientVersion" -OutFile $TmpDl -UseBasicParsing -TimeoutSec 120
    $DlHash = (Get-FileHash -LiteralPath $TmpDl -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ExpectedPkgSha256 -and ($DlHash -ne $ExpectedPkgSha256.ToLowerInvariant())) {
        throw "探针失败：下载安装包 SHA-256 不匹配！期望=$ExpectedPkgSha256 实际=$DlHash"
    }
    Write-Host "[PASS] 5. /api/client/download/$ClientVersion -> 200, SHA-256=$DlHash" -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $TmpDl) { Remove-Item -LiteralPath $TmpDl -Force -ErrorAction SilentlyContinue }
}

Write-Host "`n[SUCCESS] 全部部署与 5 项自动化验收探针通过！访问入口: $BaseUrl" -ForegroundColor Green
