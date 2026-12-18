# LLM 调用链路设计文档

本项目共有两条独立的 LLM 分析链路，**用途不重叠、代码完全解耦**：

| 维度 | 公告分析 | 标书分析（parser） |
|------|---------|---------------------|
| **目的** | 公告扫描 → 提取**分标资质要求**（投标人类别/业绩/许可证/检测/认证…） | 投标前**深度尽调**：基础信息、资格、评分、格式、废标、清单、合同风险 7 维度 |
| **入口** | 自动：调度器 `scheduler.py --analyze`；手动：`POST /api/notices/<id>/analyze` | 从解压任务：`POST /api/parse/from-unzip/<id>`；或直传：`POST /parse/upload` |
| **输入** | 爬虫抓取的公告 ZIP（短文档、多为结构化表格） | 用户上传的完整招标文件（长文档、含合同/评标办法） |
| **产物** | `BidRequirement`（每分标一行资质）+ 回写 `NoticeLot.bidder_type` | `ParseResult`（每维度一行 JSON）→ Word/Excel 报告 |
| **实现** | `app/services/bid_analyzer.py`（OpenAI SDK 直调） | `app/parser/llm_agents.py`（LangChain `ChatOpenAI`） |
| **进度跟踪** | `NoticeAnalyzeTask` | `ParseTask` |

两条链路共用**同一份 LLM 配置** `[llm.<provider>]`（见末尾"共性：配置"），共享全局并发信号量，但**进程内各自独立**（公告链路无全局限流，标书链路通过 `_llm_semaphore` 限流）。

---

## 1. 公告 LLM 分析链路

### 1.1 调用时序

```
┌──────────────────────────────────────────────────────────────────┐
│  scheduler / POST /api/notices/<id>/analyze                      │
│      ↓                                                           │
│  analyze_notice(notice, llm_config, on_progress, pre_text)       │
│      ↓                                                           │
│  [10%] 取文本                                                    │
│      ├─ pre_extracted_text 非空 → 直接用                         │
│      ├─ 否则 _text_from_scan_cache(notice)                       │
│      │     (chapter1_text + appendix_text + attachments)         │
│      └─ 缓存 miss 回退 extract_notice_text() 解 ZIP 重提         │
│                                                                  │
│  [25%] 关键词定位                                                │
│      _extract_relevant_sections(text, context_chars=3000)        │
│      ↓                                                           │
│  [—] 分块                                                        │
│      _split_chunks(filtered, max_chars=30000)                    │
│        ├─ _detect_tabular 判定高重复表格                         │
│        ├─ 普通文本：按 max_chars 字符切 + 换行对齐 + 800 重叠    │
│        └─ 高重复表格：每块 50 行 + 3 行表头前缀                  │
│                                                                  │
│  [40% → 85%] LLM 调用                                            │
│      ├─ 单块：analyze_with_llm() 一次                            │
│      └─ 多块：ThreadPoolExecutor + Semaphore(max_concurrent)     │
│             并发 N 块，每块可 chunk_retry 次重试                 │
│                                                                  │
│  [88%] 合并                                                      │
│      _merge_requirements(all_results)                            │
│        → 按 lot_code 去重，每字段保留最长非空值                  │
│                                                                  │
│  [95%] 完成，返回 (requirements, token_usage)                    │
└──────────────────────────────────────────────────────────────────┘
                           ↓
         analysis.py _save_requirements(notice, requirements)
             ├─ 过滤 _is_empty_requirement（所有关键字段空）
             ├─ INSERT BidRequirement...
             └─ _backfill_lots_from_requirements 回写 NoticeLot
```

### 1.2 核心组件

**上下文来源**（`_text_from_scan_cache`）—— 优先级**NoticeScanCache > ZIP 重提**：

