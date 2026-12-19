# 国网投标智能 Copilot API 接口文档

## 基础信息

- **Base URL**: `http://localhost:8080` (默认)
- **认证方式**: Flask-Login Session 认证
- **响应格式**: JSON

## 多租户与认证说明

- **角色模型**: `super_admin` / `enterprise_admin` / `member`
- **租户隔离范围**: `UnzipTask`、`BidDownloadTask` 按 `enterprise_id` 隔离；`Notice`、`NoticeLot`、`NoticeScanCache`、`BidRequirement` 全局共享
- **统一认证**: 所有需要鉴权的接口统一使用登录后的 Session；

---

## 1. 公告相关 API

### 1.1 获取公告列表

**接口**: `GET /api/notices`

**权限**: 需要登录

**查询参数**:
- `page` (int, 可选): 页码，默认 1
- `per_page` (int, 可选): 每页数量，默认 20
- `doc_type` (string, 可选): 文档类型，默认 `doci-bid`
- `notice_type` (string, 可选): 公告类型
- `purchase_type` (string, 可选): 采购类型，默认 `物资`
- `status` (string, 可选): 状态 `ongoing`(进行中) / `ended`(已结束)
- `keyword` (string, 可选): 关键词（项目编号或项目名称）

**响应示例**:
```json
{
  "items": [
    {
      "notice_id": 12345,
      "notice_type_name": "招标公告",
      "project_name": "项目名称",
      "publish_org_name": "发布机构",
      "purchase_type": "物资",
      "ended": false,
      "publish_time": "2024-01-01",
      "bid_doc_sell_end": "2024-01-15"
    }
  ],
  "has_next": true,
  "page": 1,
  "total": 100
}
```

---

### 1.2 获取公告详情

**接口**: `GET /notices/<notice_id>`

**权限**: 需要登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应**: HTML 页面

---

## 2. 文件相关 API

### 2.1 获取公告文件列表

**接口**: `GET /api/notices/<notice_id>/files`

**权限**: 无需登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应示例**:
```json
{
  "files": [
    {
      "name": "文件名.docx",
      "path": "raw:文件名.docx",
      "size": 12345
    },
    {
      "name": "压缩包内文件.pdf",
      "path": "zip:压缩包.zip>内嵌路径.pdf",
      "size": 67890
    }
  ]
}
```

**路径格式说明**:
- `raw:文件名`: 原始文件
- `zip:压缩包名>内嵌路径`: ZIP 内文件
- `raw:文件名>embed:内嵌对象路径`: Office 文档内嵌对象

---

### 2.2 预览文件（原始内容）

**接口**: `GET /notices/file/raw`

**权限**: 无需登录

**查询参数**:
- `notice_id` (int, 必填): 公告ID
- `path` (string, 必填): 文件路径
- `name` (string, 必填): 显示文件名

**响应**: 文件内容（inline）

---

### 2.3 下载文件

**接口**: `GET /notices/file/download`

**权限**: 无需登录

**查询参数**:
- `notice_id` (int, 必填): 公告ID
- `path` (string, 必填): 文件路径
- `name` (string, 必填): 显示文件名

**响应**: 文件下载（attachment）

---

### 2.4 打包下载所有文件

**接口**: `GET /api/notices/<notice_id>/files/download_all`

**权限**: 无需登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应**: ZIP 文件下载

**说明**: 自动解压子压缩文件，扁平化所有文件，自动重命名冲突文件

---

### 2.5 OnlyOffice 文档预览

**接口**: `GET /notices/file/preview`

**权限**: 无需登录

**查询参数**:
- `notice_id` (int, 必填): 公告ID
- `path` (string, 必填): 文件路径
- `name` (string, 必填): 显示文件名

**响应**: OnlyOffice 预览页面

**支持格式**: .doc, .docx, .xls, .xlsx, .ppt, .pptx, .odt, .ods, .odp, .csv, .txt, .rtf, .wps, .et, .dps

---

## 3. 解压助手 API

### 3.1 上传压缩包（单次上传，小文件）

**接口**: `POST /api/unzip/upload`

**权限**: 需要登录

**请求参数**:
- `file` (file, 必填): 压缩包文件

**支持格式**: .zip, .rar, .7z, .tar, .gz, .tgz

**响应示例**:
```json
{
  "success": true,
  "task_id": 1,
  "message": "上传成功，正在解压..."
}
```

**说明**:
- 创建任务时自动记录当前登录用户的 `user_id` 与 `enterprise_id`
- 后续任务列表、详情、下载、删除等接口均按企业隔离；`super_admin` 可查看全部
- **大文件（> 50 MB）请改用 §3.2 的分片上传接口**，单次上传受 `MAX_CONTENT_LENGTH` 限制且无断点续传

---

### 3.2 分片上传（大文件，推荐 > 50 MB 使用）

