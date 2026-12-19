# 国网投标智能 Copilot 数据库设计文档

## 1. 概述

本系统采用关系型数据库设计，支持 SQLite（默认）和 MySQL。使用 Flask-SQLAlchemy ORM 进行数据访问。

### 1.1 数据库配置

数据库配置通过 `config.toml` 的 `[database]` 节管理：

```toml
[database]
# 方式1：直接指定 URI（推荐）
uri = "sqlite:///app.db"

# 方式2：独立字段配置（MySQL）
# type = "mysql"
# host = "localhost"
# port = 3306
# database = "bidcopilot"
# username = "root"
# password = "password"
# charset = "utf8mb4"
```

### 1.2 命名规范

- **表名**: 使用大驼峰命名法（PascalCase），如 `NoticeLot`
- **字段名**: 使用下划线命名法（snake_case），如 `notice_id`
- **主键**: 统一使用 `id`（Integer，自增）
- **外键**: 格式为 `{表名}_id`，如 `notice_id`
- **时间戳**: 统一使用 `created_at`、`updated_at`（DateTime）
- **布尔值**: 使用 `is_` 前缀（如有）

---

## 2. ER 图

```
┌───────────────────┐
│       Enterprise        │
├───────────────────┤
│ id (PK)                 │
│ credit_code  UNIQUE     │  ← 统一社会信用代码（18 位）
│ name                    │
│ status / contact / ...  │
└──────┬─────┬───────┘
       │ 1   │ 1
       │     │
       ▼ N   ▼ N
┌─────────────┐   ┌─────────────┐       ┌──────────────┐
│    User     │   │   Notice    │       │ NoticeScan   │
├─────────────┤   ├─────────────┤       │    Cache     │
│ id (PK)     │   │ id (PK)     │       ├──────────────┤
│ username    │   │ notice_id   │       │ id (PK)      │
│ name/email  │   │ project_code│       │ notice_id(FK)│
│ password_   │   │ project_name│       │ scan_status  │
│ hash        │◄───│ notice_type │       │ agent_policy │
│ enterprise_ │ 1 │ publish_time│       │ lot_count    │
│ id (FK)     │ N │ file_path   │       └──────────────┘
│ role        │   │ ...         │              │ 1
│ status      │   └──────┬──────┘              │
└─────────────┘          │ 1                   │
                             │                     │
                    ┌────────┬────────┐           │
                    │                 │           │
           ┌────────▼────────┐  ┌────▼─────┐     │
           │   NoticeLot     │  │   Bid    │     │
           ├────────────────┤  │Download  │     │
           │ id (PK)         │  │  Task    │     │
           │ notice_id (FK)  │  ├──────────┤     │
           │ lot_code        │  │ id (PK)  │     │
           │ lot_name        │  │ notice_  │─────┘
           │ package_count   │  │ id (FK)  │
           │ bidder_type     │  │ lot_id   │
           │ other_require-  │  │ enter-   │  ← 企业隔离
           │ ments (JSON)    │  │ prise_id │
           └────────┬────────┘  │ status   │
                    │           │ project_ │
                    │ 1         │ code     │
                    │           │ package_ │
           ┌────────▼────────┐  │ name     │
           │NoticeLotPackage │  └──────────┘
           ├────────────────┤
           │ id (PK)         │
           │ lot_id (FK)     │
           │ package_name    │
           │ delivery_start  │
           │ delivery_end    │
           └────────────────┘

┌───────────────┐     ┌─────────────┐
│   UnzipTask   │     │  Post       │
├───────────────┤     ├─────────────┤
│ id (PK)       │     │ id (PK)     │
│ original_     │     │ title       │
│ filename      │     │ content     │
│ archive_name  │     │ user_id(FK) │
│ status        │     │ created_at  │
│ extract_folder│     └─────────────┘
│ user_id(FK)   │
│ enterprise_id │  ← 企业隔离
└───────────────┘
```

---

## 3. 表结构详细说明

### 3.0 Enterprise（企业表 / 租户）

**表名**: `enterprise`

**描述**: 多租户核心表。`credit_code`（统一社会信用代码，18 位）为业务主键。所有非 super_admin 用户必须归属于某个企业。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 企业ID |
| credit_code | String(18) | UNIQUE, NOT NULL, INDEX | - | **统一社会信用代码**（主业务键） |
| name | String(200) | NOT NULL | - | 企业全称 |
| short_name | String(100) | NULLABLE | NULL | 简称 |
| contact | String(50) | NULLABLE | NULL | 联系人 |
| phone | String(30) | NULLABLE | NULL | 联系电话 |
| email | String(120) | NULLABLE | NULL | 邮箱 |
| address | String(300) | NULLABLE | NULL | 地址 |
| status | String(20) | NOT NULL | 'active' | active / disabled |
| remark | Text | NULLABLE | NULL | 备注 |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |
| updated_at | DateTime | - | datetime.utcnow, ON UPDATE | 更新时间 |

**索引**:
- `credit_code`: UNIQUE INDEX

**关系**:
- 1:N → User (enterprise_id)
- 1:N → UnzipTask (enterprise_id)
- 1:N → BidDownloadTask (enterprise_id)

**占位数据**:
-系统初始化时自动创建 `credit_code='DEFAULT_ENTERPRISE'` 的占位企业，历史用户（除 admin）统一归入。

---

### 3.1 User（用户表）

**表名**: `user`

**描述**: 系统用户信息表，用于用户认证和权限管理。多租户下按 `enterprise_id` + `role` 管理权限。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 用户ID |
| username | String(80) | UNIQUE, NOT NULL | - | 用户名（登录用） |
| name | String(80) | NULLABLE | NULL | 真实姓名 |
| email | String(120) | UNIQUE, NOT NULL | - | 邮箱地址 |
| password_hash | String(256) | NULLABLE | NULL | 密码哈希值（使用 werkzeug.security） |
| enterprise_id | Integer | FOREIGN KEY(enterprise.id), INDEX | NULL | 所属企业（super_admin 为 NULL） |
| role | String(30) | NOT NULL | 'member' | super_admin / enterprise_admin / member |
| status | String(20) | NOT NULL | 'active' | active / disabled |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |

