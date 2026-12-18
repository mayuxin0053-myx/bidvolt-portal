# 招标文件深度解析（bid-parsing）集成实施计划

> **创建日期**: 2026-04-21
> **状态**: 规划已确认（路径 A），待实施
> **目标**: 将独立项目 `bid-parsing` 的「7 维度招标文件智能解析」能力作为独立模块整合进 `bid-copilot`，与现有「公告扫描（`analyzer/`）」「公告 LLM 资质提取（`services/bid_analyzer.py`）」并列，**不合并、不替代**，通过模块边界保持代码清晰

---

## 1. 需求背景

`bid-copilot` 现有两条 AI 分析链路：

1. **`app/analyzer/`** — 公告程序化扫描（docx/xlsx 正则+结构化解析，不调 LLM）
2. **`app/services/bid_analyzer.py`** — 公告 LLM 资质要求提取（单维度：`BidRequirement`，回写 `NoticeLot.bidder_type`）

两者均围绕「ECP 爬虫抓回的公告」，**维度窄、上下文受限**。

`bid-parsing` 解决另一个场景：

- 用户**手工上传**一份完整招标文件（可能是 zip / rar / 7z，也可能直接是 PDF/DOCX/PPTX）
- 文件内部含多个分册（投标人须知、评标办法、合同条款、技术规范等）
- 需要 **7 个维度的深度尽调**：基础信息、资格要求、评分标准、投标文件格式、废标条款、提交清单、合同风险
- 需要 Navigator Agent 先分析章节目录，再让 7 个 Extraction Agent **并行**提取
- 需要导出 Word/Excel 报告

两个链路不重叠：前者面向"公告流"（广度，自动化），后者面向"单文件尽调"（深度，交互式）。

---

## 2. 已确认的关键设计决策

| # | 决策项 | 结果 |
|---|--------|------|
| 1 | 集成路径 | **路径 A** — 新增独立模块 `app/parser/` 与 `/parse` 路由蓝图，与现有 `analyzer/`、`bid_analyzer.py` 并列，复用 `User/Enterprise/chunked_upload/permissions` |
| 2 | 业务数据隔离 | `ParseTask` 等 4 张新表全部按企业隔离（冗余 `enterprise_id` 字段）；`super_admin` 绕过过滤 |
| 3 | 前端入口 | **主入口**：`/unzip/<id>` 解压任务明细页标题栏（`page-title-bar`）右侧新增「AI 分析」按钮；**次入口**：主导航「文件解析」菜单项（`/parse`）进入列表/上传页。**不在** `/bid-downloads` 页加按钮（标书下载产物如需解析，先走解压助手再发起） |
| 4 | URL 前缀 | `/parse`（bid-parsing 原为 `/tasks`，改名避免与现有"任务"语义歧义） |
| 5 | 上传机制 | 统一走 `app.chunked_uploader` 单例，新增 `/api/parse/upload/{init,chunk,status,complete,abort}`（与解压助手、下载回调对称，第 3 套） |
| 6 | 依赖策略 | 保留 `bid-parsing` 原实现（`langchain-core` + `langchain-openai`），不改写为原生 openai SDK（省工；日后如要砍 langchain 另议） |
| 7 | 文档解析引擎 | 默认 `pymupdf`（轻量、纯 CPU）；`docling` / `docling-remote` 作为可选配置保留，不入 `requirements.txt` |
| 8 | 7 维度 prompt | 原样搬运，暂不与 `bid_analyzer.py` 的公告提取 prompt 合并 |
| 9 | 数据库迁移 | `db.create_all()` 自动建 4 张新表；**无需** `ALTER TABLE`；沿用 `_init_db()` 幂等模式 |
| 10 | 部署方式 | 与主应用同一 gunicorn sync worker；不切换 gevent（LangChain + `ThreadPoolExecutor` 在 sync 下工作正常） |

### 2.1 待定项（实施时再拍板）

| # | 待定项 | 默认建议 |
|---|--------|----------|
| A | `/parse/upload` 手动上传入口是否保留 | **保留**，作为次入口；用户也可直接上传招标文件（未走解压助手的场景） |
| B | `ParseTask` 与 `UnzipTask` 的关联强度 | **弱关联**：新增可空外键 `source_unzip_task_id`，删除 `UnzipTask` 时不级联删除 `ParseTask`（保留分析结果） |
| C | 是否保留 `langchain-openai` | **保留**（路径 A 决策 6）。日后若发现 token 计费/限流与 `bid_analyzer.py` 不一致再统一 |
| D | 上传大小上限 | 沿用 `UNZIP_CONFIG.max_size_mb`（当前 500MB），不单独配置 |
| E | 从解压任务发起时是否重复解压 | **否**，parser 直接扫描 `UnzipTask.extract_folder`（已解压目录），跳过 `extracting` 阶段，节省时间和磁盘 |

---

## 3. 模块边界与目录结构

### 3.1 新增目录/文件

