# 国网投标智能 Copilot — 开发约束规范

## 技术栈约束

### 1. 后端框架
- **必须使用**: Python + Flask
- **核心依赖**: Flask, Flask-SQLAlchemy, Flask-Login, requests, APScheduler, openai, python-docx, openpyxl, olefile, lxml, PyMySQL（见 `requirements.txt`）
- **可选依赖**（懒加载，仅解压对应格式时需手动安装）: `py7zr`（7z）、`rarfile`（RAR）
- **日志框架**: Python logging + RotatingFileHandler（统一配置，落盘到 `logs/` 目录）
- **生产 WSGI**: gunicorn（使用 `app:create_app()` 作为 WSGI 入口，无独立 `run.py`）

### 2. Python 环境
- **虚拟环境**: `.venv` 目录
- **依赖管理**: `requirements.txt`

### 3. 数据库
- **数据库**: SQLite（默认）或 MySQL（通过 config.toml 切换）
- **ORM**: Flask-SQLAlchemy
- **配置**: 通过 `config.toml` 的 `[database]` 节配置，支持直接 URI 或独立字段（自动 URL 编码密码特殊字符）；MySQL 自动创建数据库和连接池

## 项目结构约束

### 4. 目录结构 (Flask 包结构)
```
src/
├── .venv/                    # Python 虚拟环境
├── app/                      # Flask 应用包
│   ├── __init__.py          # create_app() 工厂函数、db、login_manager
│   ├── config.py            # 加载 config.toml，导出各 CONFIG 字典、setup_logging()
│   ├── models.py            # 数据模型（User, Enterprise, Post, Notice, NoticeLot, NoticeLotPackage, NoticeScanCache, BidRequirement, UnzipTask, BidDownloadTask）
│   ├── notifier/            # 推送通知模块
│   │   ├── __init__.py     # 导出 WeCom
│   │   └── wecom.py       # 企业微信群机器人（markdown_v2，4种通知）
│   ├── analyzer/            # 公告程序化扫描模块（不调 LLM）
│   │   ├── __init__.py     # 导出 scan_notice, scan_all_pending
│   │   ├── extractor.py   # ZIP 内容提取（docx/xlsx/嵌套ZIP分类）
│   │   └── scanner.py     # xlsx 货物清单解析、docx 正文正则提取、写入 NoticeLot/NoticeScanCache
│   ├── routes/              # 蓝图路由
│   │   ├── __init__.py     # 注册所有蓝图
│   │   ├── main.py         # /、/about
│   │   ├── auth.py         # /login、/logout
│   │   ├── users.py        # /users CRUD（按角色分级管理）
│   │   ├── enterprises.py  # /enterprises 企业管理（仅 super_admin）
│   │   ├── notices.py      # /notices 列表、详情、API
│   │   ├── files.py        # 文件预览、下载、OnlyOffice、download_all、内嵌对象提取
│   │   ├── unzip.py        # 解压助手页及 API（支持 zip/rar/7z/tar/gz，嵌套展开，树形清单）
│   │   ├── bid_downloads.py # 标书下载任务管理页及 API（任务创建、查询、回调上传、文件下载）
│   │   └── analysis.py     # LLM 分析 + 程序化扫描路由、资质要求 CRUD API
│   ├── services/
│   │   ├── __init__.py
│   │   └── bid_analyzer.py # LLM 分析核心（文本提取、关键词过滤、分块、LLM 调用、JSON 截断修复）
│   ├── utils/
│   │   ├── __init__.py
│   │   ├── permissions.py   # 角色装饰器（super_admin_required/enterprise_admin_required）、scope_query、can_manage_user
│   │   ├── zip_helpers.py  # ZIP 工具（嵌套读取、中文文件名修复、内嵌对象提取、打包下载）
│   │   └── embed_extract.py # Office/WPS 内嵌对象检测与提取（OOXML + OLE）
│   ├── templates/           # HTML 模板
│   │   ├── base.html
│   │   ├── index.html
│   │   ├── about.html
│   │   ├── login.html
│   │   ├── register.html  # 预留注册页模板（当前无对应路由，由管理员从 /users 添加用户）
│   │   ├── users.html
│   │   ├── user_form.html
│   │   ├── enterprises.html
│   │   ├── enterprise_form.html
│   │   ├── notices.html
│   │   ├── notice_detail.html
│   │   ├── onlyoffice_preview.html
│   │   ├── unzip.html
│   │   ├── unzip_detail.html
│   │   └── bid_downloads.html
│   └── static/              # 静态文件
│       ├── css/style.css
│       ├── js/main.js
│       └── favicon.svg
├── scraper/                  # 爬虫模块
│   ├── __init__.py
│   ├── ecp_scraper.py       # EcpScraper 类
│   └── scheduler.py         # 定时调度器（抓取→扫描→分析→4种 WeCom 通知）
├── scripts/                  # 运维/数据工具脚本（入库，不部署）
│   ├── backfill_lot_bidder_type.py  # 历史数据回写 NoticeLot.bidder_type
│   ├── trigger_wecom_today.py       # 手动补推指定日期的企业微信通知
│   ├── _check_notice.py             # 检查单个公告分标/分析结果（调试用）
│   └── _check_notice2.py            # 检查单个公告分标/分析结果（调试用）
├── gunicorn.conf.py           # gunicorn 配置（WSGI 入口 app:create_app()）
├── run.sh                    # Linux 服务管理脚本（LF 行尾）
├── run.bat                   # Windows CMD 启动脚本
├── run.ps1                   # Windows PowerShell 启动脚本
├── deploy.bat                # 全量部署脚本（tar + scp + ssh）
├── sync.bat                  # 增量同步脚本（rsync，只传变更文件）
├── config.toml               # 运行配置（不入库）
├── config.example.toml       # 配置示例模板
├── requirements.txt          # 依赖包列表
├── README.md                 # 项目文档
├── AGENTS.MD                 # 本约束规范文件
├── DATABASE.md               # 数据库设计文档（多租户版）
├── API.md                    # HTTP API 说明
├── MULTI_TENANT_PLAN.md      # 多租户升级实施计划与进度跟踪
├── .gitignore
├── .gitattributes            # 行尾规范（*.sh→LF，*.bat/*.ps1→CRLF）
├── test/                     # 本地测试/调试脚本（不入库，不部署）
├── logs/                     # 日志目录（自动创建，不入库）
│   ├── app.log              # Web 应用日志
│   └── scheduler.log        # 定时任务日志
├── downloads/                # 爬虫下载的公告文件
├── downloads/bid_books/      # 标书下载 ZIP 存储目录（默认）
├── unzip_uploads/            # 解压助手上传目录
├── unzip_extracted/          # 解压助手解压输出目录
└── app.db                    # SQLite 数据库文件
```

