# 弈举官网（BidVolt Portal）Docker 生产部署手册

本部署套件位于 `deploy/docker/`，同时适配两套阶段：
- **阶段一（当前）**：部署在 **3090 Windows 服务器**，与运营平台同机联调；
- **阶段二（后期）**：云端 Linux 部署（切换 PostgreSQL + HTTPS 域名 / CDN）。

---

## 一、部署架构

1. **不另建孤岛总账数据库**：
   - 购买咨询与 UKey 下载结果通过官网后端直写运营平台，官网不另存客户记录。
   - 官网自身仅保存**标讯公告库**与**客户端版本元数据**：3090 阶段默认外挂 SQLite（自动启用 WAL 模式防锁冲突），后期只需把 `.env` 中的 `DATABASE_URL` 改为 `postgresql+psycopg://...` 即可无缝切换 PostgreSQL（后端已内置连接池与 `pool_pre_ping`）。
2. **标讯单一采集点红线**：
   - Web 服务容器（`portal-backend`）**强制关闭内置爬虫**（`ENABLE_SCRAPER=0`），杜绝 Gunicorn 多 Worker 重复采集国网。
   - 标讯定时采集（北京时间 `07:10 / 12:10 / 20:10` 及启动执行一次，首次回看 30 天、后续续接检查点）仅由独立的 **`portal-scraper` 单实例容器**运行，且内建文件互斥锁与 `Asia/Shanghai` 固定时区，默认按需通过 `--profile scraper` 启停。
3. **客户端安装包热更新**：
   - `BidCopilot_Setup_1.1.1.exe` **不打包进 Docker 镜像层**，而是挂载宿主机 `volumes/client_packages/` 卷，通过 Flask 校验版本后下发 `X-Accel-Redirect` 交由 Nginx 零拷贝直出（不占 Gunicorn 工作线程）。
   - 后续发布新版本时，只需把新安装包放进挂载目录并跑一次幂等注册脚本，**无需重新构建镜像**。
4. **轻量资源上限（不挤占 3090 其他项目）**：
   - 整套容器内存硬上限合计 **1408 MiB（约 1.38 GB ≤ 1.5 GB）**：`portal-nginx` 256M + `portal-backend` 768M + `portal-scraper` 384M；
   - 默认对外仅暴露 **`18088`** 端口，`portal-backend` 与 `portal-scraper` 不开放宿主机端口，避免与其他服务端口冲突。

---

## 二、文件清单

```text
deploy/docker/
├── Dockerfile.frontend                # Node 20 编译 frontend/ + Nginx 1.27 运行时多阶段镜像
├── Dockerfile.frontend.dockerignore   # 前端构建上下文白名单（排除安装包、后端与本地数据）
├── Dockerfile.backend                 # Python 3.11-slim + Gunicorn + PG 驱动，非 root 运行，含 /health
├── Dockerfile.backend.dockerignore    # 后端构建上下文白名单（严禁打包 .venv / app.db / *.exe）
├── backend-entrypoint.sh              # 容器入口：按角色启动 web / scraper 并由环境变量生成配置
├── docker-compose.yml                 # 完整编排：portal-nginx / portal-backend / portal-scraper
├── .env.example                       # 限流参数片段，列出严格默认值与共享出口覆盖值
├── nginx/
│   └── default.conf.template          # 公网 4 项加固：静态与 3D 缓存、X-Accel 直出、公告短缓存、分档限流、410/403 封口
├── env/
│   ├── .env.3090.example              # 3090 Windows 服务器配置模板
│   └── .env.cloud.example             # 后期纯云端 Linux + PG + HTTPS/CDN 配置模板
├── scripts/
│   ├── prepare_client_pkg.ps1/.sh     # 幂等复制 安装包到外挂卷并校验 SHA-256
│   ├── seed_client_version.py         # 幂等将安装包版本/大小/SHA-256 注册入库
│   ├── deploy.ps1/.sh                 # 一键前置检查 + 拉起服务 + 5 项自动化验收探针
│   ├── backup.ps1/.sh                 # 一键备份标讯库、.env、安装包清单与校验和
│   └── rollback.ps1/.sh               # 校验备份并一键回退（回退前自动留存现场快照）
└── README_DEPLOY.md                   # 本文档
```