- `chapter1_text`（第 1~3 章原文，MEDIUMTEXT）+ `appendix_text`（docx 附表，MEDIUMTEXT）
- `attachment_xlsx_content`（LONGTEXT，JSON 数组）每项含：
  - `name` / `kind` / `sheets`（xlsx 结构化 sheets→rows）
  - `text`（内嵌 docx/pdf/doc/txt 预算截断后的纯文本，由 `extractor.py` 写入）
- 若 `chapter1_text` 为空（docx 未按"第 X 章"分节），退化用 `appendix_text` 作主文本

**关键词定位**（`_extract_relevant_sections`）：

```python
_KEYWORDS = [
    '通用资格要求', '专用资格要求',        # 章节标题
    '投标人资格', '投标人要求', '投标人类别',  # 招标术语
    '应答人资格', '应答人类别',              # 采购术语
    '分标编号', '分标名称',                  # 表格列头
    '制造商', '代理商', '集货商',            # 投标人类别枚举
    '销售业绩', '业绩要求', '合同业绩',      # 业绩
    '入网许可', '生产许可', '型式试验',      # 许可/认证
    '3C认证', 'CCC认证', '检测报告', '鉴定报告', '授权书',
]
```

- 对每个关键词扫描全文，取**前后 `context_chars=3000` 字符**
- 按起始位置排序 + 合并重叠区间
- 未命中任何关键词 → 使用原文（交给分块阶段截断）

**分块**（`_split_chunks`）：
- `_detect_tabular`：非重叠采样每 30 字符抽一段，若最常见子串 ≥ 10 次 → 判定为"高度同构大表"
- 高重复表格按行切（`_split_chunks_by_rows`）：每块 `max_rows_tabular=50` 行 + 前 3 行表头前缀，避免 lite LLM 在重复 token 序列上推理退化
- 普通文本按字符切：`chunk_size` 默认 30000，重叠 `overlap=800`，在换行处对齐

**LLM 调用**（`analyze_with_llm`）：
- OpenAI SDK 直调，`timeout=180s`，`max_retries=0`（外层自行重试）
- System prompt：见 `bid_analyzer.py:SYSTEM_PROMPT`（要求 JSON 数组输出，11 个字段，单字段 ≤ 300 字）
- 清理：剥 markdown 代码块、剥前置文字、提取首个 `[` 或 `{`
- **JSON 容错**（`_parse_json_robust`）：
  1. **策略 A**：截断到最后一个 `}`，补平 `[`/`]`
  2. **策略 B**：状态机扫描所有顶层对象，丢弃最后一个不完整对象
  3. 兜底：`ValueError`

**并发**：
- 单块 → 直接调 `analyze_with_llm`
- 多块 → `ThreadPoolExecutor(max_workers=max_concurrent)` + `Semaphore(max_concurrent)`
- 每块可重试 `chunk_retry` 次（默认 1），间隔 10s
- 失败块跳过，剩余全部失败则 `raise ValueError('所有分块分析均失败')`

**合并去重**（`_merge_requirements`）：
- key：`lot_code` 为空时退化用 `material_name` → `"未知"`
- 同 key 下各字段保留**最长非空值**（假设更完整）

### 1.3 进度推送

`on_progress(step, pct)` 回调在以下节点触发：

| pct | step |
|-----|------|
| 10 | 提取文档文本 |
| 25 | 定位资质要求段落 |
| 40 | AI 分析中 / AI 分析进度 K/N（按完成块数线性到 85%） |
| 88 | 合并多块结果 |
| 95 | 分析完成 |

调用方（`routes/analysis.py`）把进度写入 `NoticeAnalyzeTask.current_step/progress_pct`，前端 SSE 拉取。

### 1.4 落库与回写

**`_save_requirements(notice, requirements)`**：