```
bid-copilot/app/
├── parser/                              # ← 新增：文档深度解析业务包（对标 analyzer/）
│   ├── __init__.py                      # 导出 run_all_agents / parse_document / extract_and_scan / scan_extracted_dir
│   ├── file_scanner.py                  # ← 搬 bid-parsing/app/services/file_extractor.py，新增 scan_extracted_dir（给已解压目录扫描用）
│   ├── doc_parser.py                    # ← 原样搬 bid-parsing/app/services/doc_parser.py
│   ├── chapter_splitter.py              # ← 原样搬 bid-parsing/app/services/chapter_splitter.py
│   └── llm_agents.py                    # ← 原样搬 bid-parsing/app/services/llm_agents.py
├── routes/
│   └── parse_tasks.py                   # ← 新增：/parse 蓝图（基于 bid-parsing/app/routes/tasks.py 改造）
├── templates/
│   ├── parse_tasks.html                 # ← 搬 bid-parsing/app/templates/tasks.html，改 base.html 继承
│   ├── parse_task_detail.html           # ← 搬 bid-parsing/app/templates/task_detail.html，改 base.html 继承
│   └── unzip_detail.html                # ← 修改：在 page-title-bar 右侧加「AI 分析」按钮（已有文件）
└── models.py                            # ← 追加 4 张新表 + DIMENSIONS 常量
```

### 3.2 不动的现有模块

| 模块 | 职责 | 保持不变 |
|------|------|:--------:|
| `app/analyzer/` | 公告程序化扫描（docx 正则、xlsx 货物清单） | ✅ |
| `app/services/bid_analyzer.py` | 公告 LLM 资质提取（单维度 `BidRequirement`） | ✅ |
| `app/routes/analysis.py` | 公告分析路由（`/api/notices/<id>/analyze`） | ✅ |
| `app/routes/unzip.py` | 解压助手后端 | ✅（新增路由 `/api/parse/from-unzip/<id>` 放在 `parse_tasks.py`，不改 `unzip.py`） |
| `app/routes/bid_downloads.py` | 标书下载任务 | ✅ 完全不动 |
| `app/services/chunked_upload.py` | 分片上传单例 | ✅（第 3 套路由直接复用） |
| `app/utils/zip_helpers.py` | ZIP 解压工具 | ✅ |
| `app/templates/bid_downloads.html` | 下载任务列表页 | ✅ 完全不动（不加跳转按钮） |

### 3.3 三套 AI/扫描链路对照

| 链路 | 触发方式 | 目标对象 | 维度 | 产物 |
|------|---------|---------|------|------|
| `analyzer/` | 爬虫完成后 scheduler 自动调用 | 公告 ZIP | 结构化（分标、货物清单、通用资格） | `NoticeLot`/`NoticeLotPackage`/`NoticeScanCache` |
| `services/bid_analyzer.py` | `/api/notices/<id>/analyze`（scheduler 或人工） | 公告 ZIP 内 docx/xlsx | 单维度（资质要求） | `BidRequirement` + 回写 `NoticeLot.bidder_type` |
| **`parser/`（新）** | **主**: 解压任务明细页标题栏「AI 分析」按钮 → `POST /api/parse/from-unzip/<unzip_task_id>`；**次**: `/parse/upload` 直接上传招标文件 | 任意招标文件（含嵌套压缩包、PDF/DOCX/PPTX/XLSX） | 7 维度（基础信息、资格、评分、格式、废标、清单、合同风险） | `ParseTask`/`TaskDocument`/`DocumentChapter`/`ParseResult` + Word/Excel 导出 |

**模块清晰度**：三者**输入不同、输出不同、触发时机不同**，无共享状态。`parser/` 和 `analyzer/` 同级，通过包名直接表达意图。

---

## 4. 数据模型变更

### 4.1 新增 4 张表（`app/models.py` 追加）

照搬 `@w:/working/copilot/bid-parsing/app/models.py:55-166`，**每张表额外加**：

- `user_id = db.Column(db.Integer, db.ForeignKey('user.id'))`
- `enterprise_id = db.Column(db.Integer, db.ForeignKey('enterprise.id'), index=True)`

#### `ParseTask`

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | Integer | PK |
| `filename` | String(500) | 存储文件名（UUID） |
| `original_name` | String(500) | 原始文件名 |
| `file_size` | BigInteger | 文件大小 |
| `file_type` | String(10) | pdf/docx/zip/rar/7z |
| `status` | String(20) | pending / extracting / parsing / analyzing / done / error |
| `total_pages` | Integer | 总页数 |
| `current_step` | String(200) | 当前阶段描述 |
| `progress_pct` | Integer | 0–100 |
| `error_msg` | Text | 错误信息 |
| `total_prompt_tokens` | Integer | Prompt token 累计 |
| `total_completion_tokens` | Integer | Completion token 累计 |
| `total_llm_calls` | Integer | LLM 调用次数 |
| `estimated_cost` | Float | 预估费用（元） |
| `source_unzip_task_id` | Integer FK(unzip_task.id) NULLABLE INDEX | 可选：从解压任务发起解析的关联；**弱关联**，删除 `UnzipTask` 不级联删除 `ParseTask` |
| `user_id` | Integer FK(user.id) | 发起人 |
| `enterprise_id` | Integer FK(enterprise.id) INDEX | 租户隔离 |
| `created_at` | DateTime | 创建时间 |
| `finished_at` | DateTime | 完成时间 |