分片上传由 4 个接口组成：`init → chunk (循环) → complete`，以及用于断点续传的 `status` 和主动放弃的 `abort`。所有分片会话均存储在服务端配置的临时目录下，`TTL` 小时后由后台线程自动清理。

#### 3.2.1 初始化上传会话

**接口**: `POST /api/unzip/upload/init`

**请求体（JSON）**:
- `filename` (str, 必填): 原始文件名（后缀用于格式校验）
- `file_size` (int, 必填): 文件总字节数
- `total_chunks` (int, 必填): 分片总数
- `file_md5` (str, 可选): 整文件 MD5（32 位 hex）。浏览器端不便计算时可传空串，服务端将跳过 MD5 校验；Python 客户端强烈建议传入

**响应示例**:
```json
{ "success": true, "upload_id": "c1f3b2..." }
```

#### 3.2.2 上传分片

**接口**: `POST /api/unzip/upload/chunk`

**Form 字段**:
- `upload_id` (str, 必填)
- `chunk_index` (int, 必填): 从 0 开始的分片索引
- `chunk` (file, 必填): 本分片的二进制数据（除最后一块外，建议固定 5 MB）

**响应示例**:
```json
{ "success": true, "chunk_index": 0, "received": 1 }
```

单个分片成功写入后立即持久化 `.ok` 标记，下次 `/status` 会返回它。支持并发上传同一 `upload_id` 的不同分片（服务端对每个分片加锁）。

#### 3.2.3 查询上传状态（断点续传用）

**接口**: `GET /api/unzip/upload/status/<upload_id>`

**响应示例**:
```json
{
  "success": true,
  "upload_id": "c1f3b2...",
  "filename": "big.zip",
  "file_size": 214748364,
  "total_chunks": 41,
  "received": [0, 1, 2, ... 28],
  "received_count": 29
}
```

客户端启动续传时可比对本地缓存的 `upload_id` 与服务端 `received` 列表，跳过已上传的分片。

#### 3.2.4 合并 & 终态

**接口**: `POST /api/unzip/upload/complete`

**请求体（JSON）**: `{ "upload_id": "..." }`

**响应示例**:
```json
{ "success": true, "task_id": 1, "message": "上传成功，正在解压..." }
```

服务端合并所有分片后校验大小 + 可选 MD5，通过则：
- 将合并文件 `os.replace` 到 `unzip_upload_dir`
- 创建 `UnzipTask` 并启动后台解压线程
- 清理本次分片会话所有临时文件

#### 3.2.5 主动放弃上传

**接口**: `POST /api/unzip/upload/abort`

**请求体（JSON）**: `{ "upload_id": "..." }`

幂等：`upload_id` 不存在也返回 `success=true`。用于用户取消上传时立即回收临时空间。

---

### 3.3 获取解压任务列表

**接口**: `GET /api/unzip/tasks`

**权限**: 需要登录

**响应示例**:
```json
{
  "tasks": [
    {
      "id": 1,
      "original_filename": "压缩包.zip",
      "archive_size": "10.5 MB",
      "file_count": 50,
      "status": "completed",
      "status_text": "已完成",
      "upload_time": "2024-01-01 10:00",
      "complete_time": "2024-01-01 10:01",
      "error_msg": ""
    }
  ]
}
```

**状态值**:
- `processing`: 进行中
- `completed`: 已完成
- `failed`: 失败

---

### 3.4 删除解压任务

**接口**: `DELETE /api/unzip/tasks/<task_id>`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**响应示例**:
```json
{
  "success": true
}
```

---

### 3.5 获取解压文件列表

**接口**: `GET /api/unzip/tasks/<task_id>/files`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**响应示例**:
```json
{
  "files": [
    {
      "name": "目录名",
      "path": "目录名",
      "size": "-",
      "type": "dir"
    },
    {
      "name": "文件名.pdf",
      "path": "目录名/文件名.pdf",
      "size": "1.2 MB",
      "type": "file"
    }
  ]
}
```

---

### 3.6 下载解压文件

**接口**: `GET /api/unzip/tasks/<task_id>/download`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**查询参数**:
- `path` (string, 必填): 文件相对路径

**响应**: 文件下载

---

### 3.7 获取文件原始内容（OnlyOffice 回调）

**接口**: `GET /api/unzip/tasks/<task_id>/raw`

**权限**: 无需登录

**路径参数**:
- `task_id` (int): 任务ID

**查询参数**:
- `path` (string, 必填): 文件相对路径
- `preview` (bool, 可选): 是否返回美化 HTML 预览（仅文本文件）

**响应**: 文件内容

---

### 3.8 下载原始压缩包

**接口**: `GET /api/unzip/tasks/<task_id>/download_archive`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**响应**: 原始压缩包下载

---

### 3.9 打包下载所有解压文件