### 5. 文件命名规范
- **WSGI 入口**: `app:create_app()`（gunicorn 配置在 `gunicorn.conf.py`，无独立 `run.py`）
- **服务管理**: `run.sh`（Linux）、`run.bat`（CMD）、`run.ps1`（PowerShell）
- **部署（仅用于参考，当前限制仅 scp）**: `deploy.bat`（全量打包 tar+scp+ssh）；`sync.bat`（rsync 增量同步）
- **应用工厂**: `app/__init__.py`（`create_app()` 工厂函数）
- **路由蓝图**: `app/routes/*.py`（按功能拆分）
- **业务服务**: `app/services/*.py`（如 `bid_analyzer.py`）
- **程序化扫描**: `app/analyzer/*.py`（如 `scanner.py`, `extractor.py`）
- **工具函数**: `app/utils/*.py`（如 `zip_helpers.py`, `embed_extract.py`）
- **爬虫模块**: `scraper/`（`ecp_scraper.py`, `scheduler.py`）
- **配置文件**: `config.toml`（TOML 格式，不入库），`config.example.toml`（示例模板）
- **日志目录**: `logs/`（自动创建，不入库）
- **模板文件**: 小写字母 + 下划线，`.html` 扩展名
- **文档**: `README.md`（使用说明）, `AGENTS.MD`（开发约束）, `DATABASE.md`（数据库设计）, `API.md`（接口说明）, `MULTI_TENANT_PLAN.md`（多租户升级实施记录）