**索引**:
- `username`: UNIQUE INDEX
- `email`: UNIQUE INDEX
- `enterprise_id`: INDEX

**关系**:
- N:1 → Enterprise (enterprise_id)
- 1:N → Post (user_id)
- 1:N → UnzipTask (user_id)
- 1:N → BidDownloadTask (user_id)

**方法**:
- `set_password(password)`: 设置密码哈希
- `check_password(password)`: 验证密码
- `display_name` (property): 返回 name 或 username
- `is_super_admin` (property): 是否系统管理员
- `is_enterprise_admin` (property): 是否企业管理员
- `is_admin` (property): 是否系统或企业管理员
- `is_active` (property): 是否可登录（status=active）

**角色说明**:
- `super_admin` — 系统管理员，不归属任何企业，管理所有企业和用户
- `enterprise_admin` — 企业管理员，仅可管理本企业下的 member
- `member` — 普通用户，仅使用业务功能

---

### 3.2 Post（文章表）

**表名**: `post`

**描述**: 示例文章表（可移除或用于公告发布功能）。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 文章ID |
| title | String(200) | NOT NULL | - | 标题 |
| content | Text | NOT NULL | - | 内容 |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |
| user_id | Integer | FOREIGN KEY(user.id), NOT NULL | - | 作者ID |

**索引**:
- `user_id`: INDEX

**关系**:
- N:1 → User (user_id)

---

### 3.3 UnzipTask（解压任务表）

**表名**: `unzip_task`

**描述**: 解压助手任务记录，管理压缩包上传、解压、文件提取流程。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 任务ID |
| original_filename | String(500) | NOT NULL | - | 原始文件名 |
| archive_name | String(500) | NULLABLE | NULL | 存储文件名（带时间戳） |
| archive_size | BigInteger | NULLABLE | NULL | 压缩包大小（字节） |
| file_count | Integer | - | 0 | 解压后文件数量 |
| status | String(20) | - | 'processing' | 任务状态：processing/completed/failed |
| extract_folder | String(500) | NULLABLE | NULL | 解压输出目录路径 |
| upload_time | DateTime | - | datetime.utcnow | 上传时间 |
| complete_time | DateTime | NULLABLE | NULL | 完成时间 |
| error_msg | Text | NULLABLE | NULL | 错误信息（失败时） |
| user_id | Integer | FOREIGN KEY(user.id) | NULL | 操作用户ID |
| enterprise_id | Integer | FOREIGN KEY(enterprise.id), INDEX | NULL | 所属企业ID（多租户隔离） |

**索引**:
- `user_id`: INDEX
- `enterprise_id`: INDEX

**关系**:
- N:1 → User (user_id)
- N:1 → Enterprise (enterprise_id)

**状态值**:
- `processing`: 解压中
- `completed`: 已完成
- `failed`: 失败

---

### 3.4 BidDownloadTask（标书下载任务表）

**表名**: `bid_download_task`

**描述**: 标书下载任务管理，支持异步下载和回调上传 ZIP 文件。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 任务ID |
| notice_id | Integer | FOREIGN KEY(notice.id), NOT NULL, INDEX | - | 公告ID |
| lot_id | Integer | FOREIGN KEY(notice_lot.id), INDEX | NULL | 分标ID |
| project_code | String(100) | NOT NULL, INDEX | - | 项目编号（关键字段） |
| project_name | String(500) | NULLABLE | NULL | 项目名称 |
| lot_code | String(100) | NULLABLE | NULL | 分标编号 |
| lot_name | String(300) | NULLABLE | NULL | 分标名称 |
| package_name | String(500) | NOT NULL | - | 分包名称（关键字段） |
| notice_type_name | String(50) | NULLABLE | NULL | 公告类型名称 |
| status | String(20) | - | 'pending', INDEX | 任务状态：pending/processing/completed/failed |
| request_time | DateTime | - | datetime.utcnow, INDEX | 请求时间 |
| callback_time | DateTime | NULLABLE | NULL | 回调时间 |
| complete_time | DateTime | NULLABLE | NULL | 完成时间 |
| zip_filename | String(500) | NULLABLE | NULL | ZIP 文件原始名称 |
| zip_path | String(500) | NULLABLE | NULL | ZIP 文件存储路径 |
| zip_size | BigInteger | NULLABLE | NULL | ZIP 文件大小（字节） |
| error_msg | Text | NULLABLE | NULL | 错误信息 |
| user_id | Integer | FOREIGN KEY(user.id) | NULL | 操作用户ID |
| enterprise_id | Integer | FOREIGN KEY(enterprise.id), INDEX | NULL | 所属企业ID（多租户隔离） |
| unzip_task_id | Integer | FOREIGN KEY(unzip_task.id), INDEX | NULL | 下载完成后自动创建的解压任务ID（便于跳转解压详情） |

**索引**:
- `notice_id`: INDEX
- `lot_id`: INDEX
- `project_code`: INDEX
- `status`: INDEX
- `request_time`: INDEX
- `enterprise_id`: INDEX

**关系**:
- N:1 → Notice (notice_id)
- N:1 → NoticeLot (lot_id)
- N:1 → User (user_id)
- N:1 → Enterprise (enterprise_id)

**状态值**（DB 只存前 4 个，后 3 个是 `to_dict()` 派生状态）:
- `pending`: 待下载
- `processing`: 下载中
- `completed`: 已完成
- `failed`: 失败（客户端可带 zip 上报部分成功，仍允许下载）
- `completed_no_unzip`（派生）: completed 但无关联 UnzipTask
- `partial_success`（派生）: 部分成功
- `not_downloadable`（派生）: 不可下载

**方法**:
- `to_dict()`: 返回字典格式数据（含状态文本映射，动态附加 `package_count`）

---

### 3.5 Notice（公告表）

**表名**: `notice`