**接口**: `GET /api/unzip/tasks/<task_id>/download_all`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**响应**: ZIP 文件下载

---

### 3.10 打包下载选中文件

**接口**: `POST /api/unzip/tasks/<task_id>/download_selected`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**请求体**:
```json
[
  "文件1.pdf",
  "目录/文件2.docx"
]
```

**响应**: ZIP 文件下载

---

### 3.11 OnlyOffice 预览解压文件

**接口**: `GET /api/unzip/tasks/<task_id>/preview`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**查询参数**:
- `path` (string, 必填): 文件相对路径

**响应**: OnlyOffice 预览页面

---

### 3.12 删除解压文件

**接口**: `DELETE /api/unzip/tasks/<task_id>/files`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**查询参数**:
- `path` (string, 必填): 文件相对路径

**响应示例**:
```json
{
  "success": true,
  "file_count": 49
}
```

---

## 4. 标书下载任务 API

### 4.1 创建标书下载任务

**接口**: `POST /api/notices/<notice_id>/bid-download-tasks`

**权限**: 需要登录

**路径参数**:
- `notice_id` (int): 公告ID

**请求体**:
```json
{
  "lot_id": 1,
  "lot_code": "标1",
  "lot_name": "第一标",
  "package_name": "分包1"
}
```

**响应示例**:
```json
{
  "success": true,
  "task_id": 1,
  "task": {
    "id": 1,
    "project_code": "项目编号",
    "project_name": "项目名称",
    "lot_code": "标1",
    "lot_name": "第一标",
    "package_name": "分包1",
    "status": "pending",
    "request_time": "2024-01-01T10:00:00"
  }
}
```

**限制**: 仅招标公告支持标书下载

**说明**: 创建任务时会自动写入当前登录用户的 `user_id` 与 `enterprise_id`

---

### 4.2 获取标书下载任务列表

**接口**: `GET /api/bid-download/tasks`

**权限**: 需要登录

**响应示例**:
```json
{
  "tasks": [
    {
      "id": 1,
      "project_code": "项目编号",
      "project_name": "项目名称",
      "lot_code": "标1",
      "lot_name": "第一标",
      "package_name": "分包1",
      "status": "completed",
      "request_time": "2024-01-01T10:00:00",
      "callback_time": "2024-01-01T10:05:00",
      "complete_time": "2024-01-01T10:05:00",
      "zip_filename": "标书.zip",
      "zip_size": 10240000
    }
  ]
}
```

**状态值**:
- `pending`: 待处理
- `processing`: 处理中
- `completed`: 已完成
- `failed`: 失败

**租户隔离**: 默认仅返回当前登录用户所属企业的任务；`super_admin` 可查看全部任务

---

### 4.3 下载标书 ZIP

**接口**: `GET /api/bid-download/tasks/<task_id>/file`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**响应**: ZIP 文件下载

**限制**: 仅状态为 `completed` 且有文件的任务可下载

---

### 4.4 标书下载回调（单次上传 ZIP，小文件）

**接口**: `POST /api/bid-download/tasks/callback`

**权限**: 需要登录

**请求参数**:
- `task_id` (int, 必填): 任务ID
- `status` (string, 可选): 状态 `failed` / `not_downloadable`（仅上报状态时使用，无需文件）
- `error_msg` (string, 可选): 错误信息
- `file` (file, 可选): ZIP 文件（成功回调时必填）

**失败上报示例**:
```http
Content-Type: multipart/form-data

task_id=1&status=failed&error_msg=下载失败
```

**成功上传示例**:
```http
Content-Type: multipart/form-data

task_id=1&file=@标书.zip
```

**响应示例**:
```json
{
  "success": true,
  "task_id": 1,
  "unzip_task_id": 42
}
```

**说明**:
- 支持仅通过 `status=failed` / `status=not_downloadable` + `error_msg` 上报状态，无需上传文件
- **大文件（> 50 MB）必须改用 §4.5 的分片上传**。桌面客户端 `bidbot/server_client.py` 的 `push_file()` 已按阈值自动分流，旧版客户端仍可走本接口

---

### 4.5 标书下载回调（分片上传，大文件）

适用于标书 ZIP 较大的场景（如投标文件包含设备手册、图纸），桌面客户端在文件 > 50 MB 时自动切换到此路径，支持**断点续传**：客户端本地缓存 `upload_id` 并校验 MD5/文件大小，服务进程重启或客户端异常退出后只需续传未完成的分片。

四步流程与 §3.2 的解压助手分片上传对称，但 `init` 需要额外携带 `task_id`，且分片合并后触发的终态是"更新 BidDownloadTask + 创建 UnzipTask"。

#### 4.5.1 初始化上传会话

**接口**: `POST /api/bid-download/tasks/callback/init`

