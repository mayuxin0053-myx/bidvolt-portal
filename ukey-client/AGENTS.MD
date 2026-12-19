# bidbot — 开发约束规范

> 本文件约束 ECP 标书下载客户端（Windows Desktop / Console）开发。与 `@w:\working\copilot\bid-copilot\AGENTS.MD` 配套，构成前后端完整规范。

---

## 一、技术栈约束

### 1.1 运行环境
- **操作系统**: **仅 Windows**（UKey 中间件 UTCDaemon 只能在 Windows 运行）
- **Python**: 3.10+（使用 `from __future__ import annotations`、`match/case` 等语法）
- **虚拟环境**: `.venv`（项目根目录，`.gitignore` 已排除）
- **依赖管理**: `requirements.txt`

### 1.2 核心依赖
- **GUI**: `tkinter`（标准库）+ `pystray` + `Pillow`（系统托盘与图标）
- **浏览器自动化**: `selenium` + `webdriver-manager`（自动管理 ChromeDriver）
- **HTTP 客户端**: `requests`
- **配置**: `tomlkit`（保留注释的 TOML 解析/写回）
- **国密加密**: `gmssl`（SM2 / SM3 / SM4，ECP 登录密码加密用）
- **打包**: `pyinstaller`（构建单文件 exe）

### 1.3 UKey 依赖
- **优泰 UTC 中间件**: `http://127.0.0.1:58902/UTCDaemon/`
- 必须先插入 UKey 并启动中间件，客户端才能工作
- 任何业务执行前都必须通过 `UKeyClient.check_ukey_available()` 预检

---

## 二、项目结构约束

### 2.1 目录结构

```
bidbot/
├── .venv/                      # 虚拟环境（不入库）
├── desktop_app.py              # Tkinter GUI 入口
├── console_app.py              # 控制台入口
├── task_runner.py              # 轮询编排器（无 UI 依赖）
├── server_client.py            # bid-copilot 后台 HTTP 客户端
├── ukey_login.py               # UKey 模块（UTCDaemon 客户端 + ECP 登录）
├── ecp_flow.py                 # ECP 下载流程对外入口（re-export）
├── simple_test.py              # ECP Selenium 自动化实现（历史命名）
├── ecp_crypto.py               # 国密 SM2/SM3/SM4 实现
├── ecp_purchase_api.py         # ECP 采购 API 封装
├── ecp_robot.py                # ECP 浏览器驱动封装
├── ecp_token.py                # ECP token 处理
├── logging_setup.py            # 统一 logging 初始化（控制台 + GUI 队列）
├── app_config.py               # 配置加载与默认值
├── config.toml                 # 运行配置（不入库）
├── config.toml.example         # 配置模板
├── logo.png                    # GUI 图标
├── build.cmd                   # PyInstaller 打包脚本
├── ECPDesktopClient.spec       # PyInstaller 配置
├── requirements.txt
├── README.md                   # 项目入口文档
├── AGENTS.MD                   # 本规范文件
├── docs/
│   ├── architecture.md         # 架构说明
│   ├── guides/                 # 用户指南
│   ├── internal/               # 内部开发笔记
│   └── progress/               # 阶段性进展（历史存档）
├── download/                   # 下载目录（运行时生成，不入库）
├── test/                       # 本地测试/调试脚本（不入库，不打包）
└── last_run.log                # 最近一次运行日志（运行时生成）
```

### 2.2 文件命名规范
- **模块文件**: 小写 + 下划线（`task_runner.py`、`server_client.py`）
- **测试/调试脚本**: 必须放 `test/` 目录，已加入 `.gitignore`
- **禁止**: 在根目录新建 `_tmp_*.py`、`debug_*.py` 之类的散脚本；如需调试，统一放 `test/`

### 2.3 分层约束