**描述**: 采购/招标公告主表，存储公告基本信息。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 内部ID |
| notice_id | BigInteger | UNIQUE, NOT NULL, INDEX | - | 公告ID（ECP平台原始ID） |
| project_code | String(100) | NULLABLE | NULL | 项目编号 |
| project_name | String(500) | NULLABLE | NULL | 项目名称 |
| notice_type | Integer | NULLABLE | NULL | 公告类型（代码） |
| notice_type_name | String(50) | NULLABLE | NULL | 公告类型名称 |
| doc_type | String(30) | NULLABLE | NULL | 文档类型 |
| project_status | Integer | NULLABLE | NULL | 项目状态 |
| purchase_type | String(50) | NULLABLE | NULL | 采购类型（物资/服务/工程） |
| project_intro | Text | NULLABLE | NULL | 项目简介 |
| bid_org | String(200) | NULLABLE | NULL | 招标机构 |
| bid_agent | String(200) | NULLABLE | NULL | 招标代理 |
| bid_agent_addr | String(300) | NULLABLE | NULL | 招标代理地址 |
| publish_org_name | String(200) | NULLABLE | NULL | 发布机构名称 |
| publish_time | DateTime | NULLABLE, INDEX | NULL | 发布时间 |
| bid_doc_sell_start | DateTime | NULLABLE | NULL | 招标文件售卖开始时间 |
| bid_doc_sell_end | DateTime | NULLABLE | NULL | 招标文件售卖结束时间 |
| open_bid_time | DateTime | NULLABLE | NULL | 开标时间 |
| open_bid_addr | String(300) | NULLABLE | NULL | 开标地址 |
| change_content | Text | NULLABLE | NULL | 变更内容 |
| win_content | Text | NULLABLE | NULL | 中标内容 |
| contact | String(100) | NULLABLE | NULL | 联系人 |
| tel | String(50) | NULLABLE | NULL | 联系电话 |
| email | String(120) | NULLABLE | NULL | 联系邮箱 |
| file_path | String(500) | NULLABLE | NULL | 文件存储路径 |
| impl_mode | Integer | NULLABLE | NULL | 实施模式 |
| pay_mode_name | String(50) | NULLABLE | NULL | 支付方式名称 |
| org_id | BigInteger | NULLABLE | NULL | 机构ID |
| first_page_doc_id | BigInteger | NULLABLE | NULL | 首页文档ID |
| first_page_menu_id | BigInteger | NULLABLE | NULL | 首页菜单ID |
| online_bid_notice_id | BigInteger | NULLABLE | NULL | 在线投标公告ID（downLoadBid 参数） |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |
| updated_at | DateTime | - | datetime.utcnow, ON UPDATE | 更新时间 |

**索引**:
- `notice_id`: UNIQUE INDEX
- `publish_time`: INDEX

**关系**:
- 1:N → NoticeLot (notice_id)
- 1:1 → NoticeScanCache (notice_id)
- 1:N → BidRequirement (notice_id)
- 1:N → BidDownloadTask (notice_id)

---

### 3.6 NoticeLot（分标信息表）

**表名**: `notice_lot`

**描述**: 分标信息，从 xlsx 货物清单程序化提取。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 分标ID |
| notice_id | Integer | FOREIGN KEY(notice.id), NOT NULL, INDEX | - | 公告ID |
| lot_code | String(100) | NULLABLE | NULL | 分标编号（如 0526AA-1407000-9999） |
| lot_name | String(300) | NULLABLE | NULL | 分标名称（Sheet名，如"金具"） |
| package_count | Integer | NULLABLE | NULL | 包数量 |
| item_count | Integer | NULLABLE | NULL | 物资行数 |
| material_categories | Text | NULLABLE | NULL | 物资类别汇总（JSON 数组） |
| voltage_levels | String(300) | NULLABLE | NULL | 涉及电压等级 |
| bidder_type | Text | NULLABLE | NULL | 投标人类型（如"A仅接受制造商"）。可能含长文本故用 Text |
| other_requirements | Text | NULLABLE | NULL | 其它资质要求（JSON） |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |

**索引**:
- `notice_id`: INDEX

**关系**:
- N:1 → Notice (notice_id)
- 1:N → NoticeLotPackage (lot_id)
- 1:N → BidDownloadTask (lot_id)

**方法**:
- `to_dict()`: 返回字典格式数据（material_categories 和 other_requirements 自动解析 JSON）

**JSON 字段说明**:
- `material_categories`: `["变压器", "开关", "金具"]`
- `other_requirements`: `{"performance": "业绩要求", "license": "许可证要求", ...}`

---

### 3.7 NoticeLotPackage（包信息表）

**表名**: `notice_lot_package`

**描述**: 包信息，从 xlsx 按包名称聚合提取。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 包ID |
| lot_id | Integer | FOREIGN KEY(notice_lot.id), NOT NULL, INDEX | - | 分标ID |
| package_name | String(200) | NULLABLE | NULL | 包名称（如"包1"、"包2"） |
| sub_package_code | String(100) | NULLABLE | NULL | 分包编号（如 SX100） |
| item_count | Integer | NULLABLE | NULL | 物资行数 |
| project_units | Text | NULLABLE | NULL | 项目/需求单位（JSON 数组） |
| delivery_start | String(20) | NULLABLE | NULL | 最早交货日期 |
| delivery_end | String(20) | NULLABLE | NULL | 最晚交货日期 |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |

**索引**:
- `lot_id`: INDEX

**关系**:
- N:1 → NoticeLot (lot_id)

**方法**:
- `to_dict()`: 返回字典格式数据（project_units 自动解析 JSON）

**JSON 字段说明**:
- `project_units`: `["国网江苏省电力公司", "国网浙江省电力公司"]`

---

### 3.8 NoticeScanCache（公告扫描缓存表）

**表名**: `notice_scan_cache`