## 设计约束

### 6. 界面设计
- **设计风格**: 扁平化设计 (Flat Design)
- **设计原则**:
  - 简洁明了的界面
  - 去除多余的装饰效果
  - 使用纯色和简单的渐变
  - 注重内容层次和排版
- **色彩方案**:
  - 主色调: `#3498db` (蓝色)
  - 辅助色: `#2c3e50` (深蓝灰)
  - 背景色: `#f8f9fa` (浅灰)
  - 文字色: `#333` (深灰)
- **字体**: 系统字体栈 `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`

### 7. 响应式设计
- **断点**: 768px (移动设备)
- **布局**: 使用 CSS Grid 和 Flexbox
- **导航**: 移动端自适应布局

## 开发规范

### 8. 代码规范
- **Python**: 遵循 PEP 8 规范
- **HTML**: 使用语义化标签
- **CSS**: 使用 BEM 命名规范
- **JavaScript**: 使用现代 ES6+ 语法

### 9. 数据库模型
- **命名**: 使用大驼峰命名法 (PascalCase)
- **现有模型**: User, Enterprise, Notice, NoticeLot, NoticeLotPackage, NoticeScanCache, BidRequirement, UnzipTask, BidDownloadTask
- **预留模型**: `Post`（定义在 `models.py`，当前无业务引用）
- **字段**: 
  - 主键: `id` (Integer)
  - 时间戳: `created_at` (DateTime)
  - 外键: `{table}_id` (Integer)
- **关系**: 使用 SQLAlchemy 关系定义
  - Notice → NoticeLot (1:N) → NoticeLotPackage (1:N)
  - Notice → NoticeScanCache (1:1)
  - Notice → BidRequirement (1:N)
  - Enterprise → User (1:N)、Enterprise → UnzipTask (1:N)、Enterprise → BidDownloadTask (1:N)
- **关键字段**:
  - `Enterprise.credit_code` — **统一社会信用代码**（18 位，多租户主业务键）
  - `User.enterprise_id` — 所属企业（super_admin 为 NULL）
  - `User.role` — 角色：super_admin/enterprise_admin/member
  - `User.status` — 状态：active/disabled
  - `UnzipTask.enterprise_id`、`BidDownloadTask.enterprise_id` — 租户隔离冗余字段
  - `NoticeLot.bidder_type` — 投标人类型（由 scanner 或 LLM 回写）
  - `NoticeScanCache.agent_policy` — 代理商政策（"接受代理商"/"不接受代理商"/"见专用资格要求"）
  - `BidRequirement.bidder_type` — LLM 提取的投标人类别
  - `BidDownloadTask.project_code` — 项目编号（关键字段，用于外部下载服务匹配）
  - `BidDownloadTask.package_name` — 分包名称（关键字段，用于外部下载服务匹配）
  - `BidDownloadTask.status` — 任务状态（pending/processing/completed/failed）