```
┌──────────────────────────────────────────────────────────┐
│ UI 层      desktop_app.py  |  console_app.py             │
├──────────────────────────────────────────────────────────┤
│ 编排层     task_runner.py  (CycleResult / RunnerEvents)   │
├─────────────────────┬────────────────────────────────────┤
│ 业务层              │                                     │
│  server_client.py   │  ukey_login.py                      │
│                     │  ecp_flow.py  (含原 simple_test)    │
│                     │  ecp_robot.py  /  ecp_token.py      │
├─────────────────────┴────────────────────────────────────┤
│ 基础层    logging_setup.py  |  app_config.py             │
└──────────────────────────────────────────────────────────┘
```

**硬性规则**：
- 业务层与编排层**不得直接引用 `tkinter` / `pystray`**
- UI 层只能通过 `RunnerEvents` 钩子接收编排层事件
- 所有模块日志统一 `logger = logging.getLogger(__name__)`，**禁止 `print()`**
- 跨模块导出 ECP 下载流程必须通过 `ecp_flow.ukey_login_test`（原 `simple_test.py` 已合并进 `ecp_flow.py`）
- `ecp_crypto.py` / `ecp_purchase_api.py` 已归档至 `test/`，仅供 `test/test_ecp_purchase_api.py` 使用；生产链不得引用

---

## 三、UKey 约束

### 3.1 物理约束
- **单实例**: 同一台机器同一时刻只能运行一个 bidbot 进程，多开会互相抢占 UTCDaemon session
- **单 UKey 串行**: 任务队列严格串行消费，不做并发下载

### 3.2 检测时机（强制）
- **启动时**: `root.after(200, self.do_check_ukey)` 自动后台检测
- **每次轮询前**: `poll_once` 开头轻量预检（异常仅 warning，不阻断）
- **手动**: 工具栏 🔑 按钮

### 3.3 检测接口
所有健康检查统一走 `UKeyClient.check_ukey_available()`，返回 `(bool, str)`。**不要**直接调 `check_pin()` 做健康检查（会消耗尝试次数可能锁卡）。

### 3.4 错误处理
- UKey 不可用不应抛出异常到 UI；业务层用返回值表达
- 任务执行阶段若 UKey 失效，调用 `service.report_failure(cfg, task_id, msg)` 通知后台

---

## 四、配置规范

### 4.1 配置文件
- **唯一来源**: `config.toml`（项目根目录，`.gitignore` 已排除）
- **模板**: `config.toml.example`（入库，任何字段增删必须同步更新）
- **读写**: 使用 `tomlkit` 保留注释与字段顺序

### 4.2 配置结构

```toml
[server]
base_url        = "http://127.0.0.1:8080"
task_endpoint   = "/api/bid-download/tasks"
upload_endpoint = "/api/bid-download/tasks/callback"
web_username    = ""
web_password    = ""

[account]
ecp_username = ""   # 统一社会信用代码
ecp_password = ""
ukey_pin     = ""

[runtime]
page_click_delay_sec = 1
download_dir         = "download"
ecp_headless         = false
minimize_to_tray     = false

[settlement]
user_name = ""
mobile    = ""
org_addr  = ""
zip       = ""
tel       = ""
email     = ""
```

### 4.3 配置变量命名（UI ↔ 配置）
- UI `StringVar` 命名统一 `<domain>_<field>_var`（如 `ecp_username_var`）
- 配置字段用 snake_case（如 `ecp_username`）
- `DesktopClientApp._toml_to_flat_config` / `_update_toml_doc` 负责两种结构的转换

### 4.4 敏感字段
- `ecp_password`、`ukey_pin`、`web_password` **禁止入库或日志输出**
- GUI 输入框必须 `show="*"` 遮蔽
- 打包 exe 时**不得**将 `config.toml` 打包进去（用户首次运行时从 example 复制）

---

## 五、日志规范

### 5.1 统一初始化
- 调用 `logging_setup.setup_logging(level, gui_queue=None, include_console=True)`
- GUI 启动时：`setup_logging(gui_queue=self.log_queue, include_console=False)`
- Console 启动时：`setup_logging(include_console=True)`