**请求体（JSON）**:
- `task_id` (int, 必填): 关联的 `BidDownloadTask.id`
- `filename` (str, 必填): 原始 ZIP 文件名
- `file_size` (int, 必填): 文件总字节数
- `total_chunks` (int, 必填): 分片总数
- `file_md5` (str, 可选): 整文件 MD5（32 位 hex）。Python 客户端强烈建议传入以启用端到端完整性校验

**响应示例**:
```json
{ "success": true, "upload_id": "a7f0...", "task_id": 1 }
```

#### 4.5.2 上传分片

**接口**: `POST /api/bid-download/tasks/callback/chunk`

**Form 字段**: `upload_id`（str）、`chunk_index`（int，从 0 开始）、`chunk`（file）

**响应**: `{ "success": true, "chunk_index": N, "received": M }`

#### 4.5.3 查询已收分片（断点续传用）

**接口**: `GET /api/bid-download/tasks/callback/status/<upload_id>`

**响应**: 同 §3.2.3，包含 `received` 列表。客户端用本地缓存的 `upload_id` 续传前可先调用该接口，跳过已收的分片。

#### 4.5.4 合并 & 终态

**接口**: `POST /api/bid-download/tasks/callback/complete`

**请求体（JSON）**: `{ "upload_id": "..." }`

**响应示例**:
```json
{ "success": true, "task_id": 1, "unzip_task_id": 42 }
```

服务端执行：
1. 合并所有分片、校验大小与可选 MD5
2. `os.replace` 到 `bid_download_upload_dir/{发布日期}/标书/`
3. 更新 `BidDownloadTask.status = 'completed'` 等字段
4. 创建 `UnzipTask` 并启动后台解压线程
5. 清理本次分片会话的临时目录

与 §4.4 的单次回调共用业务终态函数 `_finalize_download_task()`，确保两条路径对 DB / 磁盘的影响完全一致。

#### 4.5.5 主动放弃上传

**接口**: `POST /api/bid-download/tasks/callback/abort`

**请求体（JSON）**: `{ "upload_id": "..." }`

幂等；用于客户端 Ctrl+C 或失败后立即回收服务端临时空间（不调用也会在 `chunked_upload.ttl_hours` 后自动过期清理）。

---

### 4.6 获取企业下拉列表

**接口**: `GET /api/enterprises`

**权限**: 需要登录 + `super_admin`

**响应示例**:
```json
{
  "enterprises": [
    {
      "id": 1,
      "credit_code": "91310000123456789A",
      "name": "示例企业",
      "short_name": "示例简称",
      "contact": "张三",
      "phone": "13800000000",
      "email": "demo@example.com",
      "address": "上海市浦东新区XX路1号",
      "status": "active",
      "remark": "",
      "created_at": "2026-04-17 12:59"
    }
  ]
}
```

**说明**: 供 `super_admin` 在用户新增/编辑等场景中加载企业下拉列表

---

## 5. LLM 分析 API

### 5.1 分析公告资质要求（LLM）

**接口**: `POST /api/notices/<notice_id>/analyze`

**权限**: 需要登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应示例**:
```json
{
  "success": true,
  "count": 2,
  "requirements": [
    {
      "lot_code": "标1",
      "material_name": "物资名称",
      "contract_package": "分包1",
      "bidder_type": "制造商",
      "bidder_requirement": "要求",
      "performance_requirement": "业绩要求",
      "license_requirement": "许可证要求",
      "equipment_requirement": "设备要求",
      "test_report_requirement": "检测报告要求",
      "qualification_requirement": "资质要求",
      "other_requirement": "其他要求"
    }
  ],
  "saved": true
}
```

**说明**: 无已有结果时自动保存；有已有结果时仅返回供前端对比

---

### 5.2 获取公告资质要求

**接口**: `GET /api/notices/<notice_id>/requirements`

**权限**: 无需登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应示例**:
```json
{
  "requirements": [
    {
      "id": 1,
      "notice_id": 1,
      "lot_code": "标1",
      "material_name": "物资名称",
      "contract_package": "分包1",
      "bidder_type": "制造商",
      "bidder_requirement": "要求",
      "performance_requirement": "业绩要求",
      "license_requirement": "许可证要求",
      "equipment_requirement": "设备要求",
      "test_report_requirement": "检测报告要求",
      "qualification_requirement": "资质要求",
      "other_requirement": "其他要求"
    }
  ],
  "count": 1
}
```

---

### 5.3 保存公告资质要求

**接口**: `POST /api/notices/<notice_id>/requirements`

**权限**: 需要登录

**路径参数**:
- `notice_id` (int): 公告ID