> 说明：前端镜像默认以仓库根目录为构建上下文，直接使用仓库 `frontend/` 目录（已合入 `dev` 最新版）执行 `npm ci && npm run build`，无需手工搬运前端代码。

---

## 三、3090 Windows 服务器一步步部署

### 第 1 步：确认前提条件
1. 确认 3090 上已安装并启动 **Docker Desktop**（Linux 容器引擎）与 PowerShell。
2. 确认目标对外端口 `18088` 未被占用（`Get-NetTCPConnection -LocalPort 18088 -ErrorAction SilentlyContinue`）。

### 第 2 步：生成并填写 `.env` 配置文件
在仓库根目录打开 PowerShell：

```powershell
Copy-Item deploy\docker\env\.env.3090.example deploy\docker\.env
```

打开 `deploy\docker\.env`，至少修改以下 4 项（**严禁使用默认占位符，也严禁提交 `.env` 到 Git**）：
1. `FLASK_SECRET_KEY`：填入随机 64 位十六进制密钥（可用下面命令生成）：
   ```powershell
   -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
   ```
2. `DEFAULT_ADMIN_PASSWORD`：替换为管理员强密码。
3. `OPS_RESOLVE_BASE_URL` 填写容器可达且与证书 SAN 匹配的 HTTPS 根地址。旧配置依次回退到 `OPS_RESOLVE_URL`、`OPS_RECORDS_API_BASE`，可识别完整查址路径和 `/internal/v1`。
4. `OPS_RESOLVE_TOKEN` 仅通过运行环境注入，兼容 `OPS_INTERNAL_TOKEN`。请勿在 Vite 变量中设置内部地址或密钥。地址或令牌缺失时，查址和登记返回 503，下载与送标独立可用。

#### 运营平台证书与写入

Windows 的受信任根不会自动进入 Linux 容器。由运维核对公钥证书指纹和有效期，仅将可信 CA（或经确认的自签服务证书）导出为 Base64 X.509 PEM。不要导出私钥。将文件放入独立的宿主机目录，例如 `deploy/docker/volumes/ops-ca/ops.pem`。在部署环境设置以下两项。

```env
OPS_RESOLVE_CA_DIR=./volumes/ops-ca
OPS_RESOLVE_CA_BUNDLE=/run/ops-ca/ops.pem
```

部署脚本会在启动容器前预建 `OPS_RESOLVE_CA_DIR`。未设置或留空时使用 `./volumes/ops-ca`，云端模板使用 `/srv/bidvolt-portal/ops-ca`。`ops.pem` 仅含公钥证书，不含私钥。Linux 宿主机应确保容器非 root 用户 `portal`（UID `10001`）可进入证书目录并读取文件，例如目录 `0755`、文件 `0644`。

目录仅挂载给 `portal-backend` 且只读。留空 `OPS_RESOLVE_CA_BUNDLE` 时使用容器系统信任库，指定无效文件或验证失败会拒绝连接。容器内的 `127.0.0.1` 指向容器自身。超时由 `OPS_RESOLVE_TIMEOUT` 设置，默认 5 秒。服务端禁止跳转，不转发浏览器请求头。两条写入在网络中断或 5xx 时以相同幂等键重试一次。

两个官网入口均只接受 POST，受写入限流保护。购买咨询 `/api/portal/purchase-inquiries` 只显示运营平台回执，失败可原样重试。下载 `/api/portal/download-records` 仅登记当前页新建任务的终态。助手只提供脱敏代码时，仅使用匹配的已登录官网企业代码，或在下载页自愿补填。不向用户展示历史客户台账，不提供删除入口。旧的本机测试存储服务不属于此部署，不要将其通过代理发布。