### 5.2 使用规范
- 每个模块文件顶部: `logger = logging.getLogger(__name__)`
- **禁止** `print()` 做业务日志（仅测试脚本 / PyInstaller windowed 模式下的兜底保护允许）
- **禁止** 在业务模块里 `logging.basicConfig()` —— 由 `logging_setup` 统一管理
- 异常堆栈用 `logger.exception(msg)` 或 `logger.error(msg, exc_info=True)`

### 5.3 等级
| 等级 | 使用场景 |
| --- | --- |
| `debug` | 细粒度调试信息，默认不启用 |
| `info` | 关键流程节点（登录成功、任务开始/完成、UKey 检测通过） |
| `warning` | 可恢复异常（登录过期重试、UKey 预检失败但继续执行） |
| `error` | 业务失败（下载失败、上传失败、配置错误） |
| `critical` | 需要立即停机（目前暂未使用） |

### 5.4 第三方库降噪
`logging_setup` 自动降低 `urllib3` / `selenium.webdriver.remote.remote_connection` / `WDM` 为 `WARNING`。新增吵闹的库时，在 `logging_setup.py` 追加。

---

## 六、代码规范

### 6.1 Python
- 遵循 PEP 8
- 类型注解: 至少公开 API 函数必须有；复杂返回类型用 `dataclass`（参考 `CycleResult` / `RunnerEvents`）
- 导入顺序: 标准库 → 第三方 → 本地模块（空行分隔）
- 字符串: 优先双引号；f-string 优先于 `.format()`

### 6.2 错误处理
- 业务层**不要**用 `except Exception: pass` 静默吞异常
- 必须静默时至少 `logger.warning('<context>: %s', e)` 记录
- UI 回调层（`RunnerEvents`）用 `try/except` 包裹，保证钩子异常不中断业务

### 6.3 并发
- GUI 后台任务统一用 `threading.Thread(target=..., daemon=True).start()`
- 跨线程更新 Tk 控件必须通过 `self._set_var_threadsafe()` 或 `self.root.after(0, ...)`
- Selenium 流程用 `asyncio.run(ukey_login_test(...))` 包装（`ukey_login_test` 是 async）

### 6.4 禁止事项
- 禁止在模块 import 阶段做 I/O（`config.toml` 的读取只在 `DesktopClientApp.load_config()` 内）
- 禁止用 `eval` / `exec` 解析配置
- 禁止硬编码 ECP 域名以外的 URL
- 禁止修改 `simple_test.py` 对外的函数签名（`ukey_login_test`），如需修改请通过 `ecp_flow.py` 适配层

---

## 七、打包与部署

### 7.1 构建
```powershell
.\build.cmd
```
- 配置文件: `ECPDesktopClient.spec`
- 产物: `dist/ECPDesktopClient.exe`（单文件）
- **不得**在 spec 中打包 `config.toml`、`.venv/`、`test/`、`download/`、`last_run.log`

### 7.2 部署包
交付给用户的最小包结构：

```
ECPDesktopClient/
├── ECPDesktopClient.exe
├── config.toml.example        # 用户首次运行需复制为 config.toml
├── logo.png
└── README.md                  # 使用说明
```