**请求体**:
```json
{
  "requirements": [
    {
      "lot_code": "标1",
      "material_name": "物资名称",
      "contract_package": "分包1",
      "bidder_type": "制造商",
      "bidder_requirement": "要求",
      "performance_requirement": "业绩要求",
      "license_requirement": "许可证要求",
      "equipment_requirement": "设备要求",
      "test_report_requirement": "检测报告要求",
      "qualification_requirement": "资质要求",
      "other_requirement": "其他要求"
    }
  ]
}
```

**响应示例**:
```json
{
  "success": true,
  "count": 1,
  "requirements": [...]
}
```

---

### 5.4 批量分析待分析公告

**接口**: `POST /api/notices/analyze-pending`

**权限**: 需要登录

**响应示例**:
```json
{
  "success": true,
  "message": "已启动后台分析 10 条公告",
  "pending": 10
}
```

**错误响应** (409):
```json
{
  "success": false,
  "message": "批量分析任务正在运行中，请勿重复触发"
}
```

---

## 6. 程序化扫描 API

### 6.1 扫描单个公告

**接口**: `POST /api/notices/<notice_id>/scan`

**权限**: 需要登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应示例**:
```json
{
  "success": true,
  "scan": {
    "id": 1,
    "notice_id": 1,
    "scan_status": "done",
    "lot_count": 5,
    "agent_policy": "接受代理商",
    "scan_time": "2024-01-01T10:00:00"
  },
  "lot_count": 5
}
```

**说明**: 不调用 LLM，仅程序化提取分标/分包结构化数据

---

### 6.2 批量扫描待扫描公告

**接口**: `POST /api/notices/scan-pending`

**权限**: 需要登录

**响应示例**:
```json
{
  "success": true,
  "message": "已启动后台扫描 10 条公告",
  "pending": 10
}
```

**错误响应** (409):
```json
{
  "success": false,
  "message": "批量扫描任务正在运行中，请勿重复触发"
}
```

---

### 6.3 获取公告分标/分包数据

**接口**: `GET /api/notices/<notice_id>/lots`

**权限**: 无需登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应示例**:
```json
{
  "lots": [
    {
      "id": 1,
      "lot_code": "标1",
      "lot_name": "第一标",
      "package_count": 2,
      "item_count": 10,
      "material_categories": ["变压器", "开关"],
      "voltage_levels": "110kV,220kV",
      "bidder_type": "制造商",
      "other_requirements": {},
      "packages": [
        {
          "id": 1,
          "package_name": "分包1",
          "delivery_start": "2024-01-01",
          "delivery_end": "2024-01-31"
        }
      ]
    }
  ],
  "count": 1,
  "scan": {
    "id": 1,
    "scan_status": "done",
    "lot_count": 5,
    "agent_policy": "接受代理商"
  }
}
```

---

### 6.4 获取公告扫描状态

**接口**: `GET /api/notices/<notice_id>/scan-status`

**权限**: 无需登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应示例**:
```json
{
  "id": 1,
  "notice_id": 1,
  "scan_status": "done",
  "lot_count": 5,
  "agent_policy": "接受代理商",
  "scan_time": "2024-01-01T10:00:00"
}
```

**未扫描响应**:
```json
{
  "scan_status": "not_scanned"
}
```

---

### 6.5 获取统一分标信息（合并扫描器 + LLM）

**接口**: `GET /api/notices/<notice_id>/lot-info`

**权限**: 无需登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应示例**:
```json
{
  "lots": [
    {
      "id": 1,
      "lot_code": "标1",
      "lot_name": "第一标",
      "package_count": 2,
      "item_count": 10,
      "material_categories": ["变压器", "开关"],
      "voltage_levels": "110kV,220kV",
      "bidder_type": "制造商",
      "other_requirements": {
        "performance": "业绩要求",
        "license": "许可证要求",
        "test_report": "检测报告要求",
        "certification": "资质要求",
        "other": "其他要求"
      },
      "packages": [
        {
          "id": 1,
          "package_name": "分包1",
          "delivery_start": "2024-01-01",
          "delivery_end": "2024-01-31",
          "bidder_type": "制造商",
          "performance_requirement": "业绩要求",
          "license_requirement": "许可证要求",
          "test_report_requirement": "检测报告要求",
          "qualification_requirement": "资质要求",
          "other_requirement": "其他要求"
        }
      ],
      "procurement_info": "变压器, 开关 | 10行 | 交货:2024-01-01~2024-01-31"
    }
  ],
  "count": 1,
  "scan": {
    "id": 1,
    "scan_status": "done",
    "lot_count": 5,
    "agent_policy": "接受代理商"
  },
  "has_llm": true
}
```

**说明**: 
- 数据来源优先级：扫描器（NoticeLot） > LLM（BidRequirement）
- 分包级别附加 LLM 资质要求（按包名精确匹配）
- 包含采购信息摘要

---

## 7. 页面路由

### 7.1 主页

**接口**: `GET /`

**权限**: 无需登录

**响应**: HTML 页面

---

### 7.2 关于页面