**描述**: 公告扫描缓存，避免重复解析 ZIP/docx 文件。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 缓存ID |
| notice_id | Integer | FOREIGN KEY(notice.id), NOT NULL, UNIQUE, INDEX | - | 公告ID |
| announcement_type | String(10) | NULLABLE | NULL | 公告类型："招标" / "采购" |
| bid_deadline | String(50) | NULLABLE | NULL | 投标/应答截止时间 |
| general_qual_type | String(20) | NULLABLE | NULL | 通用资格类型："通用N条" |
| general_qual_diff | Text | NULLABLE | NULL | 与模板的差异（JSON），null=无差异 |
| agent_policy | String(100) | NULLABLE | NULL | 代理商政策："不接受"/"接受"/"见专用资格" |
| has_attachment_xlsx | Boolean | - | FALSE | 是否有附件 xlsx |
| attachment_xlsx_content | Text(LONGTEXT) | NULLABLE | NULL | 附件 xlsx 内容（JSON），最大 4GB |
| chapter1_text | Text(MEDIUMTEXT) | NULLABLE | NULL | 第1~3章原文，最大 16MB |
| appendix_text | Text(MEDIUMTEXT) | NULLABLE | NULL | docx 附表文本，最大 16MB |
| general_qual_text | Text | NULLABLE | NULL | 通用资格要求完整段落（用于与模板对比） |
| agent_policy_text | Text | NULLABLE | NULL | 代理商政策原文段落 |
| files_json | Text(LONGTEXT) | NULLABLE | NULL | 公告文件清单缓存（list_zip_entries 展开结果 JSON，最大 4GB） |
| files_sig | String(64) | NULLABLE | NULL | `file_path` 下顶层文件 `name:size:mtime` 的 md5，与当前目录不一致时重算 files_json |
| scan_time | DateTime | NULLABLE | NULL | 扫描时间 |
| scan_status | String(20) | - | 'pending' | 扫描状态：pending/done/error |
| error_msg | Text | NULLABLE | NULL | 错误信息（失败时） |
| lot_count | Integer | NULLABLE | NULL | 扫描到的分标数 |

**索引**:
- `notice_id`: UNIQUE INDEX

**关系**:
- N:1 → Notice (notice_id)

**状态值**:
- `pending`: 待扫描
- `done`: 已完成
- `error`: 扫描失败

**方法**:
- `to_dict()`: 返回字典格式数据

**字段类型说明**（MySQL）:
- `Text(LONGTEXT)`: 最大 4GB
- `Text(MEDIUMTEXT)`: 最大 16MB

---

**文件清单缓存说明**:
- `files_json` + `files_sig` 为 `GET /api/notices/<id>/files` 的零 IO 缓存：签名一致直接返缓存，不一致（新增/替换文件）时重扫并回写。
- 缓存 miss / corrupt 时调用 `update_files_cache(notice)` 重算。

---

### 3.9 BidRequirement（分标资质要求表）

**表名**: `bid_requirement`

**描述**: 分标资质要求，存储 LLM 分析结果。空记录（所有关键字段都为空）在 `_save_requirements()` 中被过滤不入库，避免 LLM 对无法结构化提取的公告兜底输出的 `lot_code="通用"` 空条目污染。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 资质要求ID |
| notice_id | Integer | FOREIGN KEY(notice.id), NOT NULL, INDEX | - | 公告ID |
| lot_code | String(100) | NULLABLE | NULL | 分标编号 |
| material_name | String(500) | NULLABLE | NULL | 物资名称 |
| contract_package | String(100) | NULLABLE | NULL | 合同包/分包名称 |
| bidder_type | String(100) | NULLABLE | NULL | 允许投标人类别：制造商/代理商/集货商 |
| bidder_requirement | Text | NULLABLE | NULL | 投标人要求 |
| performance_requirement | Text | NULLABLE | NULL | 销售业绩/合同业绩 |
| license_requirement | Text | NULLABLE | NULL | 生产许可证/入网许可证 |
| equipment_requirement | Text | NULLABLE | NULL | 设备要求（已废弃，保留向后兼容） |
| test_report_requirement | Text | NULLABLE | NULL | 型式试验报告/检测报告 |
| qualification_requirement | Text | NULLABLE | NULL | 3C认证、ISO等资质 |
| other_requirement | Text | NULLABLE | NULL | 其他要求 |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |

**索引**:
- `notice_id`: INDEX

**关系**:
- N:1 → Notice (notice_id)

**方法**:
- `to_dict()`: 返回字典格式数据

---

### 3.10 NoticeAnalyzeTask（LLM 分析任务表）

**表名**: `notice_analyze_task`

**描述**: 公告 LLM 分析异步进度跟踪，每个公告至多一条（`notice_id` UNIQUE）。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 任务ID |
| notice_id | Integer | FOREIGN KEY(notice.id), NOT NULL, UNIQUE, INDEX | - | 公告ID |
| status | String(20) | INDEX | 'processing' | processing / done / error |
| current_step | String(200) | - | '' | 当前阶段描述（供前端显示） |
| progress_pct | Integer | - | 0 | 0–100 |
| saved | Boolean | - | FALSE | 是否已自动保存到 BidRequirement（首次分析） |
| result_json | Text(MEDIUMTEXT) | NULLABLE | NULL | 分析结果 JSON；`saved=False` 时缓存供前端对比 |
| error_msg | Text | NULLABLE | NULL | 失败信息 |
| retry_count | Integer | - | 0 | 连续失败重试次数，`>=3` 时调度器跳过自动分析 |
| total_prompt_tokens | Integer | - | 0 | 累计 prompt token |
| total_completion_tokens | Integer | - | 0 | 累计 completion token |
| total_llm_calls | Integer | - | 0 | LLM 调用次数 |
| estimated_cost | Float | - | 0.0 | 预估费用（元） |
| started_at | DateTime | - | datetime.utcnow | 开始时间 |
| finished_at | DateTime | NULLABLE | NULL | 完成时间 |
| user_id | Integer | FOREIGN KEY(user.id) | NULL | 发起人 |

**索引**:
- `notice_id`: UNIQUE INDEX
- `status`: INDEX

**关系**:
- 1:1 ← Notice（`Notice.analyze_task`, `uselist=False`）

**状态值**:
- `processing`: 分析进行中
- `done`: 已完成
- `error`: 失败

