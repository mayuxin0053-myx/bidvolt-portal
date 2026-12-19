# ECP 标书下载客户端（bidbot）

国网 ECP 电子商务平台标书**自动下载客户端**。后台服务下发下载任务，本客户端通过 **UKey** 登录 ECP 完成标书下载并回传 zip。

- **仅支持 Windows**（UKey 物理限制，无法并发多实例）
- **两种入口**: GUI (`desktop_app.py`) 与 终端 (`console_app.py`)
- **核心流程**: 轮询任务 → UKey 预检 → UKey 登录 → ECP 下载 → 回调上传

---

## 快速开始

### 1. 准备依赖

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 2. 准备 UKey 环境

- 插入 UKey
- 启动优泰 UTC 中间件（`UTCDaemon`）
- 浏览器访问 <http://127.0.0.1:58902/UTCDaemon/>，有任意响应即可

### 3. 配置

复制 `config.toml.example` 为 `config.toml`，填入：

```toml
[server]
base_url        = "http://127.0.0.1:8080"   # bid-copilot 后台地址
task_endpoint   = "/api/bid-download/tasks"
upload_endpoint = "/api/bid-download/tasks/callback"
web_username    = "your_bid_copilot_username"
web_password    = "your_bid_copilot_password"

[account]
ecp_username = "91110111318157964Q"   # 统一社会信用代码
ecp_password = "your_ecp_password"
ukey_pin     = "your_ukey_pin"

[runtime]
page_click_delay_sec = 1
download_dir         = "download"
ecp_headless         = false          # true = Chrome 后台运行
minimize_to_tray     = false          # true = 最小化到系统托盘
```

详见 `config.toml.example` 中的完整字段说明。

### 4. 运行

```powershell
# GUI 版（推荐）
python desktop_app.py

# 控制台版
python console_app.py              # 持续轮询
python console_app.py --once       # 执行一次后退出
python console_app.py --interval 30 -v   # 30s 间隔，详细日志
```

启动后会：
1. 自动检测 UKey 可用性（显示在状态条）
2. 立即尝试一次任务轮询
3. 之后按固定间隔（默认 10s）持续轮询

---

## 模块架构

```
bidbot/
├── desktop_app.py        # Tkinter GUI 入口（主窗口、配置中心、托盘）
├── console_app.py        # 终端入口（与 GUI 逻辑对等，无界面）
├── task_runner.py        # 轮询编排器（拉任务 → 执行 → 上传），事件钩子驱动 UI
├── server_client.py      # bid-copilot 后台 HTTP 客户端（登录/拉任务/上传/失败上报）
├── ukey_login.py         # UKey 模块（UTCDaemon 客户端 + ECP 登录全流程）
├── ecp_flow.py           # ECP 下载流程对外入口（re-export ukey_login_test）
├── simple_test.py        # ECP 浏览器自动化实现（被 ecp_flow 引用）
├── ecp_crypto.py         # 国密 SM2/SM3/SM4 实现
├── ecp_purchase_api.py   # ECP 采购 API 封装
├── ecp_robot.py          # ECP 浏览器驱动封装
├── logging_setup.py      # 统一 logging 初始化（控制台 + GUI 队列）
├── app_config.py         # 配置加载与默认值
├── config.toml           # 运行配置（不入库）
├── config.toml.example   # 配置模板
├── requirements.txt
└── docs/
    ├── architecture.md        # 架构概览（本 README 摘要）
    ├── guides/                # 用户指南
    │   ├── DESKTOP_CLIENT_USAGE.md
    │   ├── QUICKSTART_UKEY.md
    │   ├── UKEY_LOGIN_README.md
    │   ├── DEBUG_GUIDE.md
    │   └── TEST_SELENIUM_LOGIN_GUIDE.md
    ├── internal/              # 内部开发笔记
    └── progress/              # 阶段性进展记录
```

### 模块分层

```
┌──────────────────────────────────────────────────────────┐
│  UI 层       desktop_app.py  |  console_app.py           │
├──────────────────────────────────────────────────────────┤
│  编排层      task_runner.py  (CycleResult, RunnerEvents) │
├─────────────────────┬────────────────────────────────────┤
│  业务层             │                                    │
│  server_client.py   │  ukey_login.py  (UKeyClient,       │
│  (HTTP 任务接口)     │   ECPUKeyLogin)                    │
│                     │  ecp_flow.py → simple_test.py      │
├─────────────────────┴────────────────────────────────────┤
│  基础层      logging_setup.py  |  ecp_crypto.py          │
└──────────────────────────────────────────────────────────┘
```

**解耦要点**：
- `task_runner.TaskRunner` 不感知 UI；通过 `RunnerEvents` 暴露事件钩子给 GUI/Console 自行消费
- `server_client.TaskExecutionService` 不感知 UI；所有状态通过 `logging` 输出
- `logging_setup.setup_logging(gui_queue=...)` 统一把日志桥接到 Tk 队列，`include_console=False` 时禁用 stdout

---

## UKey 可用性检测

### 自动时机

- **启动时**：客户端启动 200ms 后自动触发一次 UKey 检测
- **轮询时**：每次 `poll_once` 前做轻量预检（异常不阻断）
- **任务执行前**：服务端下发任务后，若 UKey 不可用则直接跳过并上报失败

### 手动触发

GUI 工具栏 🔑 按钮 → 立即检测，状态显示：
- `可用`（绿色徽章）— 已插入且证书可读
- `不可用`（红色）— UKey 未插入 / UTCDaemon 未运行 / 证书异常
- `检测中...`（黄色）— 正在请求

### API

```python
from ukey_login import UKeyClient

client = UKeyClient()
available, message = client.check_ukey_available()
# available=True  → message 含证书 CN 和有效期
# available=False → message 含具体失败原因
```

详见 `@w:\working\copilot\bidbot\docs\guides\UKEY_LOGIN_README.md`。

---

## 与后台（bid-copilot）的交互

本客户端是 [bid-copilot](../bid-copilot/) 后台的配套下载 Agent。

| 端点 | 方法 | 用途 |
| --- | --- | --- |
| `/login` | POST | 表单登录，获取 Session Cookie（`X-Client-Type: desktop` 头） |
| `/api/bid-download/tasks` | GET | 拉取待下载任务列表 |
| `/api/bid-download/tasks/callback` | POST | 回调上传 zip 或上报失败 |

任务字段兼容 `task_id` / `id`、`subbid_name` / `package_name` 等多种命名。

---

## 构建可执行文件

```powershell
.\build.cmd
```

产物为单文件 exe（`dist/ECPDesktopClient.exe`），使用 PyInstaller + `ECPDesktopClient.spec` 配置。

---

## 许可

仅供内部使用与研究。