**接口**: `GET /about`

**权限**: 无需登录

**响应**: HTML 页面

---

### 7.3 登录页面

**接口**: `GET /login`

**接口**: `POST /login`

**权限**: 无需登录

**请求参数** (POST):
- `username` (string, 必填): 用户名
- `password` (string, 必填): 密码
- `remember` (bool, 可选): 记住登录状态

**响应**: 重定向到主页或 next 参数指定页面

---

### 7.4 登出

**接口**: `GET /logout`

**权限**: 需要登录

**响应**: 重定向到主页

---

### 7.5 用户管理页面

**接口**: `GET /users`

**权限**: 需要登录 + `super_admin` / `enterprise_admin`

**查询参数**:
- `page` (int, 可选): 页码，默认 1
- `keyword` (string, 可选): 关键词（用户名/姓名/邮箱）
- `enterprise_id` (int, 可选): 企业筛选，仅 `super_admin` 可用

**响应**: HTML 页面

**说明**:
- `super_admin` 可查看全部用户并按企业筛选
- `enterprise_admin` 仅可查看本企业用户
- `member` 访问返回 403

---

### 7.6 添加用户

**接口**: `GET /users/add`

**接口**: `POST /users/add`

**权限**: 需要登录 + `super_admin` / `enterprise_admin`

**请求参数** (POST):
- `username` (string, 必填): 用户名
- `name` (string, 可选): 姓名
- `email` (string, 必填): 邮箱
- `password` (string, 必填): 密码
- `enterprise_id` (int, 可选): 所属企业，仅 `super_admin` 可指定
- `role` (string, 可选): `super_admin` / `enterprise_admin` / `member`
- `status` (string, 可选): `active` / `disabled`

**限制**:
- `super_admin` 可创建任意角色；当角色为 `super_admin` 时，`enterprise_id` 将被忽略
- `enterprise_admin` 仅可在本企业内创建 `member`

**响应**: 重定向到用户列表页

---

### 7.7 编辑用户

**接口**: `GET /users/<user_id>/edit`

**接口**: `POST /users/<user_id>/edit`

**权限**: 需要登录 + `super_admin` / `enterprise_admin`

**路径参数**:
- `user_id` (int): 用户ID

**请求参数** (POST):
- `name` (string, 可选): 姓名
- `email` (string, 必填): 邮箱
- `password` (string, 可选): 新密码（留空则不修改）
- `enterprise_id` (int, 可选): 所属企业，仅 `super_admin` 可调整
- `role` (string, 可选): `super_admin` / `enterprise_admin` / `member`
- `status` (string, 可选): `active` / `disabled`

**限制**:
- `super_admin` 可编辑所有用户
- `enterprise_admin` 仅可编辑本企业 `member`
- 当前登录用户不能修改自己的角色

**响应**: 重定向到用户列表页

---

### 7.8 删除用户

**接口**: `POST /users/<user_id>/delete`

**权限**: 需要登录 + `super_admin` / `enterprise_admin`

**路径参数**:
- `user_id` (int): 用户ID

**响应**: 重定向到用户列表页

**限制**:
- 不能删除当前登录用户
- `enterprise_admin` 仅可删除本企业下的 `member`
- 该接口为软删除：实际行为为将用户状态更新为 `disabled`，保留帐号资料

---

### 7.9 公告列表页面

**接口**: `GET /notices`

**权限**: 需要登录

**查询参数**:
- `page` (int, 可选): 页码，默认 1
- `doc_type` (string, 可选): 文档类型，默认 `doci-bid`
- `notice_type` (string, 可选): 公告类型
- `purchase_type` (string, 可选): 采购类型，默认 `物资`
- `status` (string, 可选): 状态 `ongoing`/`ended`
- `keyword` (string, 可选): 关键词

**响应**: HTML 页面

---

### 7.10 公告详情页面

**接口**: `GET /notices/<notice_id>`

**权限**: 需要登录

**路径参数**:
- `notice_id` (int): 公告ID

**响应**: HTML 页面

---

### 7.11 解压助手页面

**接口**: `GET /unzip`

**权限**: 需要登录

**响应**: HTML 页面

---

### 7.12 解压任务详情页面

**接口**: `GET /unzip/<task_id>`

**权限**: 需要登录

**路径参数**:
- `task_id` (int): 任务ID

**响应**: HTML 页面

---

### 7.13 标书下载任务管理页面

**接口**: `GET /bid-downloads`

**权限**: 需要登录

**响应**: HTML 页面

**说明**: 页面中的任务列表接口按企业隔离；`super_admin` 可查看全部

---

### 7.14 企业管理列表页面

**接口**: `GET /enterprises`

**权限**: 需要登录 + `super_admin`

**查询参数**:
- `page` (int, 可选): 页码，默认 1
- `keyword` (string, 可选): 关键词（统一社会信用代码 / 企业名称 / 简称 / 联系人）