---

### 3.11 ClientVersion（客户端版本管理）

**表名**: `client_version`

**描述**: 桌面客户端版本发布表，`bid-copilot` 管理端统一发布，`bidbot` 客户端拉取升级。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 版本ID |
| version | String(20) | UNIQUE, NOT NULL | - | 版本号（如 `1.0.3`） |
| file_path | String(500) | NULLABLE | NULL | 服务器内存储路径 |
| file_size | BigInteger | - | 0 | 安装包字节数 |
| file_hash | String(64) | NULLABLE | NULL | SHA-256 哈希 |
| release_notes | Text | NULLABLE | NULL | 发布说明 |
| is_mandatory | Boolean | - | FALSE | 是否强制更新 |
| is_published | Boolean | - | FALSE | 是否已发布（未发布版本客户端看不到） |
| created_at | DateTime | - | datetime.utcnow | 上传时间 |
| published_at | DateTime | NULLABLE | NULL | 发布时间 |

**说明**:
- 全局发布（无 `enterprise_id` 字段，所有用户软件更新一致）
- `app/services/update_cache.py` 提供进程内缓存，gunicorn 多 worker 下缓存按 worker 独立
- 客户端通过 `/api/client/check-update` 查询最新已发布版本

---

### 3.12 ScrapeState（公告抓取检查点表）

**表名**: `scrape_state`

**描述**: 保存公告抓取任务最近一次成功完成时间。调度器重启后从该检查点继续抓取；没有检查点时默认回溯 30 天。

| 字段名 | 类型 | 约束 | 默认值 | 说明 |
|--------|------|------|--------|------|
| id | Integer | PRIMARY KEY, AUTO_INCREMENT | - | 检查点ID |
| job_name | String(50) | UNIQUE, NOT NULL, INDEX | - | 任务名称 |
| last_completed_at | DateTime | NOT NULL | - | 最近成功完成时间（UTC） |
| created_at | DateTime | - | datetime.utcnow | 创建时间 |
| updated_at | DateTime | - | datetime.utcnow, ON UPDATE | 更新时间 |

---

## 4. 关系说明

### 4.1 一对多关系

| 父表 | 子表 | 外键字段 | 级联行为 |
|------|------|----------|----------|
| Enterprise | User | enterprise_id | - |
| Enterprise | UnzipTask | enterprise_id | - |
| Enterprise | BidDownloadTask | enterprise_id | - |
| Enterprise | ParseTask | enterprise_id | - |
| User | Post | user_id | - |
| User | UnzipTask | user_id | - |
| User | BidDownloadTask | user_id | - |
| User | NoticeAnalyzeTask | user_id | - |
| User | ParseTask | user_id | - |
| Notice | NoticeLot | notice_id | - |
| Notice | BidDownloadTask | notice_id | - |
| Notice | BidRequirement | notice_id | - |
| NoticeLot | NoticeLotPackage | lot_id | - |
| NoticeLot | BidDownloadTask | lot_id | - |
| UnzipTask | BidDownloadTask | unzip_task_id | uselist=False（回例 1:1） |

### 4.2 一对一关系

| 表A | 表B | 外键字段 | 级联行为 |
|-----|-----|----------|----------|
| Notice | NoticeScanCache | notice_id | UNIQUE |
| Notice | NoticeAnalyzeTask | notice_id | UNIQUE |
| UnzipTask | BidDownloadTask | unzip_task_id | uselist=False |

---

## 5. 索引策略

### 5.1 主键索引

所有表均使用 `id` 字段作为自增主键，自动创建聚簇索引。

### 5.2 唯一索引

| 表名 | 字段名 | 说明 |
|------|--------|------|
| enterprise | credit_code | 统一社会信用代码唯一 |
| user | username | 用户名唯一 |
| user | email | 邮箱唯一 |
| notice | notice_id | 公告 ID 唯一 |
| notice_scan_cache | notice_id | 每个公告仅一条扫描缓存 |

### 5.3 普通索引

| 表名 | 字段名 | 用途 |
|------|--------|------|
| user | enterprise_id | 按企业查询用户 |
| unzip_task | enterprise_id | 按企业过滤解压任务（租户隔离） |
| bid_download_task | enterprise_id | 按企业过滤标书任务（租户隔离） |
| notice_scan_cache | notice_id | 快速查找公告扫描缓存 |
| notice_lot | notice_id | 查询公告的分标列表 |
| notice_lot_package | lot_id | 查询分标的包列表 |
| bid_requirement | notice_id | 查询公告的资质要求 |
| bid_download_task | notice_id | 查询公告的下载任务 |
| bid_download_task | lot_id | 查询分标的下载任务 |
| bid_download_task | project_code | 按项目编号查询 |
| bid_download_task | status | 按状态查询任务 |
| bid_download_task | request_time | 按时间排序查询 |
| notice | publish_time | 按发布时间排序查询 |

---

## 6. 数据完整性约束

### 6.1 非空约束

关键字段设置 NOT NULL 约束：
- Enterprise: credit_code, name, status
- User: username, email, role, status（enterprise_id 仅 super_admin 可为 NULL）
- Notice: notice_id
- NoticeLot: notice_id
- NoticeLotPackage: lot_id
- NoticeScanCache: notice_id
- BidRequirement: notice_id
- BidDownloadTask: notice_id, project_code, package_name

### 6.2 外键约束

所有外键字段均设置 FOREIGN KEY 约束，确保引用完整性。

### 6.3 唯一性约束

- Enterprise.credit_code: 唯一（统一社会信用代码）
- User.username: 唯一
- User.email: 唯一
- Notice.notice_id: 唯一
- NoticeScanCache.notice_id: 唯一

### 6.4 默认值约束

- 时间字段默认使用 `datetime.utcnow`
- 状态字段设置默认值（如 `status='pending'`）
- 布尔字段设置默认值（如 `has_attachment_xlsx=False`）

---

## 7. 数据类型说明

### 7.1 SQLite 类型映射