> 如果需要把数据存到 3090 的 D 盘（推荐，避免占满 C 盘），可直接改写 `.env` 中的 4 个卷路径，例如：
> `PORTAL_DATA_DIR=D:/bidvolt-portal-data/db`
> `PORTAL_DOWNLOADS_DIR=D:/bidvolt-portal-data/downloads`
> `PORTAL_CLIENT_PACKAGES_DIR=D:/bidvolt-portal-data/client_packages`
> `PORTAL_LOGS_DIR=D:/bidvolt-portal-data/logs`

#### 按入口选择限流参数

`portal-nginx` 能直接获取真实访客 IP 时，沿用严格默认值即可。3090 或 64G 经 55 网关 frp 转发时，若所有访客共用一个来源 IP，下载和请求会共用限额。此时将 [限流配置片段](.env.example) 末尾六项去掉注释，填入 `deploy/docker/.env`，同名项只保留一份。无需调整网关或隧道。

| 参数 | 严格默认值 | 共享出口建议值 |
|---|---:|---:|
| 普通请求速率 `PORTAL_RATE_GENERAL` | `20r/s` | `100r/s` |
| 查址请求速率 `PORTAL_RATE_RESOLVE` | `10r/m` | `120r/m` |
| 查址突发请求数 `PORTAL_RESOLVE_BURST` | 5 | 30 |
| 写入与认证速率 `PORTAL_RATE_WRITE` | `5r/s` | `30r/s` |
| 下载并发数 `PORTAL_DL_CONN_LIMIT` | 4 | 40 |
| 后端每 IP 查址次数 `WORKBENCH_RESOLVE_RATE_LIMIT_IP` | 30 | 300 |
| 后端查址窗口（秒）`WORKBENCH_RESOLVE_RATE_WINDOW_SEC` | 60 | 60 |
| 后端每账号查址次数 `WORKBENCH_RESOLVE_RATE_LIMIT_USER` | 15 | 15 |

两档均按 `username` 限制查址，后端各进程独立计数。下载并发数同时用于下载接口和内部出流路径，单连接带宽仍由 `PORTAL_DOWNLOAD_RATE_LIMIT` 控制。

首次采用新版模板需构建包含该模板的 Nginx 镜像。后续切换档位时，修改 `.env` 后按部署流程重新创建 `portal-nginx` 和 `portal-backend` 容器。迁到能直接获取真实访客 IP 的云端时，删除六项覆盖值即可恢复严格档。

离线校验时，确保可从命令行调用 Docker Compose 和 GNU `envsubst`，然后在仓库根目录运行 `python -m unittest discover -s deploy/docker/tests -v`。测试使用示例配置，不启动容器。

### 第 3 步：带入本机现有标讯库与历史附件（可选，首次迁移推荐）
若要把当前已抓取好的标讯公告库（`backend\app.db`）和附件（`backend\downloads\`）直接带入容器，在首次启动前执行：

```powershell
New-Item -ItemType Directory -Force deploy\docker\volumes\db, deploy\docker\volumes\downloads | Out-Null

# 建议使用 SQLite 在线备份命令生成一致副本，避免直接拷贝正在写入的 WAL 文件
python -c "import sqlite3; s=sqlite3.connect('backend/app.db'); d=sqlite3.connect('deploy/docker/volumes/db/app.db'); s.backup(d); d.close(); s.close()"