### 7.3 运行环境
- 必须预装 Google Chrome
- 必须插入 UKey 并启动 UTCDaemon
- 用户账户需有 `%USERPROFILE%\.wdm\` 写权限（ChromeDriver 自动下载缓存）

---

## 八、版本控制

### 8.1 .gitignore 必含
```
.venv/
__pycache__/
*.pyc
config.toml
download/
test/
last_run.log
logs/
dist/
build/
*.spec.bak
```

### 8.2 入库原则
- **入库**: 所有 `.py` 源码、`*.md` 文档、`config.toml.example`、`requirements.txt`、`*.spec`、`build.cmd`、`logo.png`
- **不入库**: 运行时生成内容（下载文件、日志、缓存）、敏感配置（`config.toml`）、测试脚本（`test/`）
- **提交规范**: 推荐 Conventional Commits（`feat:` / `fix:` / `docs:` / `refactor:` / `chore:`）

### 8.3 分支策略
- `main`: 稳定发布分支
- `develop`: 日常开发
- feature 分支命名 `feat/<topic>`、修复 `fix/<topic>`

---

## 九、扩展规范

### 9.1 新增 UI 字段
1. `_init_config_vars()` 增加 `tk.StringVar`
2. `get_runtime_config()` / `_update_toml_doc()` 同步读写
3. 配置中心页面加入对应输入框
4. `_refresh_ui_summary()` 如需汇总显示则补上
5. 同步更新 `config.toml.example`

### 9.2 新增业务流程
1. 抽象到 `server_client` 或新建 `app/services/` 风格的模块
2. 通过 `TaskRunner._execute_task` 串联
3. 新增事件钩子到 `RunnerEvents`（GUI 订阅，Console 可忽略）
4. 日志用 `logger.info`，**不**直接写 UI

### 9.3 新增配置节
1. 在 `config.toml.example` 添加新节 + 注释
2. `DesktopClientApp._toml_to_flat_config` 添加解析
3. `DesktopClientApp._update_toml_doc` 添加回写
4. `app_config.py` 的 `_DEFAULT_CFG` 更新默认值

### 9.4 新增 ECP 页面交互
- 代码放在 `simple_test.py` 内（不要新建无意义文件）
- 如需对外暴露，通过 `ecp_flow.py` re-export
- 选择器变更需在提交信息里注明 ECP 的 DOM 变化日期

---

## 十、文档要求

### 10.1 必维护文档
| 文件 | 内容 |
| --- | --- |
| `README.md` | 快速开始、模块架构、配置示例、UKey 检测 |
| `AGENTS.MD` | 本规范 |
| `docs/architecture.md` | 分层架构、执行流程、UKey 预检状态表 |
| `docs/guides/DESKTOP_CLIENT_USAGE.md` | 面向最终用户的 GUI 使用说明 |
| `docs/guides/UKEY_LOGIN_README.md` | `ukey_login` 模块的 API 参考 |
| `docs/guides/QUICKSTART_UKEY.md` | UKey 首次配置 5 分钟指引 |
| `config.toml.example` | 所有配置字段及注释 |

### 10.2 文档同步规则
以下改动必须**同一个 commit** 同步更新对应文档：
- 新增/删除配置字段 → `config.toml.example` + `DESKTOP_CLIENT_USAGE.md`
- 新增/删除模块 → `README.md` 目录结构 + `architecture.md` 分层图
- 修改公开 API 签名 → 对应 `UKEY_LOGIN_README.md` / `architecture.md`
- 新增事件钩子 → `architecture.md` 编排层说明

### 10.3 文档语言
- **简体中文** 为主（面向国内运维）
- 代码块、API 名、变量名保持英文

---

## 十一、质量保证

### 11.1 本地自测清单
提交前至少完成以下人工检查：
1. `python -m py_compile` 所有新增/修改的 `.py` 无语法错误
2. GUI 能正常启动、工具栏按钮可用
3. UKey 插入时 🔑 检测返回"可用"、状态条显示绿色
4. UKey 拔出时 🔑 检测返回"不可用"、状态条显示红色
5. 配置中心保存后，`config.toml` 内容正确回写
6. Console 模式 `python console_app.py --once` 能正常退出

### 11.2 运行日志检查
- 重要操作有 `info` 级记录
- 异常有 `warning` / `error` 级记录并带堆栈
- 无 `print()` 残留（除兜底保护）

### 11.3 性能要求
- GUI 主线程不能阻塞 > 100ms（所有 HTTP / UKey / 浏览器操作必须在后台线程）
- 日志刷新频率 200ms 一次（`_start_log_flush_loop`）
- 单次轮询网络部分不超过 30s（超时则记失败）

---

**注意**: 本规范与 `@w:\working\copilot\bid-copilot\AGENTS.MD` 共同维护前后端一致性。修改 HTTP API 协议时**必须**同步更新两侧文档。