### 10. 路由规范
- **页面路由**: `/` (首页), `/about`, `/notices`, `/notices/<id>`, `/users`, `/enterprises`, `/unzip`, `/unzip/<id>`, `/bid-downloads` 等
- **公告 API**: `/api/notices`, `/api/notices/<id>/files`, `/api/notices/<id>/files/download_all`
- **分析 API**: `/api/notices/<id>/analyze` (LLM), `/api/notices/<id>/scan` (程序化), `/api/notices/<id>/requirements`, `/api/notices/analyze-pending`, `/api/notices/scan-pending`
- **解压 API**: `/api/unzip/tasks`, `/api/unzip/tasks/<id>/raw`, `/api/unzip/tasks/<id>/download`, `/api/unzip/tasks/<id>/download_all`, `/api/unzip/tasks/<id>/download_selected`, `/api/unzip/tasks/<id>/preview`
- **标书下载 API**: `/api/notices/<notice_id>/bid-download-tasks` (POST 创建任务), `/api/bid-download/tasks` (GET 查询列表), `/api/bid-download/tasks/callback` (POST 回调上传 ZIP), `/api/bid-download/tasks/<task_id>/file` (GET 下载 ZIP)
- **企业管理**（仅 super_admin）: `/enterprises` (列表), `/enterprises/add` (新增), `/enterprises/<id>/edit` (编辑), `/enterprises/<id>/delete` (删除), `/enterprises/<id>/set-admin` (指定企业管理员), `/enterprises/<id>/revoke-admin` (撤销), `/api/enterprises` (下拉 API)
- **用户管理**（super_admin / enterprise_admin）: `/users`, `/users/add`, `/users/<id>/edit`, `/users/<id>/delete`
- **文件路由**: `/notices/file/raw` (预览), `/notices/file/download` (下载), `/notices/file/preview` (OnlyOffice)
- **命名**: 使用小写字母和下划线
- **HTTP 方法**: GET (查询/下载), POST (创建/分析/扫描), DELETE (删除)

### 10.1 多租户与权限
- **角色**: `super_admin`（系统管理员，不归属任何企业）/ `enterprise_admin`（企业管理员）/ `member`（普通用户）
- **装饰器**: `@super_admin_required`、`@enterprise_admin_required` 定义在 `app/utils/permissions.py`
- **数据过滤**: 业务列表查询统一使用 `scope_query(query, Model.enterprise_id)`；super_admin 绕过过滤
- **隔离范围**: UnzipTask、BidDownloadTask 按企业隔离；Notice / NoticeLot / NoticeScanCache / BidRequirement 全局共享
- **默认账号**: 首次启动自动创建 `admin`（super_admin，密码 `admin123`）和占位企业 `DEFAULT_ENTERPRISE`
- **迁移行为**: `_init_db()` 幂等执行；新字段通过 `ALTER TABLE ADD COLUMN` 添加；历史 admin 自动升级；其他历史用户归入默认企业；UnzipTask/BidDownloadTask 历史数据按 user → enterprise 回填

## 部署和运行

### 11. 服务管理
**部署服务器**: `tuke:/opt/bid-copilot`（可直接 SSH 登录）

**部署方式限制**: 仅使用 `scp` 手动上传修改的文件，**不使用** `sync.bat` 或 `deploy.bat` 脚本

常用 scp 命令示例（从 `w:\working\copilot\src` 执行）：
```bash
scp app/routes/xxx.py tuke:/opt/bid-copilot/app/routes/
scp app/templates/xxx.html tuke:/opt/bid-copilot/app/templates/
scp AGENTS.MD config.example.toml tuke:/opt/bid-copilot/
# 上传后通过 SSH 重启服务
ssh tuke 'cd /opt/bid-copilot && ./run.sh restart app'
```

**Linux** 使用 `run.sh` 统一管理服务：
```bash
./run.sh debug              # 开发模式（Flask debug，前台运行，热重载）
./run.sh start [service]    # 生产模式（gunicorn 后台运行）
./run.sh stop [service]     # 停止服务
./run.sh restart [service]  # 重启服务
./run.sh status             # 查看运行状态
./run.sh logs [service]     # 查看日志
```
服务: `app`（Web 应用）、`scheduler`（定时爬虫）、`all`（默认）

**Windows** 使用 `run.bat` 或 `run.ps1`：
```powershell
.\run.ps1 debug             # 开发模式（Flask debug）
.\run.ps1 start scheduler   # 启动调度器
```
Windows 不支持 gunicorn，`start` 命令回退为 Flask debug 服务器

**历史脚本（仅参考，当前已停用）**：
- `deploy.bat` — 全量打包 tar + scp + ssh
- `sync.bat` — rsync 增量同步
两脚本在解压/同步后自动执行 `chmod +x run.sh`，排除规则相同（`.venv`、`test/`、`run.bat`、`run.ps1`、运行时目录等）。