1. `DELETE FROM bid_requirement WHERE notice_id=?`（覆盖旧结果）
2. 循环 insert，**`_is_empty_requirement()` 过滤全空记录**（bidder_type + 所有 *_requirement 都空）→ 典型为 LLM 对无法结构化提取的公告兜底输出 `lot_code="通用"` 空行
3. `_backfill_lots_from_requirements`：按 `lot_code` 或 `lot_name` 匹配 `NoticeLot`，合并：
   - `NoticeLot.bidder_type` 取最长
   - `NoticeLot.other_requirements`（JSON）合并 performance/license/test_report/certification/other 字段（空字段才用 LLM 值覆盖）

### 1.5 虚拟 lot（`GET /api/notices/<id>/lot-info`）

扫描器未扫到但 LLM 有 `lot_code` 时，补充一条"虚拟 lot"（`id=null`）。**两层防御**：

1. `_save_requirements` 空记录已不入库（源头过滤）
2. 虚拟 lot 循环内再校验 `bidder_type + requirements` 全空则跳过（兜底）

---

## 2. 标书 LLM 分析链路（parser 深度尽调）

### 2.1 管道时序

```
┌──────────────────────────────────────────────────────────────────┐
│ POST /api/parse/from-unzip/<unzip_task_id>                       │
│   │ 主入口：幂等复用 UnzipTask.extract_folder                    │
│   ↓                                                              │
│ POST /parse/upload                                               │
│   │ 次入口：直传/分片合并后创建 ParseTask                        │
│   ↓                                                              │
│ ParseTask.status = 'extracting' → 解压压缩包 (次入口独有)        │
│                   ↓                                              │
│ ParseTask.status = 'parsing'                                     │
│   │                                                              │
│   ├─ file_scanner 扫出 TaskDocument（pdf/docx/pptx/xlsx/wps/…）  │
│   ├─ doc_parser 解析每个文档 → Markdown 文本                     │
│   │    pdf: PyMuPDF 优先，回退 pdfplumber / Docling              │
│   │    docx: python-docx；pptx: python-pptx；xlsx: openpyxl      │
│   │    wps/et/dps: 同对应 Office 格式解析                        │
│   ├─ chapter_splitter 按标题切章 → DocumentChapter               │
│   │    每章记录 sequence / start_page / end_page / content       │
│   │    content MEDIUMTEXT（最长 16 MB）                          │
│   ↓                                                              │
│ ParseTask.status = 'analyzing'                                   │
│   │                                                              │
│   ├─ [1 次] Navigator Agent                                      │
│   │    navigate_chapters(toc)                                    │
│   │    输入：章节目录（sequence + name + token_count）           │
│   │    输出：{dimension: [chapter_indices]}                      │
│   │                                                              │
│   ├─ [并行 7] Extraction Agents (ThreadPoolExecutor max=7)       │
│   │    extract_dimension(dim, chapter_contents)                  │
│   │      │ Map 阶段                                              │
│   │      ├─ 章节拼接按 MAX_CHUNK_CHARS=30000 切块                │
│   │      ├─ _is_garbled 乱码检测 → 跳过                          │
│   │      ├─ _extract_single_chunk                                │
│   │      │    │ 调 LLM                                           │
│   │      │    │ _is_json_truncated 检测截断                      │
│   │      │    │ 截断则精简 prompt 重试 1 次                      │
│   │      │                                                       │
│   │      │ Reduce 阶段（仅多分块时）                             │
│   │      └─ _merge_results 再调 LLM 合并多块 JSON                │
│   │                                                              │
│   │  条件调度：Navigator 未分配章节的维度 → 不调 LLM，直接返空   │
│   │                                                              │
│   ↓                                                              │
│ [7 × INSERT] ParseResult(dimension, result_json, source_pages,  │
│                           source_doc, prompt_tokens, ...)        │
│   ↓                                                              │
│ ParseTask.status = 'done'，记录 total_prompt_tokens 等           │
│   ↓                                                              │
│ 用户请求 /parse/<id>/export/word | /export/excel                 │
│   └─ 按维度渲染 Word 章节 / Excel 每维度一个 sheet               │
└──────────────────────────────────────────────────────────────────┘
```