**响应**: HTML 页面

---

### 7.15 新增企业页面

**接口**: `GET /enterprises/add`

**接口**: `POST /enterprises/add`

**权限**: 需要登录 + `super_admin`

**请求参数** (POST):
- `credit_code` (string, 必填): 统一社会信用代码（18 位数字或大写字母；系统占位企业为 `DEFAULT_ENTERPRISE`）
- `name` (string, 必填): 企业全称
- `short_name` (string, 可选): 企业简称
- `contact` (string, 可选): 联系人
- `phone` (string, 可选): 联系电话
- `email` (string, 可选): 联系邮箱
- `address` (string, 可选): 地址
- `status` (string, 可选): `active` / `disabled`
- `remark` (string, 可选): 备注

**响应**: 重定向到企业列表页

---

### 7.16 编辑企业页面

**接口**: `GET /enterprises/<enterprise_id>/edit`

**接口**: `POST /enterprises/<enterprise_id>/edit`

**权限**: 需要登录 + `super_admin`

**路径参数**:
- `enterprise_id` (int): 企业ID

**请求参数** (POST): 同 `POST /enterprises/add`

**响应**: 重定向到企业列表页

---

### 7.17 企业管理表单动作

**接口**:
- `POST /enterprises/<enterprise_id>/delete`
- `POST /enterprises/<enterprise_id>/set-admin`
- `POST /enterprises/<enterprise_id>/revoke-admin`

**权限**: 需要登录 + `super_admin`

**说明**:
- `POST /enterprises/<enterprise_id>/delete` 为软删除：实际行为为将企业状态更新为 `disabled`，保留企业资料
- `DEFAULT_ENTERPRISE` 不允许删除
- 系统至少保留一条企业记录；当企业总数仅剩 1 条时不允许删除
- `set-admin` 用于将本企业某个 `member` 升级为 `enterprise_admin`
- `revoke-admin` 用于将本企业某个 `enterprise_admin` 降级为 `member`

## 8. 错误响应

所有 API 在出错时返回如下格式：

```json
{
  "error": "错误描述信息"
}
```

常见 HTTP 状态码：
- `400`: 请求参数错误
- `401`: 未登录
- `403`: 无权限
- `404`: 资源不存在
- `409`: 资源冲突（如任务正在运行）
- `500`: 服务器内部错误
- `501`: 功能未配置（如 OnlyOffice 未配置）

---

## 9. 配置要求

### 9.1 OnlyOffice 预览

需要在 `config.toml` 中配置：

```toml
[preview]
onlyoffice_url = "http://your-onlyoffice-server"
jwt_secret = "your-jwt-secret"
internal_url = "http://internal-server"  # 可选，用于同机部署
```

### 9.2 LLM 分析

需要在 `config.toml` 中配置：

```toml
[llm]
api_key = "your-api-key"
base_url = "https://api.openai.com/v1"  # 可选
model = "gpt-4"  # 可选
```

### 9.3 解压助手

需要在 `config.toml` 中配置：

```toml
[unzip]
upload_dir = "unzip_uploads"
extract_dir = "unzip_extracted"
allowed_extensions = ["zip", "rar", "7z", "tar", "gz", "tgz"]
```

### 9.4 标书下载

需要在 `config.toml` 中配置：

```toml
[bid_download]
upload_dir = "downloads/bid_books"
allowed_extensions = ["zip"]
```


---

## 10. 附录

### 10.1 数据模型

**Enterprise 字段说明**:
- `credit_code`: 企业统一社会信用代码（多租户主业务键）
- `status`: 企业状态（active/disabled）

**User 字段说明**:
- `enterprise_id`: 所属企业（`super_admin` 为 `NULL`）
- `role`: 用户角色（super_admin/enterprise_admin/member）
- `status`: 用户状态（active/disabled）

**NoticeLot 字段说明**:
- `bidder_type`: 投标人类型（由 scanner 或 LLM 回写）
- `other_requirements`: 其他要求（JSON 格式）

**UnzipTask 字段说明**:
- `enterprise_id`: 所属企业，用于任务级租户隔离

**BidRequirement 字段说明**:
- `lot_code`: 分标编号
- `material_name`: 物资名称
- `contract_package`: 合同包/分包名称
- `bidder_type`: 投标人类别
- `performance_requirement`: 业绩要求
- `license_requirement`: 许可证要求
- `equipment_requirement`: 设备要求
- `test_report_requirement`: 检测报告要求
- `qualification_requirement`: 资质要求
- `other_requirement`: 其他要求