### 12. 环境变量
- `HOST` — 监听地址（默认 127.0.0.1）
- `PORT` — 监听端口（默认 8080）
- `WORKERS` — gunicorn 进程数（默认 4）
- `LOG_LEVEL` — 日志级别（默认 info）

### 13. 日志规范
- **统一初始化**: `app/config.py` 中的 `setup_logging(name)` 函数，应用在 `create_app()` 和 `scheduler.py` 中调用
- **配置项**: `config.toml` 的 `[logging]` 节（dir, level, max_bytes, backup_count）
- **输出**: 控制台 + RotatingFileHandler（滚动文件，默认 10MB × 5）
- **格式**: `%(asctime)s [%(levelname)s] %(name)s: %(message)s`
- **第三方库**: urllib3/openai/apscheduler 等自动降为 WARNING
- **新模块**: 用 `logger = logging.getLogger(__name__)` 获取 logger，无需自己配置 handler

### 14. LLM 分析规范
- **配置**: `config.toml` **仅支持多 provider 格式**：`[llm] default = "xxx"` + `[llm.xxx] api_key=..., base_url=..., model=..., max_chars=..., max_tokens=..., context_chars=...`；老的 `[llm] api_key=...` 单 provider 直写格式已不支持，启动会 raise ValueError
- **provider 切换**: 调整 `[llm] default`，无需改代码；运行期只 `LLM_CONFIG = LLM_PROVIDERS[default]`，所有消费者统一从 `app.config.LLM_CONFIG` dict 取字段
- **Token 约束**: `max_chars`（输入字符数）+ `max_tokens`（输出 token 数）之和不得超过模型上下文窗口；32K 模型推荐 max_chars=18000 / max_tokens=8192
- **流程**: 提取全文 → 关键词过滤（制造商/服务商/资质要求等）→ 分块（max_chars）→ 逐块送 LLM → 按 lot_code 合并去重
- **容错**: 截断 JSON 自动修复（策略A: 截至最后 `}`；策略B: 状态机解析丢弃不完整对象）、finish_reason 检测、非 dict 元素过滤、空响应检测
- **Prompt 约束**: 要求 LLM 用摘要语言提炼关键要求，单字段不超 300 字，避免原文照抄导致输出截断
- **自动分析**: 爬取完成后自动触发，也可通过 `scheduler.py --analyze` 手动批量触发
- **分析后通知**: 分析完成后 scheduler 自动触发精确匹配通知（见第23条）

### 15. 程序化扫描规范
- **模块**: `app/analyzer/`（extractor.py + scanner.py），不调 LLM，纯程序化解析
- **流程**: 从 ZIP 提取 docx/xlsx → docx 正则提取公告基本信息 → xlsx 货物清单解析分标/分包结构 → 写入 NoticeLot/NoticeLotPackage/NoticeScanCache
- **货物清单格式**: 支持两种表头格式（标准格式 "分标编号" 开头，备选格式 "序号" 开头）
- **扫描缓存**: NoticeScanCache 缓存解析结果，含公告类型、截止时间、通用资格类型、第1~3章原文（供 LLM 备用）
- **批量扫描**: `scan_all_pending()` 自动扫描所有有文件但未扫描的公告

### 16. 标书下载规范
- **模块**: `app/routes/bid_downloads.py`，异步下载任务管理
- **配置**: `config.toml` 的 `[bid_download]` 节
  - `upload_dir` — ZIP 文件存储目录（默认 `downloads/bid_books`）
  - `allowed_extensions` — 允许的文件扩展名（默认 `["zip"]`）
- **鉴权规范**: 所有 API 统一使用 `@login_required`（用户登录 Session），**无独立 token**；外部下载服务调用回调前需先通过 `/login` 获取 Session Cookie
- **数据模型**: `BidDownloadTask`
  - 关键字段：`project_code`（项目编号）、`package_name`（分包名称）
  - 状态：`pending`（待下载）、`processing`（下载中）、`completed`（已完成）、`failed`（失败）
  - 回调字段：`callback_time`、`complete_time`、`zip_filename`、`zip_path`、`zip_size`