#### `TaskDocument`

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | Integer | PK |
| `task_id` | Integer FK(parse_task.id) INDEX | 父任务 |
| `doc_name` | String(500) | 文档名 |
| `doc_path` | String(1000) | 解压后绝对路径 |
| `doc_type` | String(10) | pdf/docx/... |
| `file_size` | BigInteger | 字节数 |
| `parse_status` | String(20) | pending/parsing/done/error |
| `page_count` | Integer | 页数 |
| `error_msg` | Text | 错误 |

#### `DocumentChapter`

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | Integer | PK |
| `task_id` | Integer FK(parse_task.id) INDEX | 父任务 |
| `doc_id` | Integer FK(task_document.id) INDEX | 所属文档 |
| `chapter_name` | String(300) | 章节名 |
| `sequence` | Integer | 顺序 |
| `start_page` | Integer | 起始页 |
| `end_page` | Integer | 结束页 |
| `content` | Text(MEDIUMTEXT) | 章节正文 Markdown（可能长，MySQL 下用 MEDIUMTEXT） |
| `token_count` | Integer | 估算 token 数 |

#### `ParseResult`

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | Integer | PK |
| `task_id` | Integer FK(parse_task.id) INDEX | 父任务 |
| `dimension` | String(30) | basic_info/eligibility/... |
| `result_json` | Text(MEDIUMTEXT) | 维度结果 JSON（字段名为中文） |
| `source_pages` | String(200) | 来源页码 "3,5-8,12" |
| `source_doc` | String(500) | 来源文档名（多个用 `, ` 分隔） |
| `prompt_tokens` | Integer | |
| `completion_tokens` | Integer | |
| `llm_calls` | Integer | |
| `created_at` | DateTime | |

### 4.2 新增常量（放 `models.py` 顶部 `Post` 之后）

```python
# 招标文件解析维度
DIMENSIONS = [
    'basic_info', 'eligibility', 'scoring', 'bid_format',
    'invalid_bid', 'checklist', 'contract_risk',
]

DIMENSION_LABELS = {
    'basic_info': '基础信息',
    'eligibility': '资格要求',
    'scoring': '评分标准',
    'bid_format': '投标文件格式',
    'invalid_bid': '废标条款',
    'checklist': '提交文件清单',
    'contract_risk': '合同风险',
}

PARSE_STATUS_LABELS = {
    'pending': '等待处理',
    'extracting': '解压文件',
    'parsing': '解析文档',
    'analyzing': 'AI 分析',
    'done': '已完成',
    'error': '出错',
}
```

### 4.3 不变的数据

所有现有表（`Notice`、`NoticeLot`、`NoticeLotPackage`、`NoticeScanCache`、`BidRequirement`、`Enterprise`、`User`、`UnzipTask`、`BidDownloadTask`、`NoticeAnalyzeTask`、`ClientVersion`）**一字不改**。

---

## 5. 配置变更

### 5.1 `config.toml` 新增节

```toml
[parser]
engine = "pymupdf"                 # pymupdf / docling / docling-remote
upload_dir = "parse_uploads"
extract_dir = "parse_extracted"
max_size_mb = 500                  # 沿用与 [unzip] 一致的默认值
allowed_extensions = ["pdf", "docx", "doc", "pptx", "ppt", "xlsx", "xls", "wps", "et", "dps", "zip", "rar", "7z", "tar", "gz"]

[parser.docling]
timeout = 300
table_structure = true

[parser.docling_remote]
base_url = "http://localhost:5001"
timeout = 600
```

### 5.2 `[llm.<provider>]` 扩展字段（向后兼容）

现有：`api_key / base_url / model / max_chars / max_tokens / context_chars`

**新增**：

```toml
[llm.deepseek]
# ↑ 现有字段保持不变
max_chunk_chars          = 30000     # ← 新增：parser 分块单次上限
max_concurrent           = 8          # ← 新增：LLM 全局并发上限（parser 使用 Semaphore）
temperature              = 0.1        # ← 新增
input_price_per_million  = 1.0        # ← 新增：预估成本计算用
output_price_per_million = 2.0        # ← 新增
```

### 5.3 `app/config.py` 变更

- `_load_provider(p)` 增加新字段读取（默认值保留，老配置零影响）
- 新增 `PARSER_CONFIG` 字典（engine / docling / docling_remote）
- 新增 `PARSE_UPLOAD_CONFIG` 字典（upload_dir / extract_dir / max_size_mb / allowed_extensions），`os.makedirs(..., exist_ok=True)` 创建目录

---

## 6. 依赖变更

### 6.1 `requirements.txt` 新增

```
PyMuPDF>=1.24
pdfplumber>=0.11
python-pptx>=1.0
langchain-core>=0.3
langchain-openai>=1.0
py7zr>=0.20          # 若原先未安装；解压助手文档说"可选懒加载"，这里改必装
rarfile>=4.0         # 同上
```

> `olefile`、`openpyxl`、`python-docx`、`httpx`、`Flask`、`Flask-SQLAlchemy`、`Flask-Login` 已有，不重复列。
> `docling` 故意不加（体积大，按 engine 选择性安装）。

### 6.2 部署侧注意