| SQLAlchemy 类型 | SQLite 类型 | 说明 |
|-----------------|-------------|------|
| Integer | INTEGER | 整数 |
| String(n) | VARCHAR(n) | 可变长度字符串 |
| Text | TEXT | 长文本 |
| Boolean | BOOLEAN | 布尔值（SQLite 用 0/1） |
| DateTime | DATETIME | 日期时间 |
| BigInteger | BIGINT | 大整数 |

### 7.2 MySQL 类型映射

| SQLAlchemy 类型 | MySQL 类型 | 说明 |
|-----------------|------------|------|
| Integer | INT | 整数 |
| String(n) | VARCHAR(n) | 可变长度字符串 |
| Text | TEXT | 长文本（最大 64KB） |
| Text(MEDIUMTEXT) | MEDIUMTEXT | 中等文本（最大 16MB） |
| Text(LONGTEXT) | LONGTEXT | 长文本（最大 4GB） |
| Boolean | TINYINT(1) | 布尔值 |
| DateTime | DATETIME | 日期时间 |
| BigInteger | BIGINT | 大整数 |

---

## 8. JSON 字段说明

### 8.1 material_categories (NoticeLot)

**格式**: JSON 数组

**示例**:
```json
["变压器", "开关", "金具", "电缆", "绝缘子"]
```

**用途**: 存储分标涉及的物资类别列表

### 8.2 other_requirements (NoticeLot)

**格式**: JSON 对象

**示例**:
```json
{
  "performance": "近三年同类产品销售业绩不少于1000万元",
  "license": "具备有效的生产许可证",
  "test_report": "提供国家认可的检测报告",
  "certification": "ISO9001质量体系认证",
  "procurement": "采购内容摘要"
}
```

**用途**: 存储分标的其他资质要求（结构化）

### 8.3 project_units (NoticeLotPackage)

**格式**: JSON 数组

**示例**:
```json
["国网江苏省电力公司", "国网浙江省电力公司", "国网安徽省电力公司"]
```

**用途**: 存储包对应的需求单位列表

### 8.4 general_qual_diff (NoticeScanCache)

**格式**: JSON 对象或 null

**示例**:
```json
{
  "field1": "差异说明",
  "field2": "差异说明"
}
```

**用途**: 存储通用资格与模板的差异，null 表示无差异

### 8.5 attachment_xlsx_content (NoticeScanCache)

**格式**: JSON 对象

**示例**:
```json
{
  "sheets": [
    {
      "name": "Sheet1",
      "data": [...]
    }
  ]
}
```

**用途**: 存储附件 xlsx 的结构化内容

---

## 9. 状态枚举值

### 9.1 UnzipTask.status

| 值 | 说明 |
|----|------|
| processing | 解压中 |
| completed | 已完成 |
| failed | 失败 |

### 9.2 BidDownloadTask.status

**DB 实存值**:

| 值 | 说明 |
|----|------|
| pending | 待下载 |
| processing | 下载中 |
| completed | 已完成 |
| failed | 失败（客户端可带 zip 上报部分成功） |

**`to_dict()` 派生状态（前端只读）**:

| 值 | 触发条件 | 说明 |
|----|---------|------|
| completed_no_unzip | `status=completed` 但 `unzip_task_id=NULL` 或解压行已删 | 未解压 |
| partial_success | 只在前端通过 `status=failed + zip已上传` 判定 | 部分成功 |
| not_downloadable | 客户端上报 | 不可下载 |

### 9.3 NoticeScanCache.scan_status

| 值 | 说明 |
|----|------|
| pending | 待扫描 |
| done | 已完成 |
| error | 扫描失败 |

### 9.3.1 NoticeAnalyzeTask.status

| 值 | 说明 |
|----|------|
| processing | 分析中 |
| done | 分析完成 |
| error | 失败（`retry_count >= 3` 时调度器跳过自动重试） |

### 9.4 NoticeScanCache.agent_policy

| 值 | 说明 |
|----|------|
| 不接受 | 不接受代理商 |
| 接受 | 接受代理商 |
| 见专用资格要求 | 见专用资格要求 |

### 9.5 User.role

| 值 | 说明 |
|----|------|
| super_admin | 系统管理员（不归属任何企业，管理全部企业和用户） |
| enterprise_admin | 企业管理员（仅管理本企业下的 member） |
| member | 普通用户（仅使用业务功能） |

### 9.6 User.status / Enterprise.status

| 值 | 说明 |
|----|------|
| active | 正常（用户可登录 / 企业启用） |
| disabled | 已禁用（用户无法登录 / 企业停用） |

---

## 10. 数据流转说明

### 10.1 公告抓取流程

```
爬虫抓取 → Notice 表 → 下载文件到 downloads/
```

### 10.2 程序化扫描流程

```
Notice → 解析 ZIP/docx → NoticeScanCache + NoticeLot + NoticeLotPackage
```

### 10.3 LLM 分析流程

```
Notice + 扫描结果 → LLM 分析 → BidRequirement
```

### 10.4 数据回写流程

```
BidRequirement → 回写 NoticeLot.bidder_type 和 NoticeLot.other_requirements
```

### 10.5 标书下载流程

```
NoticeLot → 创建 BidDownloadTask → 外部下载服务 → 回调上传 ZIP → 更新任务状态
```

### 10.6 解压助手流程

```
上传压缩包 → UnzipTask（含 enterprise_id）→ 后台解压 → 扁平化输出 → 生成文件清单
```

### 10.7 多租户初始化与自动迁移（`_init_db()`）

```
启动应用 → db.create_all()（新增 Enterprise 表）
      → ALTER TABLE `user` ADD COLUMN enterprise_id / role / status（幂等）
      → ALTER TABLE unzip_task / bid_download_task ADD COLUMN enterprise_id（幂等）
      → 创建占位企业 DEFAULT_ENTERPRISE（若不存在）
      → 升级 admin 账号为 super_admin（enterprise_id=NULL）
      → 历史非 admin 用户 → 归入 DEFAULT_ENTERPRISE、role=member
      → UPDATE unzip_task/bid_download_task SET enterprise_id = user.enterprise_id（回填）
```