- **API 规范**（均需登录）:
  1. `POST /api/notices/<notice_id>/bid-download-tasks` — 从公告分标行创建下载任务（仅招标公告支持）
  2. `GET /api/bid-download/tasks` — 查询任务列表（按 request_time 倒序，限制 200 条）
  3. `POST /api/bid-download/tasks/callback` — 外部下载服务回调上传 ZIP / 上报失败
     - 请求格式：`multipart/form-data`，字段 `task_id`（整数）、`file`（ZIP 文件，成功时必填）
     - 失败上报：字段 `status=failed` + `error_msg=<失败原因>`（此时无需上传 file）
     - 响应：`{"success": true, "task_id": <id>}`
  4. `GET /api/bid-download/tasks/<task_id>/file` — 下载已完成任务的 ZIP 文件
- **页面路由**: `/bid-downloads` — 标书下载任务管理页，显示任务列表及状态，支持刷新和下载
- **前端集成**: 公告详情页（`notice_detail.html`）分标表增加"下载"按钮，调用 `createBidDownloadTask(lotId)` 函数创建任务

### 17. 企业微信通知规范
- **模块**: `app/notifier/wecom.py`，统一由 `scheduler.py` 调用
- **配置**: `config.toml` 的 `[wecom]` 节
  - `enabled` / `webhook_url` / `app_name` / `notice_url_prefix`
  - `notify_scrape` / `notify_scan` / `notify_analyze` / `notify_agent_match`（各通知开关）
  - `notify_agent_match_notice_types` — 列表，notice_type_name 包含任一触发（空列表=不限）
  - `notify_agent_match_purchase_types` — 列表，purchase_type 等于任一（空列表=不限）
  - `notify_agent_match_bidder_keywords` — 列表，bidder_type 包含任一（空列表=不限）
- **4种通知**:
  1. `notify_scrape_done(notices)` — 新公告抓取完成，表格：类型 | 公告名称（链接）
  2. `notify_scan_done(success, total)` — 批量扫描完成，统计表
  3. `notify_analyze_done(count)` — AI 分析完成，条数
  4. `notify_agent_match_done(matches)` — 精确匹配提醒（本次新抓且满足三条件的公告），表格：类型 | 公告名称
- **消息格式**: markdown_v2，`msgtype: markdown_v2`
- **手动补推**: `scripts/trigger_wecom_today.py --date YYYY-MM-DD`

### 18. 内嵌对象提取规范
- **模块**: `app/utils/embed_extract.py`
- **支持格式**: OOXML（.docx/.xlsx/.pptx）和 OLE 二进制（.doc/.xls/.wps/.et）
- **路径约定**: `>embed:<internal_path>` 拼接到父级索引路径末尾
- **集成点**: zip_helpers.py 的 list_zip_entries/collect_zip_flat、files.py 的文件列表和下载

## 扩展规范

### 19. 新增页面
- 必须继承 `base.html` 模板
- 使用 `{% extends "base.html" %}`
- 定义 `{% block title %}` 和 `{% block content %}`
- 保持扁平化设计风格

### 20. 新增功能
- 数据模型添加到 `app/models.py`
- 新路由创建蓝图放在 `app/routes/` 下，并在 `app/routes/__init__.py` 中注册
- 业务逻辑放在 `app/services/` 下
- 工具函数放在 `app/utils/` 下
- 样式添加到 `app/static/css/style.css`
- 页面内脚本直接写在模板 `<script>` 中，全局脚本写在 `app/static/js/main.js`
- url_for 使用蓝图前缀（如 `url_for('notices.notices')`）

### 21. 版本控制
- 忽略文件: `.venv/`, `app.db`, `__pycache__/`, `config.toml`, `.env`, `logs/`, `downloads/`, `unzip_uploads/`, `unzip_extracted/`, `test/`
- 测试脚本: 临时测试/调试脚本统一放在 `test/` 目录，已加入 `.gitignore`，不入库、不部署
- 工具脚本: 运维/数据处理脚本放在 `scripts/` 目录，**入库但不部署**（deploy/sync 排除 scripts/）
- 提交规范: 使用语义化提交信息
- 分支策略: develop 分支开发，主分支用于生产环境