- `rarfile` 依赖系统 `unrar` 命令。tuke 服务器需 `apt install unrar` 或 `yum install unrar`；若已安装跳过。
- `PyMuPDF` 在 Linux 有预编译 wheel，正常 `pip install` 即可。
- 预估新增磁盘占用：`parse_uploads/` + `parse_extracted/` + 依赖包 ~100MB。

---

## 7. 路由规划

### 7.1 新增蓝图 `app/routes/parse_tasks.py`

URL 前缀 `/parse`，全部 `@login_required`，查询统一 `scope_query(..., ParseTask.enterprise_id)`。

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/parse` | 任务列表页（模板 `parse_tasks.html`），次入口 |
| GET | `/parse/<int:task_id>` | 任务详情页（模板 `parse_task_detail.html`） |
| POST | `/parse/upload` | 单次小文件上传（次入口，XHR，返回 `{task_id}`） |
| POST | `/api/parse/from-unzip/<int:unzip_task_id>` | **主入口**：基于解压任务发起，见 §7.3 |
| POST | `/parse/<int:task_id>/delete` | 删除任务 |
| GET | `/parse/<int:task_id>/status` | 任务状态 JSON |
| GET | `/parse/list.json` | 任务列表 JSON（前端轮询） |
| GET | `/parse/<int:task_id>/stream` | SSE 进度推送（DB 轮询实现，兼容多 worker） |
| POST | `/parse/<int:task_id>/reanalyze/<dimension>` | 单维度重新分析（章节从 DB 读） |
| GET | `/parse/<int:task_id>/export/word` | 导出 Word |
| GET | `/parse/<int:task_id>/export/excel` | 导出 Excel |

### 7.2 分片上传路由（第 3 套对称接口）

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/parse/upload/init` | 初始化分片会话，返回 `upload_id` |
| POST | `/api/parse/upload/chunk` | 上传单个分片（幂等） |
| GET | `/api/parse/upload/status` | 查询已收分片 |
| POST | `/api/parse/upload/complete` | 合并分片 → 创建 `ParseTask` → 启动后台线程 |
| POST | `/api/parse/upload/abort` | 中断 |

实现参考：`@w:/working/copilot/bid-copilot/app/routes/unzip.py` 中解压助手的 chunked_upload 路由组。业务终态 `_finalize_parse_upload(archive_path, original_filename, user_id, enterprise_id)` 与 `_finalize_unzip_upload` 同结构。

### 7.3 从解压任务发起解析（主入口）

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/parse/from-unzip/<int:unzip_task_id>` | 基于已完成的解压任务发起深度解析，见 §7.3.1 详细流程 |

#### 7.3.1 `/api/parse/from-unzip/<id>` 业务流程

1. `UnzipTask.query.get_or_404(unzip_task_id)` 取任务
2. 校验 `task.status == 'completed'`；否则 400 `{"error": "解压任务未完成，无法发起解析"}`
3. 校验企业权限：`task.enterprise_id == current_user.enterprise_id`（super_admin 绕过）；否则 403
4. 幂等检查：若已存在 `ParseTask.source_unzip_task_id == unzip_task_id` 且 `status not in ('error',)`，直接返回该任务 id，不重复创建
5. 创建新 `ParseTask`：
   - `filename = task.archive_name or task.original_filename`
   - `original_name = task.original_filename`
   - `file_size = task.archive_size`
   - `file_type = Path(original_name).suffix.lower().lstrip('.')`
   - `source_unzip_task_id = unzip_task_id`
   - `user_id = current_user.id, enterprise_id = current_user.enterprise_id`
   - `status = 'parsing'`（跳过 `extracting` 阶段）
6. 后台线程启动 `_run_parse_pipeline_from_unzip(task_id, extract_folder)`：
   - 跳过 §9.5 原 `_run_parse_pipeline` 中的 "阶段 1：文件预处理"
   - 直接调用 `app.parser.file_scanner.scan_extracted_dir(extract_folder)` 收集文档列表
   - 进入 "阶段 2：文档解析" → "阶段 3：AI 分析"
7. 响应 `{"task_id": <new_parse_task_id>}`；前端 JS 跳转 `/parse/<task_id>`

### 7.4 蓝图注册

`app/routes/__init__.py` 加：

```python
from app.routes.parse_tasks import bp as parse_tasks_bp
app.register_blueprint(parse_tasks_bp)
```

---

## 8. 前端变更要点

### 8.1 `base.html` 导航

在现有"解压助手""标书下载"之后加"文件解析"菜单项：

```html
<li><a href="{{ url_for('parse_tasks.task_list') }}">文件解析</a></li>
```

（所有登录用户可见，权限按企业过滤在后端完成。）

### 8.2 `parse_tasks.html` / `parse_task_detail.html`

- `{% extends "base.html" %}`（从 bid-parsing 的简易 base 迁过来）
- 样式对齐 bid-copilot 的扁平化设计（色板 `#3498db`/`#2c3e50`/`#f8f9fa`）
- 上传组件接入 `chunked_upload`（大于 50MB 自动分片），参考 `@w:/working/copilot/bid-copilot/app/templates/unzip.html` 的分片前端写法
- 任务列表增加"所属企业"列（仅 super_admin 可见）
- SSE 进度条保留 bid-parsing 原实现（`EventSource(/parse/<id>/stream)`）