### 10.8 权限与租户过滤

```
请求 → @login_required → @super_admin_required / @enterprise_admin_required
     → scope_query(query, Model.enterprise_id)
         - super_admin      ⇒ 不过滤（查看全部）
         - enterprise_admin ⇒ filter(enterprise_id=current_user.enterprise_id)
         - member           ⇒ filter(enterprise_id=current_user.enterprise_id)
```

---

## 11. 性能优化建议

### 11.1 索引优化

- 对高频查询字段添加索引（如 notice_id, status, request_time）
- 复合索引考虑：`(notice_id, status)`, `(status, request_time)`

### 11.2 查询优化

- 使用 `joinedload` 预加载关联数据（避免 N+1 查询）
- 分页查询使用 `paginate()` 方法
- 大文本字段（如 chapter1_text）避免在列表查询中加载

### 11.3 存储优化

- 长文本字段使用 MEDIUMTEXT/LONGTEXT（MySQL）
- JSON 字段考虑使用 MySQL 的 JSON 类型（如需要查询支持）
- 文件路径存储相对路径，减少存储空间

### 11.4 缓存策略

- NoticeScanCache 避免重复解析文件
- 静态数据（如用户信息）可考虑应用层缓存

---

## 12. 数据迁移

### 12.1 初始化数据库

```bash
# 使用 Flask shell
flask shell
>>> from app import db, create_app
>>> app = create_app()
>>> with app.app_context():
...     db.create_all()
```

### 12.2 数据备份

```bash
# SQLite
cp app.db app.db.backup

# MySQL
mysqldump -u root -p bidcopilot > backup.sql
```

### 12.3 数据恢复

```bash
# SQLite
cp app.db.backup app.db

# MySQL
mysql -u root -p bidcopilot < backup.sql
```

### 12.4 多租户升级自动迁移

启动应用时，`_init_db()` 会幂等地执行以下操作，**不需要手动跑脚本**：

1. `db.create_all()` 创建新表 `enterprise`
2. 为 `user` 表补齐 `enterprise_id` / `role` / `status`
3. 为 `unzip_task` / `bid_download_task` 补齐 `enterprise_id`
4. 创建占位企业 `DEFAULT_ENTERPRISE`（`credit_code='DEFAULT_ENTERPRISE'`）
5. `admin` 账号升级为 `super_admin`，`enterprise_id` 置空
6. 其他历史用户归入 `DEFAULT_ENTERPRISE`，`role='member'`
7. 通过 `UPDATE ... SET enterprise_id = (SELECT enterprise_id FROM user WHERE ...)` 回填业务表的 `enterprise_id`

**注意**：MySQL 中 `user` 是保留字，迁移 SQL 使用反引号 `` `user` `` 包裹。

### 12.5 升级后的人工操作

1. 系统管理员登录 `/enterprises`，创建真实企业（填写真实的 18 位统一社会信用代码）
2. 将原本归入 `DEFAULT_ENTERPRISE` 的用户重新分配到真实企业，或转移为对应企业的 `enterprise_admin`
3. （可选）确认无用户挂在 `DEFAULT_ENTERPRISE` 后，即可删除占位企业（当前实现禁止删除占位企业；如需删除请先清空其用户，再修改约束）

---

## 13. 安全考虑

### 13.1 密码安全

- 使用 `werkzeug.security` 生成密码哈希
- 不存储明文密码
- 建议使用强密码策略

### 13.2 SQL 注入防护

- 使用 SQLAlchemy ORM 参数化查询
- 避免直接拼接 SQL 语句

### 13.3 数据访问控制

- 通过 Flask-Login 实现用户认证
- 敏感操作需要登录验证
- API 接口按需设置权限

### 13.4 多租户隔离

- 角色模型：`super_admin` / `enterprise_admin` / `member`
- 装饰器：`@super_admin_required`、`@enterprise_admin_required`（定义于 `app/utils/permissions.py`）
- 租户数据过滤：所有查询业务表列表的接口统一调用 `scope_query(query, Model.enterprise_id)`
- 单条访问校验：`_get_owned_task(task_id)` 内部对比 `task.enterprise_id == current_user.enterprise_id`，`super_admin` 绕过
- 关键业务数据（UnzipTask、BidDownloadTask）按企业隔离；公告、扫描缓存、LLM 分析结果全局共享
- 用户管理：企业管理员仅可管理本企业下的 `member`；自降权与自删均被禁止

---

## 14. 附录

### 14.1 数据库版本

- SQLite: 3.x
- MySQL: 5.7+ 或 8.0+

### 14.2 字符集

- 默认字符集: UTF-8
- MySQL 排序规则: utf8mb4_unicode_ci

### 14.3 时区

- 所有时间字段存储 UTC 时间
- 前端展示时转换为本地时区

### 14.4 备份策略

- 建议每日自动备份数据库
- 保留最近 7 天的备份
- 重要操作前手动备份

---

## 15. 招标文件深度解析（parser）新增表

集成自 `bid-parsing` 项目，由 `app/routes/parse_tasks.py` + `app/parser/*` 使用。4 张表均按企业隔离（`enterprise_id`），`ParseTask` 弱关联 `UnzipTask`（`source_unzip_task_id`，删除解压任务不级联删除解析结果）。

