# 国网投标智能 Copilot

国家电网电子商务平台（ECP）招标/采购公告的自动抓取、文件管理与 AI 辅助分析系统。

## 技术栈

- **后端**: Python Flask + Flask-SQLAlchemy + Flask-Login
- **数据库**: SQLite
- **爬虫**: requests + APScheduler（定时抓取 ECP 公告）
- **AI 分析**: OpenAI 兼容 API（提取分标资质要求）
- **文档处理**: python-docx、openpyxl
- **文件预览**: OnlyOffice 集成
- **生产部署**: gunicorn
- **设计风格**: 扁平化设计

## 项目结构

```
src/
├── app/                      # Flask 应用包
│   ├── __init__.py          # create_app() 工厂函数
│   ├── config.py            # 加载 config.toml 配置
│   ├── models.py            # 数据模型（User, Notice, BidRequirement, UnzipTask）
│   ├── routes/              # 蓝图路由
│   │   ├── main.py         # 首页、关于
│   │   ├── auth.py         # 登录、注销
│   │   ├── users.py        # 用户管理
│   │   ├── notices.py      # 公告列表与详情
│   │   ├── files.py        # 文件预览、下载、OnlyOffice
│   │   ├── unzip.py        # 解压助手
│   │   └── analysis.py     # AI 分析与资质要求 API
│   ├── services/
│   │   └── bid_analyzer.py # LLM 分析核心（文本提取 + AI 调用）
│   ├── utils/
│   │   └── zip_helpers.py  # 压缩文件工具函数
│   ├── templates/           # HTML 模板
│   └── static/              # 静态文件（CSS/JS/favicon）
├── scraper/                  # 爬虫模块
│   ├── ecp_scraper.py       # ECP 公告爬虫
│   └── scheduler.py         # 定时调度器
├── run.py                    # 应用入口（gunicorn 使用）
├── run.sh                    # 服务管理脚本（start/stop/restart/debug）
├── config.toml               # 运行配置（不入库）
├── config.example.toml       # 配置示例模板
├── requirements.txt          # Python 依赖
├── downloads/                # 爬虫下载的公告附件
├── unzip_uploads/            # 解压助手上传目录
├── unzip_extracted/          # 解压助手输出目录
└── app.db                    # SQLite 数据库（运行后自动生成）
```

## 安装和运行

### 1. 环境准备

```bash
# 创建并激活虚拟环境
python -m venv .venv
source .venv/bin/activate   # Linux/Mac
.venv\Scripts\activate      # Windows

# 安装依赖
pip install -r requirements.txt
```

### 2. 配置

```bash
cp config.example.toml config.toml
# 编辑 config.toml，填写 LLM API Key、OnlyOffice 地址等
```

### 3. 运行

```bash
# 开发模式（Flask debug，支持热重载）
./run.sh debug

# 生产模式（gunicorn）
./run.sh start              # 启动所有服务（Web + 定时爬虫）
./run.sh start app          # 仅启动 Web
./run.sh start scheduler    # 仅启动定时爬虫

# 数据库操作（独立于正常运行）
./run.sh init_db            # 初始化数据库（建表 + 创建默认企业 + 创建 admin）
./run.sh migrate_db         # 执行数据库迁移（加列、回填、列宽等）

# 其他命令
./run.sh stop               # 停止所有服务
./run.sh restart             # 重启所有服务
./run.sh status              # 查看运行状态
./run.sh logs [app]          # 查看日志
./run.sh help                # 显示帮助
```

默认监听 `http://127.0.0.1:8080`，可通过 `PORT` 环境变量覆盖。

## 主要功能

- **公告抓取**: 定时从国网 ECP 平台抓取招标/采购公告及附件
- **公告浏览**: 公告列表、详情查看、全文搜索
- **文件管理**: 公告附件在线预览（OnlyOffice）、单文件下载、打包下载
- **AI 分析**: 调用 LLM 自动提取分标资质要求（投标人要求、业绩要求、资质要求等）
- **解压助手**: 上传压缩包在线解压浏览
- **用户系统**: 登录认证、用户管理

## 配置说明

详见 `config.example.toml`，主要配置项：

- `[flask]` — Secret Key、Debug 开关
- `[database]` — 数据库连接 URI
- `[scraper]` — ECP 爬虫参数（抓取间隔、公告类型、采购类型）
- `[llm]` — OpenAI 兼容 API 配置（API Key、模型、最大字符数）
- `[preview]` — OnlyOffice 预览服务地址
- `[unzip]` — 解压助手上传限制