### 2.2 Navigator Agent

**职责**：读章节目录，为 7 个维度**分配相关章节索引**（一章可多维度共享；不确定时宁可多分配不要遗漏）。

**输入**：`[{sequence, name, token_count}, ...]`（章节名包含 `[文档文件名]` 前缀，帮助判别"合同条款/评标办法/投标人须知"等主题）

**输出**（JSON）：
```json
{
  "basic_info":    [0, 3],
  "eligibility":   [1, 2],
  "scoring":       [4],
  "bid_format":    [5],
  "invalid_bid":   [2, 5],
  "checklist":     [6],
  "contract_risk": [7, 8, 9]
}
```

**Prompt 关键规则**：
- 含"合同/通用条款/专用条款/合同范本/合同草案"的文档 → **全部章节**分配给 `contract_risk`
- "投标人须知"含违约金/保证金没收/罚款 → 也对应 `contract_risk`
- 商务条款/技术要求中的付款/交付 → 归 `contract_risk`

**异常兜底**：返回格式错误时 **fallback 为全量分配**（所有章节给所有维度，代价是更多 token 但不会漏）。

### 2.3 Extraction Agents（7 个并行）

7 个 prompt 分别在 `EXTRACTION_PROMPTS`，输出严格 JSON 结构（**字段名中文**）：

| 维度 | 关键字段 |
|------|---------|
| `basic_info` | 招标编号、项目名称、招标人、代理机构、投标截止时间、开标时间/地点、投标保证金、联系方式 |
| `eligibility` | 通用/专项资格、注册资本、资质证书、财务状况、业绩、人员、是否允许联合体 |
| `scoring` | 总分、评标办法、价格/技术/商务标细则、拉分关键项、硬门槛项 |
| `bid_format` | 文件组成、盖章签字、装订、份数（正/副本）、电子版、语言、币种、投标有效期、表格模板 |
| `invalid_bid` | 致命废标条款（条款/出处/严重程度）、扣分风险、废标风险总结 |
| `checklist` | 必须提交文件（名称/类型/需盖章/需公证/备注）、可选提交、提交方式/截止 |
| `contract_risk` | 付款条件（方式/进度/质保金/风险）、违约责任、履约要求、不利条款（内容/风险等级/应对建议）、整体风险评估 |

### 2.4 Map-Reduce 与截断处理

**Map（`_extract_single_chunk`）**：
- 每次调 LLM 前对分块做 `_is_garbled` 检测：采样前 2000 字符，非中文/ASCII/CJK/全角比例 > 30% 判定乱码，跳过（防止 PDF 提取的二进制垃圾）
- 调用后 `_is_json_truncated` 统计未闭合的 `{}` / `[]`
- 截断 → 第 1 次重试：在原 prompt 追加 "请精简输出，每个列表最多保留 10 条最重要的内容"
- 仍截断 → 交给 `_clean_json_response` 修复（补闭合括号、丢不完整字符串行）

**Reduce（`_merge_results`）**：
- 多分块才调，单分块直接返回
- 提示 LLM 合并去重，直接返合并后 JSON
- 失败 → 返回第 1 块结果兜底

**条件调度**：Navigator 未分配章节的维度 → 直接返回空 result，**不调 LLM 不计 token**。实测常用公告约 2~3 个维度不触发。

### 2.5 全局并发控制

```python
LLM_MAX_CONCURRENT = int(LLM_CONFIG.get('max_concurrent', 8))
_llm_semaphore = threading.Semaphore(LLM_MAX_CONCURRENT)

def _llm_invoke(llm, messages):
    with _llm_semaphore:
        return llm.invoke(messages)
```