### 15.1 ParseTask（解析任务）

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| `id` | Integer | PK AUTO_INCREMENT | - |
| `filename` | String(500) | NOT NULL | 存储文件名（UUID 或沿用 UnzipTask.archive_name） |
| `original_name` | String(500) | NOT NULL | 原始文件名 |
| `file_size` | BigInteger | default=0 | 字节数 |
| `file_type` | String(10) | default='pdf' | pdf/docx/zip/rar/7z/... |
| `status` | String(20) | default='pending' | pending / extracting / parsing / analyzing / done / error |
| `total_pages` | Integer | default=0 | 总页数 |
| `current_step` | String(200) | default='' | 当前阶段描述（供前端显示） |
| `progress_pct` | Integer | default=0 | 0–100 |
| `error_msg` | Text | NULLABLE | 失败信息 |
| `total_prompt_tokens` | Integer | default=0 | 累计 prompt token |
| `total_completion_tokens` | Integer | default=0 | 累计 completion token |
| `total_llm_calls` | Integer | default=0 | LLM 调用次数 |
| `estimated_cost` | Float | default=0.0 | 预估费用（元，基于 `[llm]` 价格字段） |
| `source_unzip_task_id` | Integer FK(unzip_task.id) | NULLABLE INDEX | **弱关联**：从解压任务发起时填充；删除 UnzipTask 不级联删除本表 |
| `user_id` | Integer FK(user.id) | NULLABLE | 发起人 |
| `enterprise_id` | Integer FK(enterprise.id) | INDEX | 租户隔离 |
| `created_at` | DateTime | default=utcnow | 创建时间 |
| `finished_at` | DateTime | NULLABLE | 完成时间 |

### 15.2 TaskDocument（任务关联的文档）

压缩包可能含多个文档，一对多关系。

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| `id` | Integer | PK | - |
| `task_id` | Integer FK(parse_task.id) | NOT NULL INDEX | 父任务 |
| `doc_name` | String(500) | NOT NULL | 文档名 |
| `doc_path` | String(1000) | NOT NULL | 解压后绝对路径 |
| `doc_type` | String(10) | default='pdf' | pdf/docx/pptx/xlsx/wps/... |
| `file_size` | BigInteger | default=0 | 字节数 |
| `parse_status` | String(20) | default='pending' | pending/parsing/done/error |
| `page_count` | Integer | default=0 | 页数 |
| `error_msg` | Text | NULLABLE | 单文档解析失败信息 |
| `created_at` | DateTime | default=utcnow | - |

### 15.3 DocumentChapter（章节）

Navigator Agent 切分后的分配单元，支撑"单维度重新分析"（无需重新上传）。

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| `id` | Integer | PK | - |
| `task_id` | Integer FK(parse_task.id) | NOT NULL INDEX | 父任务 |
| `doc_id` | Integer FK(task_document.id) | INDEX | 所属文档 |
| `chapter_name` | String(300) | NOT NULL | 章节名 |
| `sequence` | Integer | default=0 | 全局顺序号 |
| `start_page` | Integer | default=0 | 起始页（溯源用） |
| `end_page` | Integer | default=0 | 结束页 |
| `content` | Text | NULLABLE | 章节正文 Markdown（MySQL 下 MEDIUMTEXT，最长 16MB） |
| `token_count` | Integer | default=0 | 估算 token 数 |

### 15.4 ParseResult（7 维度解析结果）

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| `id` | Integer | PK | - |
| `task_id` | Integer FK(parse_task.id) | NOT NULL INDEX | 父任务 |
| `dimension` | String(30) | NOT NULL | basic_info / eligibility / scoring / bid_format / invalid_bid / checklist / contract_risk |
| `result_json` | Text | NULLABLE | 维度结果 JSON（中文字段名，MySQL MEDIUMTEXT 16MB） |
| `source_pages` | String(200) | NULLABLE | 溯源页码 "3,5-8,12" |
| `source_doc` | String(500) | NULLABLE | 来源文档名（多个用 `, ` 分隔） |
| `prompt_tokens` | Integer | default=0 | 本维度消耗 |
| `completion_tokens` | Integer | default=0 | - |
| `llm_calls` | Integer | default=0 | 本维度 LLM 调用次数（Map-Reduce 可能多次） |
| `created_at` | DateTime | default=utcnow | - |

### 15.5 关系图（parser 子图）

```
UnzipTask ── 1 ─ 弱关联（可空）─▶ ParseTask
                                      │
                                      ├─ 1─N ▶ TaskDocument
                                      │           │
                                      │           └─ 1─N ▶ DocumentChapter.doc_id
                                      │
                                      ├─ 1─N ▶ DocumentChapter (task_id)
                                      │
                                      └─ 1─7 ▶ ParseResult（每个维度 1 行）

级联行为：
- ParseTask 删除 → TaskDocument / DocumentChapter / ParseResult 级联删除（cascade='all, delete-orphan'）
- UnzipTask 删除 → 对应 ParseTask 保留（source_unzip_task_id 悬空，弱关联）
```

### 15.6 状态枚举

`ParseTask.status`：

| 值 | 说明 |
|----|------|
| pending | 等待处理（仅次入口 `/parse/upload` 起始状态） |
| extracting | 解压压缩包（仅次入口走这一步；主入口 `/api/parse/from-unzip/<id>` 跳过） |
| parsing | 解析文档内容（PyMuPDF/pdfplumber/python-docx/python-pptx/openpyxl） |
| analyzing | AI 7 维度分析（Navigator + 7 并行 Agent） |
| done | 已完成 |
| error | 出错 |

### 15.7 迁移策略

- `_init_db()` 启动时 `db.create_all()` 自动建 4 张新表，**无需** `ALTER TABLE`
- 兼容老 `config.toml`：`[parser]` 节缺失时 `PARSER_CONFIG` / `PARSE_UPLOAD_CONFIG` 走默认值；`[llm]` 未加新字段（`max_chunk_chars` 等）时也走默认值
- MySQL 环境需确认 `content` / `result_json` 使用 MEDIUMTEXT（声明已指定 `Text(length=16777215)`，SQLAlchemy 会映射）

---

*文档版本: 2.2（客户端版本 + 分析进度表补充）*  
*更新日期: 2026-04-24*  
*主要变更*：
1. 新增 `NoticeAnalyzeTask`（LLM 分析异步进度与 Token 统计表）
2. 新增 `ClientVersion`（桌面客户端版本管理表）
3. `NoticeScanCache` 补 `files_json` / `files_sig`（文件清单缓存）、`general_qual_text`、`agent_policy_text`
4. `BidDownloadTask` 补 `unzip_task_id` 外键与派生状态（completed_no_unzip / partial_success / not_downloadable）
5. `NoticeLot.bidder_type` 类型改为 Text
6. BidRequirement 空记录入库过滤说明