## 质量保证

### 22. 测试要求
- 所有新功能必须有对应的测试
- 使用 Flask 测试框架
- 数据库操作需要测试覆盖

### 23. 文档要求
- README.md 必须包含安装和运行说明
- 代码注释使用中文
- API 文档使用中文说明

### 24. 性能要求
- 页面加载时间 < 2 秒
- 数据库查询优化
- 静态资源压缩

### 25. Shell 脚本注意事项
- `run.sh` 仅在 Linux 服务器上使用，必须保持 **LF 行尾**；Windows 本地开发使用 `run.ps1` 或 `run.bat`
- `.gitattributes` 已配置：`*.sh` 强制 LF，`*.bat`/`*.ps1` 强制 CRLF，跨平台 checkout 自动转换
- `deploy.bat`/`sync.bat`：**已停用**，当前仅通过 scp 手动上传（见 §11 部署方式限制）

### 26. 文件深度解析规范（parser/）
- **模块**: `app/parser/`（`file_scanner.py` + `doc_parser.py` + `chapter_splitter.py` + `llm_agents.py`），集成自独立项目 bid-parsing
- **业务定位**: 从解压任务明细页「AI 分析」按钮或 `/parse/upload` 直传发起的**完整招标文件 7 维度深度尽调**，与 `analyzer/`（公告结构化）和 `services/bid_analyzer.py`（公告 LLM 资质提取）**并列**、不重叠
- **主入口**: `POST /api/parse/from-unzip/<unzip_task_id>`（复用 `UnzipTask.extract_folder`，跳过重复解压，幂等）
- **次入口**: `POST /parse/upload` 直接上传招标文件；分片上传 `/api/parse/upload/{init,chunk,status,complete,abort}`（复用 `app.chunked_uploader`，第 3 套对称接口）
- **7 维度**: `basic_info`（基础信息）、`eligibility`（资格要求）、`scoring`（评分标准）、`bid_format`（投标文件格式）、`invalid_bid`（废标条款）、`checklist`（提交清单）、`contract_risk`（合同风险）；常量定义在 `app/models.py`（`DIMENSIONS` / `DIMENSION_LABELS` / `PARSE_STATUS_LABELS`）
- **流程**: 解压/扫描 → 多格式文档解析（PDF/DOCX/PPTX/XLSX/WPS，PDF 走 PyMuPDF 或 Docling）→ 章节分割 → Navigator Agent 分配 → 7 Agent 并行 Map-Reduce → 导出 Word/Excel
- **LLM 配置**: 统一写在 `[llm.<name>]` 子表内（多 provider 格式，见 §14），parser 扩展字段
  - `max_chunk_chars`（默认 30000）— 单块上限
  - `max_concurrent`（默认 8）— 全局 LLM 并发上限（`threading.Semaphore`，所有 `_llm_invoke()` 必须持有）
  - `temperature`、`input_price_per_million`、`output_price_per_million`
- **禁止直接调 `llm.invoke()`**：必须用 `_llm_invoke(llm, messages)`（并发限流）
- **数据模型**: `ParseTask` / `TaskDocument` / `DocumentChapter` / `ParseResult`，按 `enterprise_id` 多租户隔离；`ParseTask.source_unzip_task_id` 弱关联 `UnzipTask`（删除解压任务不级联删除解析结果）
- **路由前缀**: `/parse`（页面 + 任务管理）+ `/api/parse/*`（API）
- **进度推送**: SSE (`/parse/<id>/stream`)，后端 DB 轮询实现兼容多 worker
- **导出**: `python-docx` 生成 Word 报告，`openpyxl` 生成 Excel 报告（每维度一个 sheet）
- **依赖**（新增）: `PyMuPDF`、`pdfplumber`、`python-pptx`、`langchain-core`、`langchain-openai`、`py7zr`、`rarfile`（`rarfile` 需系统 `unrar` 命令）

---

**注意**: 本规范适用于国网投标智能 Copilot 项目开发，确保项目的一致性和可维护性。