### 8.3 解压明细页「AI 分析」按钮（主入口，第 1 期）

**DOM 插入位置**：`@w:/working/copilot/bid-copilot/app/templates/unzip_detail.html:6-10` 现有结构

```html
<div class="page-title-bar">
    <div class="page-title-left">
        <a href="..." class="back-link">&larr; 返回</a>
    </div>
    <!-- ↓ 新增：page-title-right 容器 + AI 分析按钮 -->
    <div class="page-title-right">
        {% if task.status == 'completed' %}
        <button class="btn btn-primary btn-sm" onclick="startAIAnalysis()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 2l2.09 6.26L20 9.27l-5 4.87L16.18 21 12 17.77 7.82 21 9 14.14l-5-4.87 5.91-1.01L12 2z"/>
            </svg>
            AI 分析
        </button>
        {% endif %}
    </div>
</div>
```

**样式要点**：
- `.page-title-bar` 已是 flex 布局（假设），`page-title-right` 用 `margin-left: auto` 推到右侧；若不是 flex，需改为 `display: flex; justify-content: space-between; align-items: center;`
- 按钮样式对齐现有 `btn btn-primary btn-sm`（与「打包下载全部」按钮视觉一致）
- SVG 图标用星形或闪电（示意 AI/智能），风格与现有按钮图标一致

**显示条件**：`task.status == 'completed'`（只有解压成功后才能发起分析）

**JS 行为**（写在 `unzip_detail.html` 页面内 `<script>`）：

```javascript
async function startAIAnalysis() {
    // 幂等：后端会自动返回已存在的 ParseTask id
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.innerText = '创建中...';
    try {
        const res = await fetch(`/api/parse/from-unzip/${TASK_ID}`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '创建失败');
        window.location.href = `/parse/${data.task_id}`;
    } catch (e) {
        alert('发起 AI 分析失败: ' + e.message);
        btn.disabled = false;
        btn.innerText = 'AI 分析';
    }
}
```

---

## 9. 核心实现改造点（bid-parsing → bid-copilot 差异清单）

### 9.1 `app/parser/file_scanner.py`

基于 `@w:/working/copilot/bid-parsing/app/services/file_extractor.py`，**改动**：

- 移除私有 `_extract_zip` / `_extract_tar` / `_extract_7z` / `_extract_rar`，改为 import 使用 `app.routes.unzip._extract_archive_to_dir`（或抽出到 `app/utils/archive_helpers.py` 共享）
- 保留 `extract_and_scan(file_path, extract_dir) -> list[dict]` 的外部签名（用于 `/parse/upload` 路径）
- **新增** `scan_extracted_dir(extract_folder) -> list[dict]` 函数（用于 `/api/parse/from-unzip/<id>` 路径）：不解压，直接 `os.walk()` 已解压目录，按 `DOC_EXTENSIONS` 过滤、去重、返回文档列表；内部复用原 `_recursive_extract` 的收集逻辑（拆出公共部分）
- 保留 `_fix_zip_filename`、`_shorten_path` 作为 bid-parsing 原逻辑的兜底（bid-copilot 的 unzip 已有 `fix_zip_filename`，可替换掉此处的实现）

### 9.2 `app/parser/llm_agents.py`

原样搬运 `@w:/working/copilot/bid-parsing/app/services/llm_agents.py`，**仅改 import**：

- `from app.config import LLM_CONFIG` → 保持不变（已在 bid-copilot 存在）
- `from app.models import DIMENSIONS, DIMENSION_LABELS` → 保持不变（4.2 节添加后）
- `LLM_MAX_CONCURRENT = int(LLM_CONFIG.get('max_concurrent', 8))` → 保持不变（5.2 节新增字段后）

### 9.3 `app/parser/doc_parser.py`

**完全原样搬运**，无改动。

### 9.4 `app/parser/chapter_splitter.py`

**完全原样搬运**，无改动。

### 9.5 `app/routes/parse_tasks.py`

基于 `@w:/working/copilot/bid-parsing/app/routes/tasks.py` 改写，**新增两条触发路径**（`/parse/upload` 和 `/api/parse/from-unzip/<id>`），**关键差异**：

| bid-parsing 原实现 | bid-copilot 新实现 |
|---|---|
| `bp = Blueprint('tasks', __name__, url_prefix='/tasks')` | `bp = Blueprint('parse_tasks', __name__, url_prefix='/parse')` |
| 所有模板 `render_template('tasks.html', ...)` | `render_template('parse_tasks.html', ...)` |
| `ParseTask.query.order_by(...)` | `scope_query(ParseTask.query, ParseTask.enterprise_id).order_by(...)` |
| 创建 task 时无 user/enterprise | 填 `user_id=current_user.id, enterprise_id=current_user.enterprise_id` |
| 删除 task 只校验存在 | 加 `_get_owned_task(task_id)` 企业权限校验（对标 `unzip.py:_get_owned_task`） |
| `/upload/chunk` + `/upload/complete` 内联实现 | **删除**，改由 `/api/parse/upload/*` 的 chunked_upload 路由替代 |
| 小文件上传 `/upload` | 保留，沿用原签名 |
| `from app.services.file_extractor import extract_and_scan` | `from app.parser.file_scanner import extract_and_scan` |
| `from app.services.doc_parser import parse_document` | `from app.parser.doc_parser import parse_document` |
| `from app.services.chapter_splitter import split_chapters` | `from app.parser.chapter_splitter import split_chapters` |
| `from app.services.llm_agents import run_all_agents, navigate_chapters, extract_dimension, TokenUsage` | `from app.parser.llm_agents import ...` |