# 同步历史公告附件目录（如有）
robocopy backend\downloads deploy\docker\volumes\downloads /E /NFL /NDL /NJH /NJS
```

### 第 4 步：一键部署与自动验收
默认**不启动**容器内爬虫（避免和总公司原机重复采集国网）：

```powershell
.\deploy\docker\scripts\deploy.ps1
```

如果已确认旧机器的爬虫**彻底停止**，需要由 3090 容器作为**唯一标讯采集点**接管采集，则加上 `-WithScraper`：

```powershell
.\deploy\docker\scripts\deploy.ps1 -WithScraper
```

脚本会自动完成：
1. 检查 Docker 守护进程、`.env` 必填项与端口占用；
2. 校验 `docker compose config`；
3. 将 `deliverables\BidCopilot_1.1.1\BidCopilot_Setup_1.1.1.exe` 复制到外挂卷并校验 SHA-256；
4. 构建并启动 `portal-backend` 与 `portal-nginx`；
5. 幂等执行 `seed_client_version.py` 把 `1.1.1` 注册为当前生效版本；
6. 自动跑完 5 项验收探针并输出绿色 `[PASS]`。

---

## 四、手动验收检查表（缓存 / 限流 / 下载 / 封口 / 查址）

部署完成后，可在 3090 本机或内网机器按表逐项复核（将 `18088` 替换为实际端口）：

| 检查项 | 验证命令（PowerShell / curl） | 预期结果 |
|---|---|---|
| 1. 首页与静态/3D 资产 | `curl -I http://127.0.0.1:18088/` | `HTTP/1.1 200 OK`，含 `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN` |
| 2. 后端健康探针 | `curl -s http://127.0.0.1:18088/health` | `200`，JSON 返回 `"status": "ok"`、`"scraper_enabled": false`、`"x_accel_enabled": true` |
| 3. 版本配置实时生效 | `curl -i http://127.0.0.1:18088/api/portal/config` | `200`，`Cache-Control: no-store`，`latest_client.version` 为 `"1.1.1"` |
| 4. 公告接口短缓存 | 连续两次 `curl -I "http://127.0.0.1:18088/api/portal/notices?page=1&per_page=5"` | 第 1 次 `X-Cache-Status: MISS`，第 2 次 `X-Cache-Status: HIT`（30~60s 内命中） |
| 5. 安装包 Nginx 直出 | `curl -I http://127.0.0.1:18088/api/client/download/1.1.1` | `200`，响应头含 `X-Served-By: portal-nginx-x-accel`、`Accept-Ranges: bytes`；完整下载文件 SHA-256 应与外挂目录 `manifest.json` 的 `sha256` 一致 |
| 6. 安全封口（旧高危接口） | `curl -i http://127.0.0.1:18088/api/unzip/tasks/1/raw` | 直接由 Nginx 拦截返回 **`410 Gone`**（`/api/unzip/upload`、`/api/bid-download/tasks/callback`、`/parse/upload` 同理） |
| 7. 隐藏文件与内部路径 | `curl -I http://127.0.0.1:18088/.env` 与 `/_internal_client_packages/BidCopilot_Setup_1.1.1.exe` | 分别返回 `403` 与 `404` |
| 8. 查址接口限流保护 | 在隔离环境按所选档位对 `POST /api/workbench/resolve-by-account` 做突发请求测试。单独验证账号限制时使用单个后端进程和同一测试账号 | 超过 Nginx 速率及突发额度时返回 `429`。同一后端进程在 60 秒内收到第 16 次有效账号请求时返回 `429` 和 `Retry-After` |

---

## 五、客户端安装包热更新

部署脚本从环境变量或所选环境文件读取 `CLIENT_VERSION`（默认 `1.1.1`）和可选的 `CLIENT_PACKAGE_SHA256`。
默认源文件为 `deliverables/BidCopilot_1.1.1/BidCopilot_Setup_1.1.1.exe`。安装包需要另行构建并交付。浏览器优先使用查新接口返回的下载链接。按文件名访问也会经过已发布版本校验。
准备脚本优先校验显式参数，其次校验 `CLIENT_PACKAGE_SHA256`，最后依次查找安装包旁的 `.exe.sha256` 或 `.sha256`。
摘要文件第一行以 64 位十六进制摘要开头，可跟空格和文件名。文件格式错误或摘要不符时中止。
未提供预期摘要时，脚本实时计算并打印 SHA-256，校验复制内容，再将摘要写入 `manifest.json`。
部署脚本会用同一摘要执行登记和下载验证。实时计算只能校验传输一致性，正式发布前应通过可信渠道核对来源。

查询当前发布版本可使用 `GET /api/client/check-update?current_version=0.0.0`。确认返回的 `version`、`download_url` 和 `file_hash` 与发布清单一致。


**不需要重新构建或重启 Docker 容器**，只需两步：

