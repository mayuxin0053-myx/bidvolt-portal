<#
.SYNOPSIS
    将 BidCopilot 客户端安装包复制到 Docker 外挂卷目录并校验 SHA-256（幂等）。
.DESCRIPTION
    默认读取仓库 deliverables/BidCopilot_1.1.1/BidCopilot_Setup_1.1.1.exe，
    复制到 deploy/docker/volumes/client_packages/，并核对期望 SHA-256。
    校验优先级为 -ExpectedSha256、CLIENT_PACKAGE_SHA256、安装包同目录摘要文件。
#>
[CmdletBinding()]
param(
    [string]$Version = "1.1.1",
    [string]$SourceFile = "",
    [string]$TargetDir = "",
    [string]$ExpectedSha256 = "$env:CLIENT_PACKAGE_SHA256"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DockerDir = Split-Path -Parent $ScriptDir
$RepoRoot = Split-Path -Parent (Split-Path -Parent $DockerDir)

if ([string]::IsNullOrWhiteSpace($SourceFile)) {
    $SourceFile = Join-Path $RepoRoot "deliverables\BidCopilot_$Version\BidCopilot_Setup_$Version.exe"
}
if ([string]::IsNullOrWhiteSpace($TargetDir)) {
    $TargetDir = Join-Path $DockerDir "volumes\client_packages"
}

if (-not (Test-Path -LiteralPath $SourceFile -PathType Leaf)) {
    throw "未找到源安装包文件: $SourceFile"
}

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "无效的客户端版本号" }
$ExpectedNorm = $ExpectedSha256.Trim().ToLowerInvariant()
if (-not $ExpectedNorm) {
    foreach ($sidecar in @("$SourceFile.sha256", [IO.Path]::ChangeExtension($SourceFile, ".sha256"))) {
        if (Test-Path -LiteralPath $sidecar -PathType Leaf) {
            $line = Get-Content -LiteralPath $sidecar -Encoding UTF8 -TotalCount 1
            if ($line -notmatch '^\s*([0-9a-f]{64})(?:\s|$)') { throw "无效的 SHA-256 文件: $sidecar" }
            $ExpectedNorm = $Matches[1].ToLowerInvariant()
            break
        }
    }
}
$SourceHash = (Get-FileHash -LiteralPath $SourceFile -Algorithm SHA256).Hash.ToLowerInvariant()
if ($ExpectedNorm -and ($SourceHash -ne $ExpectedNorm)) {
    throw "源安装包 SHA-256 不匹配！期望: $ExpectedNorm，实际: $SourceHash"
}

if (-not (Test-Path -LiteralPath $TargetDir -PathType Container)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

$FileName = "BidCopilot_Setup_$Version.exe"
$TargetFile = Join-Path $TargetDir $FileName
$NeedCopy = $true

if (Test-Path -LiteralPath $TargetFile -PathType Leaf) {
    $ExistingHash = (Get-FileHash -LiteralPath $TargetFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ExistingHash -eq $SourceHash) {
        $NeedCopy = $false
        Write-Host "[OK] 目标安装包已存在且 SHA-256 一致，跳过复制: $TargetFile" -ForegroundColor Green
    }
}

if ($NeedCopy) {
    $TempFile = "$TargetFile.tmp.$PID"
    try {
        Copy-Item -LiteralPath $SourceFile -Destination $TempFile -Force
        $TempHash = (Get-FileHash -LiteralPath $TempFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($TempHash -ne $SourceHash) {
            throw "复制后 SHA-256 校验失败！期望: $SourceHash，实际: $TempHash"
        }
        Move-Item -LiteralPath $TempFile -Destination $TargetFile -Force
        Write-Host "[OK] 安装包已原子写入并校验通过: $TargetFile" -ForegroundColor Green
    } finally {
        if (Test-Path -LiteralPath $TempFile) {
            Remove-Item -LiteralPath $TempFile -Force -ErrorAction SilentlyContinue
        }
    }
}

$FileInfo = Get-Item -LiteralPath $TargetFile
$Manifest = [ordered]@{
    version    = $Version
    filename   = $FileName
    file_size  = [int64]$FileInfo.Length
    sha256     = $SourceHash
    updated_at = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}
$ManifestPath = Join-Path $TargetDir "manifest.json"
$Manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ManifestPath -Encoding UTF8

Write-Host "[INFO] version=$Version size=$($FileInfo.Length) sha256=$SourceHash"
Write-Host "[INFO] 清单已更新: $ManifestPath"