### 9.6 `_finalize_parse_upload()`（新增函数）

对标 `@w:/working/copilot/bid-copilot/app/routes/unzip.py` 的 `_finalize_unzip_upload()`，签名：

```python
def _finalize_parse_upload(archive_path: str, original_filename: str,
                           user_id: int, enterprise_id: int) -> ParseTask:
    """单次上传与分片上传共用的业务终态（/parse/upload 路径）：
    1. 计算文件大小、类型
    2. 创建 ParseTask 记录（source_unzip_task_id = None）
    3. 移动文件到 PARSE_UPLOAD_CONFIG['upload_dir']
    4. 启动后台 _run_parse_pipeline(task.id, save_path) 线程（从阶段 1 开始）
    5. 返回新建的 task
    """
```

### 9.7 `_start_parse_from_unzip()`（新增函数）

对应 `/api/parse/from-unzip/<id>` 触发路径，不经过上传、不重复解压：

```python
def _start_parse_from_unzip(unzip_task: UnzipTask, user_id: int,
                             enterprise_id: int) -> ParseTask:
    """基于已完成的 UnzipTask 创建 ParseTask：
    1. 幂等：查询 source_unzip_task_id 是否已有非 error 的 ParseTask，有则返回旧的
    2. 创建 ParseTask:
       - source_unzip_task_id = unzip_task.id
       - original_name = unzip_task.original_filename
       - status = 'parsing'（跳过 extracting 阶段）
    3. 启动后台 _run_parse_pipeline_from_dir(task.id, unzip_task.extract_folder)
    4. 返回新建（或复用）的 task
    """
```

### 9.8 两条流水线

- `_run_parse_pipeline(task_id, file_path)` —— 原 bid-parsing 完整 4 阶段：extracting → parsing → analyzing → done
- `_run_parse_pipeline_from_dir(task_id, extract_folder)` —— 跳过 extracting，直接调 `scan_extracted_dir(extract_folder)` 收集文档，然后 parsing → analyzing → done

两者共享「阶段 2 / 3 / 完成」的代码（抽成公共函数 `_parse_documents_and_analyze(task, doc_list)`），避免重复。

---

## 10. 实施步骤（TODO）

| # | 阶段 | 文件 / 模块 | 预估 |
|---|------|-------------|:----:|
| 1 | **依赖 & 配置** | `requirements.txt`、`config.example.toml`、`app/config.py` | 0.5h |
| 2 | **模型层** | `app/models.py` — 新增 4 表 + `DIMENSIONS` 常量 | 0.5h |
| 3 | **parser 包** | `app/parser/__init__.py`、`file_scanner.py`、`doc_parser.py`、`chapter_splitter.py`、`llm_agents.py` | 1h（主要是 import 调整和 `file_scanner.py` 去重逻辑） |
| 4 | **路由层** | `app/routes/parse_tasks.py` + `app/routes/__init__.py` 注册 | 2h |
| 5 | **分片上传路由** | `parse_tasks.py` 中接入 `app.chunked_uploader`，新增 `/api/parse/upload/*` | 0.5h（复用解压助手代码模式） |
| 6 | **模板** | `templates/parse_tasks.html`、`parse_task_detail.html` + `base.html` 导航项 | 1.5h（改继承、接分片上传 JS） |
| 7 | **解压明细页「AI 分析」按钮** | `unzip_detail.html` 改 title bar + JS `startAIAnalysis()` + `parse_tasks.py` 新增 `/api/parse/from-unzip/<id>` + `_start_parse_from_unzip` + `_run_parse_pipeline_from_dir` | 1h |
| 8 | **样式补充** | `app/static/css/style.css`（若 bid-parsing 有独有样式） | 0.3h |
| 9 | **本地验证** | 跑一个 PDF、一个含多 docx 的 zip；验证 7 维度都出结果；导出 Word/Excel | 0.5h |
| 10 | **文档同步** | `AGENTS.MD`（加"26. 文件解析规范"章节）、`API.md`（加 `/parse/*` 段）、`DATABASE.md`（加 4 表） | 1h |
| 11 | **部署** | scp 所有变更文件 → `ssh tuke 'apt install unrar' → pip install → ./run.sh restart app` | 0.5h |
| 12 | **联调验证** | 大文件分片上传、企业隔离（切 enterprise_admin 账号验证）、SSE 进度、LLM 并发限制 | 1h |
| **合计** | | | **~9h** |

> 阶段 7（解压明细页「AI 分析」按钮 + `/api/parse/from-unzip/<id>`）是**主入口**，不可省略；与阶段 4（路由层）同日完成为佳，便于端到端联调。

---

## 11. AGENTS.MD 新增章节草案