```powershell
# 1. 复制新安装包到外挂卷并校验 SHA-256
.\deploy\docker\scripts\prepare_client_pkg.ps1 `
    -Version "1.1.1" `
    -SourceFile "deliverables\BidCopilot_1.1.1\BidCopilot_Setup_1.1.1.exe" `
    -ExpectedSha256 "<新安装包SHA256>"

# 2. 幂等更新官网数据库版本指针
docker compose --env-file deploy\docker\.env -f deploy\docker\docker-compose.yml `
    exec -T portal-backend python /app/deploy_scripts/seed_client_version.py `
    --version 1.1.1 `
    --file /data/client_packages/BidCopilot_Setup_1.1.1.exe `
    --expected-sha256 "<新安装包SHA256>" `
    --release-notes "弈举投标助手 v1.1.1 更新说明"
```

Linux 云端将第 1 步替换为 `./deploy/docker/scripts/prepare_client_pkg.sh --version 1.1.1 --source ... --expected-sha256 ...` 即可。

---

## 六、一键备份与一键回退

### Windows（3090）
```powershell
# 备份（自动存放在 deploy/docker/backups/<时间戳>/，默认保留最近 14 份）
.\deploy\docker\scripts\backup.ps1

# 回退到最新一次备份（自动先校验 SHA-256，并在 backups/pre-rollback-* 保留当前现场）
.\deploy\docker\scripts\rollback.ps1

# 或指定某个历史备份点并同时恢复 .env
.\deploy\docker\scripts\rollback.ps1 -BackupDir deploy\docker\backups\20261222_140000 -RestoreEnv
```

### Linux（纯云端）
```bash
# 备份
bash deploy/docker/scripts/backup.sh

# 回退到最新一次备份
bash deploy/docker/scripts/rollback.sh

# 指定备份点且跳过交互确认（用于应急脚本）
bash deploy/docker/scripts/rollback.sh --backup-dir deploy/docker/backups/20261222_140000 --restore-env --force
```

---

## 七、云端 Linux 配置

代码与镜像无需修改，直接复用本套件，在云服务器上复制 `deploy/docker/env/.env.cloud.example` 为 `deploy/docker/.env`，仅调整以下 6 项：

1. **入口绑定与域名**：
   - `PORTAL_BIND_ADDR=127.0.0.1`、`PORTAL_HTTP_PORT=18088`（由云端宿主机 Nginx/Caddy 或云 SLB 统一挂载正式 HTTPS 证书并在 `443` 端口反代至本机 `127.0.0.1:18088`）；
   - `PORTAL_SERVER_NAME=www.你的正式域名.com`。
2. **数据库切 PostgreSQL**：
   - `DATABASE_URL=postgresql+psycopg://<用户>:<密码>@<PG内网地址>:5432/bidvolt_portal`；
   - 后端会自动启用 `pool_pre_ping=True`、`pool_size`、`max_overflow`、`pool_recycle`。
3. **运营平台对接地址**：
   - 将 `OPS_RESOLVE_BASE_URL` 改为运营平台的 VPC 内网 HTTPS 地址，并从环境注入云端专用 `OPS_RESOLVE_TOKEN`。
4. **并发与缓存调优**：
   - 按云主机规格调整 `GUNICORN_WORKERS=4`、`GUNICORN_THREADS=8`、`PORTAL_API_CACHE_TTL=60s`；
   - 如安装包直接走云主机公网带宽，可将 `PORTAL_DOWNLOAD_RATE_LIMIT=2m` 防止单用户打满带宽；若挂载 CDN / 对象存储则保持 `0`。
5. **持久化云盘路径**：
   - 将 `PORTAL_DATA_DIR` / `PORTAL_DOWNLOADS_DIR` / `PORTAL_CLIENT_PACKAGES_DIR` / `PORTAL_LOGS_DIR` 指向挂载的独立云盘（如 `/srv/bidvolt-portal/...`）。
6. **唯一标讯采集点切换**：
   - 确认 3090 与总公司旧机上的爬虫全部停机后，在云端 `.env` 保持 `COMPOSE_PROFILES=scraper` 并执行 `bash deploy/docker/scripts/deploy.sh --with-scraper`。