- **所有** LLM 调用必须走 `_llm_invoke`，不得直接调 `llm.invoke()`
- 限制的是**整个 Python 进程**同时在飞的 LLM 请求数，保护 API 不被限流
- 7 个 Agent 并行 × 每 Agent 内部 N 分块 → 理论并发 7·N，但 `max_concurrent=8` 卡住
- gunicorn 多 worker 下**各 worker 独立计数**（信号量是进程内）；如需全局限流请调低 `max_concurrent` × worker 数

### 2.6 Token 统计

每个维度的 `ParseResult` 记录本维度消耗：
- `prompt_tokens` / `completion_tokens` / `llm_calls`

`ParseTask.total_*` = Navigator (1 次) + 7 维度累加。`estimated_cost`（元）由 `[llm].input_price_per_million` / `output_price_per_million` 在 `services` 层计算。

### 2.7 进度推送（SSE）

`GET /parse/<task_id>/stream` 返回 `text/event-stream`。

- 后端**不是**把 SSE 连接直接绑到分析线程，而是**DB 轮询**：分析协程写 `ParseTask.current_step/progress_pct`，SSE 连接每 500ms 读一次变化并推送
- 兼容 gunicorn 多 worker：分析线程可能在 worker A，SSE 连接在 worker B，靠 DB 作为中间总线
- 事件类型：`progress` / `token` / `done` / `error`；客户端收到 `done/error` 应关闭 `EventSource`

### 2.8 单维度重新分析

`POST /parse/<task_id>/reanalyze/<dimension>`：从 `DocumentChapter` 表读取已切好的章节（无需重新上传/解析），只跑 `extract_dimension` 并**只更新该维度的 `ParseResult`**。主要用于：
- prompt 优化后 A/B 对比
- 某维度 LLM 偶发失败重试
- 用户对单维度结果不满意

---

## 3. 共性设计

### 3.1 配置（`config.toml` `[llm.<name>]`）

两条链路**共用同一份配置**，由 `LLM_CONFIG` 字典读取：

```toml
[llm]
default = "qwen"

[llm.qwen]
api_key = "sk-..."
base_url = "https://dashscope.aliyuncs.com/compatible-mode/v1"
model = "qwen-plus"

# OpenAI 通用参数
temperature = 0.1
max_tokens = 16384            # 单次 LLM 输出 token 上限
timeout = 180                 # OpenAI SDK 请求超时（秒）

# 公告分析（bid_analyzer）使用
max_chars = 30000             # 单块文本字符上限
context_chars = 3000          # 关键词前后抽取字符
max_rows_tabular = 50         # 高重复表格每块行数
chunk_retry = 1               # 单块失败重试次数

# 标书分析（parser）使用
max_chunk_chars = 30000       # Extraction Agent 单块字符上限

# 并发
max_concurrent = 8            # Semaphore 并发上限（全局）

# 价格（元/百万 token，用于 estimated_cost 计算）
input_price_per_million = 0.8
output_price_per_million = 2.0
```

**切换 provider**：改 `default`，无需改代码；运行期只 `LLM_CONFIG = LLM_PROVIDERS[default]`，所有消费者统一从 `app.config.LLM_CONFIG` dict 取字段。

### 3.2 错误处理对比

| 错误类型 | 公告链路 | 标书链路 |
|---------|---------|---------|
| LLM 超时/5xx | OpenAI SDK `timeout=180`，外层 `chunk_retry=1` | LangChain 默认重试（关闭外层重试，每块内 1 次截断重试） |
| 空响应 | `raise ValueError('LLM 返回了空内容')` | `_is_json_truncated` 逻辑视为截断处理 |
| JSON 不合法 | `_parse_json_robust`（策略 A + 策略 B） | `_clean_json_response`（补闭合括号 + 丢不完整字符串行） |
| 非 dict 元素 | 过滤 + 日志；全数组失败时 `raise ValueError` | 不校验，由下游 Word/Excel 导出模板容忍 |
| 所有块失败 | `raise ValueError('所有分块分析均失败')` → 任务 status=error | 单维度全失败 → 该维度结果空 JSON，不影响其他维度 |
| 乱码块 | 不检测（公告文本一般来自 docx/xlsx，乱码概率低） | `_is_garbled` 比例阈值 30% 跳过 |