```markdown
### 26. 文件深度解析规范（parser/）

- **模块**: `app/parser/`（`doc_parser.py` + `chapter_splitter.py` + `llm_agents.py` + `file_scanner.py`）
- **业务定位**: 从解压任务明细页「AI 分析」按钮或 `/parse/upload` 直传发起的**完整招标文件 7 维度深度尽调**，与 `analyzer/`（公告结构化）和 `services/bid_analyzer.py`（公告 LLM 资质提取）**并列**、不重叠
- **主入口**: `POST /api/parse/from-unzip/<unzip_task_id>`（复用解压任务的 `extract_folder`，跳过重复解压）；**次入口**: `/parse/upload` 直接上传招标文件
- **7 维度**: basic_info（基础信息）、eligibility（资格要求）、scoring（评分标准）、bid_format（投标文件格式）、invalid_bid（废标条款）、checklist（提交清单）、contract_risk（合同风险）
- **流程**: 解压/扫描 → 多格式文档解析（PDF/DOCX/PPTX/XLSX，PDF 走 PyMuPDF 或 Docling）→ 章节分割 → Navigator Agent 分配 → 7 Agent 并行 Map-Reduce → 导出 Word/Excel
- **LLM 配置**: `config.toml [llm.<provider>]`
  - `max_chunk_chars`（默认 30000）— 单块上限
  - `max_concurrent`（默认 8）— 全局 LLM 并发上限（`threading.Semaphore`，所有 `_llm_invoke()` 必须持有）
  - `temperature`、`input_price_per_million`、`output_price_per_million`
- **禁止直接调 `llm.invoke()`**：必须用 `_llm_invoke(llm, messages)`（并发限流）
- **数据模型**: `ParseTask` / `TaskDocument` / `DocumentChapter` / `ParseResult`，按 `enterprise_id` 租户隔离
- **路由前缀**: `/parse`；分片上传复用 `app.chunked_uploader`（第 3 套对称路由 `/api/parse/upload/*`）
- **进度推送**: SSE (`/parse/<id>/stream`)，后端 DB 轮询实现兼容多 worker
- **导出**: `python-docx` 生成 Word 报告，`openpyxl` 生成 Excel 报告（每维度一个 sheet）
```

---

## 12. API.md 新增章节草案

```markdown
## 招标文件深度解析 API

### 主入口：从解压任务发起（推荐）

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/parse/from-unzip/<unzip_task_id>` | 基于已完成的解压任务创建解析任务，跳过重复解压。幂等：若已存在非 error 的 ParseTask，返回原 task_id |

### 页面路由

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/parse` | 解析任务列表 |
| GET | `/parse/<id>` | 任务详情 |

### 任务管理

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/parse/upload` | 小文件上传（multipart，字段 `file`） |
| POST | `/parse/<id>/delete` | 删除任务 |
| GET | `/parse/<id>/status` | 任务状态 JSON |
| GET | `/parse/list.json` | 任务列表 JSON |
| GET | `/parse/<id>/stream` | SSE 进度事件（event: progress/token/done/error） |
| POST | `/parse/<id>/reanalyze/<dimension>` | 单维度重新分析 |
| GET | `/parse/<id>/export/word` | 导出 Word |
| GET | `/parse/<id>/export/excel` | 导出 Excel |

### 分片上传（次入口，第 3 套对称 API，复用 chunked_upload）

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/parse/upload/init` | 初始化，返回 `upload_id` |
| POST | `/api/parse/upload/chunk` | 上传单个分片 |
| GET | `/api/parse/upload/status` | 查询已收分片 |
| POST | `/api/parse/upload/complete` | 合并分片并启动解析任务 |
| POST | `/api/parse/upload/abort` | 中断 |
```

---

## 13. 兼容性与回滚

### 13.1 兼容性

- **零破坏**：所有新增表、新增路由、新增模板文件；旧 API/模型一字不改
- **配置向后兼容**：`[llm.<provider>]` 新字段均有默认值；老 `config.toml` 无需修改
- **依赖新增而非替换**：`langchain-openai` 并存 `openai` SDK（分别用于 `parser/` 和 `bid_analyzer.py`）
- **数据库**：`db.create_all()` 幂等；无 `ALTER TABLE` 需求

### 13.2 回滚策略

1. **代码回滚**：移除 `app/parser/` 目录、`app/routes/parse_tasks.py`、两个模板文件、`app/routes/__init__.py` 中的注册语句；`models.py` 删除 4 表定义（或保留不影响）
2. **数据库清理**（可选）：`DROP TABLE parse_result, document_chapter, task_document, parse_task;`
3. **依赖清理**（可选）：`pip uninstall langchain-core langchain-openai pdfplumber python-pptx PyMuPDF`
4. **磁盘清理**：`rm -rf parse_uploads/ parse_extracted/`

### 13.3 功能开关（可选加固）

在 `app/config.py` 加 `PARSER_ENABLED = _cfg.get('parser', {}).get('enabled', True)`，蓝图注册处判断，便于一键禁用。

---

## 14. 风险与测试点

| 风险 | 缓解 |
|------|------|
| LLM 并发超限 | `_llm_semaphore`（Semaphore(max_concurrent)）全局限流；所有调用走 `_llm_invoke` |
| PDF 解析耗时长阻塞 worker | 后台线程 `threading.Thread(daemon=True)`；sync gunicorn 下不占 worker |
| langchain-openai 与 bid-copilot openai SDK 版本冲突 | 两者底层都是 `openai` Python SDK；锁版本并在 CI 验证 |
| MySQL 下 `content` / `result_json` 长度超 TEXT 上限 | 字段声明 `db.Text(length=16777215)`（MEDIUMTEXT，16MB） |
| 上传大文件导致磁盘占满 | 沿用 `UNZIP_CONFIG.max_size_mb=500MB` 上限；清理脚本定期清 `parse_extracted/` |
| rarfile 需 unrar 系统命令 | 部署步骤明确 `apt install unrar`；失败时捕获 `RuntimeError` 转 `error_msg` |
| 租户隔离泄漏 | 所有查询走 `scope_query`；`_get_owned_task` 校验 `task.enterprise_id == current_user.enterprise_id` |
| Navigator Agent 返回格式异常 | 已有兜底：JSON 解析失败时全量分配（`llm_agents.py:177`） |
| 单维度 LLM 输出截断 | 已有兜底：`_is_json_truncated` + 精简 prompt 重试 + `_clean_json_response` 修复括号 |

### 14.1 必测场景

1. **主入口：从解压任务发起**：解压助手上传 zip → 解压完成 → 明细页点「AI 分析」按钮 → 跳转 `/parse/<id>` → 整流程 done（`extracting` 阶段被跳过，日志可见）
2. **主入口幂等**：同一个已完成的解压任务点两次「AI 分析」→ 第二次直接跳回原 ParseTask，不重复创建
3. **主入口权限**：status=processing 或 failed 的解压任务不应显示按钮；强行 POST 返回 400
4. **次入口：小文件直传**：100KB DOCX → `/parse/upload` → 整流程 done
5. **次入口：大文件分片**：200MB ZIP（含 PDF/DOCX/XLSX）→ 分片上传 → 解压 → 7 维度出结果
6. **PDF 解析**：纯 PDF 文件直传 → Navigator 正确分配章节
7. **企业隔离**：A 企业 user1 的解压任务，B 企业 user2 `POST /api/parse/from-unzip/<id>` → 403
8. **super_admin 越权查看**：super_admin `/parse` 看全部
9. **并发**：同时启动 5 个任务 → LLM 并发限制生效（不超 8 个 in-flight）
10. **SSE 断连重连**：浏览器刷新 → 进度从 DB 恢复，SSE 重连继续推
11. **单维度重分析**：已 done 任务对 `scoring` 维度重跑 → token 累加、source_pages 更新
12. **导出**：Word 正常打开；Excel 每维度一个 sheet
13. **错误处理**：rar 文件但系统无 unrar → task.status='error' + 有 error_msg
14. **级联删除**：删除 `UnzipTask` → 对应 `ParseTask` 保留（弱关联，仅 `source_unzip_task_id` 悬空）

---

## 15. 部署 Checklist（tuke）

```bash
# 1) 系统依赖
ssh tuke 'which unrar || sudo apt-get install -y unrar'

# 2) 代码同步
scp requirements.txt config.example.toml PARSER_INTEGRATION_PLAN.md tuke:/opt/bid-copilot/
scp app/config.py app/models.py tuke:/opt/bid-copilot/app/
scp -r app/parser tuke:/opt/bid-copilot/app/
scp app/routes/__init__.py app/routes/parse_tasks.py tuke:/opt/bid-copilot/app/routes/
scp app/templates/parse_tasks.html app/templates/parse_task_detail.html app/templates/base.html tuke:/opt/bid-copilot/app/templates/
scp AGENTS.MD API.md DATABASE.md tuke:/opt/bid-copilot/

# 3) Python 依赖
ssh tuke 'cd /opt/bid-copilot && .venv/bin/pip install -r requirements.txt'

# 4) 重启服务
ssh tuke 'cd /opt/bid-copilot && ./run.sh restart app'

# 5) 日志确认
ssh tuke 'tail -50 /opt/bid-copilot/logs/app.log'
```

---

## 16. 进度跟踪

每完成一步，在本文件对应 TODO 行标记 `[x]`，并在本章节简要记录完成情况。

- [ ] 阶段 1：依赖 & 配置
- [ ] 阶段 2：模型层（含 `ParseTask.source_unzip_task_id`）
- [ ] 阶段 3：parser 包（4 文件，新增 `scan_extracted_dir`）
- [ ] 阶段 4：路由层（`parse_tasks.py` 主/次两条触发路径）
- [ ] 阶段 5：分片上传路由
- [ ] 阶段 6：模板（`parse_tasks.html` / `parse_task_detail.html`）
- [ ] 阶段 7：解压明细页「AI 分析」按钮 + `/api/parse/from-unzip/<id>`
- [ ] 阶段 8：样式补充（`.page-title-bar` flex 布局、`.page-title-right` 容器）
- [ ] 阶段 9：本地验证（**重点测主入口：解压 → AI 分析一键贯通**）
- [ ] 阶段 10：文档同步
- [ ] 阶段 11：部署
- [ ] 阶段 12：联调验证

---

*本文件作为 bid-parsing 集成的实施指南和进度跟踪，实施完成后可归档至 `docs/` 或删除。*