**BidDownloadTask 字段说明**:
- `project_code`: 项目编号（关键字段）
- `package_name`: 分包名称（关键字段）
- `enterprise_id`: 所属企业，用于任务级租户隔离
- `status`: 任务状态（pending/processing/completed/failed）
- `zip_path`: ZIP 文件存储路径
- `zip_filename`: ZIP 文件原始名称
- `zip_size`: ZIP 文件大小

### 10.2 注意事项

1. 所有需要登录的 API 使用 Flask-Login Session 认证
3. `UnzipTask`、`BidDownloadTask`、`ParseTask` 相关接口按企业隔离；`super_admin` 可查看全部
4. 企业管理相关接口和页面仅 `super_admin` 可访问
5. 批量分析/扫描任务有并发锁，防止重复执行
6. 文件下载支持中文文件名（UTF-8 编码）
7. Windows 环境支持长路径（自动添加 `\\?\` 前缀）
8. 解压助手自动处理嵌套压缩文件
9. OnlyOffice 预览优先使用 `internal_url` 避免绕外网
10. 文件深度解析（parser）从解压任务或直传发起，幂等保证，按 `enterprise_id` 隔离

---

## 11. 招标文件深度解析 API（parser）

7 维度招标文件尽调集成自 `bid-parsing` 项目。URL 前缀 `/parse`；所有接口 `@login_required`，按企业隔离。

### 11.1 主入口：从解压任务发起（推荐）

```
POST /api/parse/from-unzip/<int:unzip_task_id>
```

复用已完成的 `UnzipTask.extract_folder`，跳过"解压"阶段，直接进入"解析文档 → AI 分析"。

**前置条件**: 解压任务 `status == 'completed'`，且当前用户有该解压任务的企业访问权限。

**幂等**: 若已存在 `source_unzip_task_id == unzip_task_id` 且 `status != 'error'` 的 `ParseTask`，直接返回该 task_id（`reused: true`）。

**成功响应**:
```json
{ "task_id": 42, "reused": false }
```

**错误响应**:
- `400` — 解压任务未完成或解压目录已被清理
- `403` — 企业越权
- `404` — 解压任务不存在

### 11.2 页面路由

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/parse` | 解析任务列表（按企业过滤） |
| GET | `/parse/<int:task_id>` | 任务详情页（含 7 维度结果、Token 统计） |

### 11.3 任务管理

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/parse/upload` | 小文件直传（multipart 字段 `file`），返回 `{task_id}` |
| POST | `/parse/<int:task_id>/delete` | 删除任务（同时清理上传文件与解析产物目录） |
| GET  | `/parse/<int:task_id>/status` | 任务状态 JSON |
| GET  | `/parse/list.json` | 任务列表 JSON（前端轮询用） |
| GET  | `/parse/<int:task_id>/stream` | SSE 进度推送（event: `progress` / `token` / `done` / `error`） |
| POST | `/parse/<int:task_id>/reanalyze/<dimension>` | 单维度重新分析（从 DB 章节重跑，不需上传） |
| GET  | `/parse/<int:task_id>/export/word` | 导出 Word 报告 |
| GET  | `/parse/<int:task_id>/export/excel` | 导出 Excel 报告（每维度一个 sheet） |

**维度值**: `basic_info` / `eligibility` / `scoring` / `bid_format` / `invalid_bid` / `checklist` / `contract_risk`

### 11.4 分片上传（次入口，复用 `app.chunked_uploader`）

与 `/api/unzip/upload/*`、`/api/bid-download/tasks/callback/*` 对称，第 3 套接口，namespace `parse`。

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/parse/upload/init` | 初始化会话（JSON：`filename, file_size, total_chunks, file_md5`），返回 `upload_id` |
| POST | `/api/parse/upload/chunk` | 上传单个分片（Form：`upload_id, chunk_index, chunk`） |
| GET  | `/api/parse/upload/status/<upload_id>` | 查询已收分片（断点续传用） |
| POST | `/api/parse/upload/complete` | 合并分片 + 校验 + 创建任务（JSON：`upload_id`），返回 `{task_id}` |
| POST | `/api/parse/upload/abort` | 主动放弃（JSON：`upload_id`），幂等 |

### 11.5 SSE 进度事件

`GET /parse/<int:task_id>/stream` 返回 `text/event-stream`，支持多 worker 部署（DB 轮询实现）：

```
event: progress
data: {"pct": 45, "msg": "解析 bid_doc.pdf..."}

event: token
data: {"prompt_tokens": 12345, "completion_tokens": 6789, "llm_calls": 8, "estimated_cost": 0.1234}

event: done
data: {"msg": "解析完成"}

event: error
data: {"msg": "..."}
```

浏览器 `EventSource` 自动重连；收到 `done` / `error` 后客户端应关闭连接。

---

*文档版本: 2.1（parser 集成版）*  
*更新日期: 2026-04-23*  
*主要变更: 新增招标文件深度解析（parser）API 章节，主入口位于解压明细页「AI 分析」按钮*