### 3.3 上下文窗口规划

规则：`max_chars` + `max_tokens` 之和 **不得超过模型上下文窗口**。

| 模型 | 上下文 | max_chars | max_tokens | 说明 |
|------|-------|-----------|------------|------|
| qwen-plus 32K | 32K | 18000 | 8192 | 公告分析推荐 |
| qwen-max 32K | 32K | 18000 | 8192 | 质量更好但贵 |
| 128K 长上下文 | 128K | 30000 | 16384 | parser 标书分析默认（章节常超过 20K 字符） |

> **1 中文字 ≈ 2 token**；`max_chars=30000` 字符 ≈ 60K token，留 8K 给 system prompt + 16K 给输出 ≈ 84K，需 128K 以上模型。

### 3.4 调度器批量入口

- **公告**：`scheduler.py --analyze` 扫 `NoticeAnalyzeTask.retry_count < 3` 且未完成的记录串行分析；或 `POST /api/notices/analyze-pending` 异步批量
- **标书**：无调度器批量入口，全部为用户手动触发（每个解压任务页面/直传）

### 3.5 日志约定

两条链路均用 `logger = logging.getLogger(__name__)`：
- INFO：关键节点（开始/完成/分块数/token 用量/合并结果数）
- WARNING：截断修复成功 / JSON 异常容错 / 单块失败可恢复 / 乱码块跳过
- ERROR：所有块失败 / JSON 完全解析失败
- DEBUG：每次 LLM 调用的输入字符数、耗时、prompt/completion token

日志落在 `logs/app.log`（gunicorn worker）和 `logs/scheduler.log`（定时任务）。

---

## 4. 常见问题（FAQ）

**Q1：公告分析返回 `lot_code="通用"` 空记录的正常吗？**
A：LLM 无法从公告提取结构化内容时的**兜底输出**（prompt 第 230 行明确允许）。`_save_requirements` 和虚拟 lot 渲染均会过滤这类空记录，不会落库也不会在前端出现。若确认公告正文应有资质要求但仍兜底为空 → 检查 `NoticeScanCache.chapter1_text` 内容是否为真正公告（`extractor.py` 的 `_docx_priority` 会优先选公告命名的 docx，排除 ECP 操作提示）。

**Q2：标书分析 7 个维度为什么有的没结果？**
A：Navigator Agent 判定该维度"所有章节都不相关" → 条件调度跳过 LLM 调用，`ParseResult.result_json='{}'`。典型场景：公告无合同章节 → `contract_risk` 为空。

**Q3：多块分析顺序是否影响合并结果？**
A：
- **公告链路** `_merge_requirements` 按 lot_code 聚合 + 最长值优先 → 顺序无关
- **标书链路** `_merge_results` 用 LLM 合并 → 顺序理论上影响但经验上差异小；首次尝试失败则退化为第 1 块结果，此时**有顺序依赖**

**Q4：我要换 LLM provider（如从 qwen 换到 openai）？**
A：`config.toml` 添加 `[llm.openai]` 节，改 `[llm] default = "openai"`，重启服务。**不需要改代码**。

**Q5：分析很慢，能加速吗？**
A：
- 公告：加大 `max_concurrent`（注意 API 限流）、换更大上下文模型减少分块、预热 `NoticeScanCache` 避免重复解压 ZIP
- 标书：增大 `max_chunk_chars` 减少分块次数；Navigator + 7 Agent 已全并行，瓶颈在 `max_concurrent` 信号量
- 两条链路都受 LLM API 限流约束，必要时换高配 provider（TPM/RPM 更高）

---

*文档版本：1.0*
*创建日期：2026-04-24*
*覆盖：`app/services/bid_analyzer.py`（公告） + `app/parser/llm_agents.py`（标书 parser）*
