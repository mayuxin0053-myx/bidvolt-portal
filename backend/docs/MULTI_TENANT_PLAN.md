# 多租户系统升级实施计划

> **创建日期**: 2026-04-17
> **状态**: 规划已确认，待实施
> **目标**: 将单租户系统升级为多租户架构，以「企业（Enterprise）」作为租户单位，以**统一社会信用代码**作为企业唯一主业务键

---

## 1. 需求背景

系统需支持多家企业共用，每家企业有独立的用户账号与业务数据（解压任务、标书下载任务），但公告/扫描/分析等公开数据全局共享。
需要增加：
- **企业管理**功能（仅系统管理员）
- **账号管理**功能（系统管理员 / 企业管理员分级管理）

---

## 2. 已确认的关键设计决策

| # | 决策项 | 结果 |
|---|--------|------|
| 1 | 数据隔离范围 | `UnzipTask` / `BidDownloadTask` 按企业隔离；公告、扫描缓存、LLM 分析结果**全局共享** |
| 2 | super_admin 企业归属 | **NULL**（不归属任何企业，仅用于系统级管理） |
| 3 | 历史数据迁移 | 创建"默认企业"，所有现有用户（除 admin）归入；admin 自动升级为 `super_admin` |
| 4 | 企业管理员创建权限 | 仅 `super_admin` 可创建 `enterprise_admin`；`enterprise_admin` 只能创建 `member` |

---

## 3. 角色模型

| 角色 | 英文代号 | 范围 | 权限 |
|------|----------|------|------|
| 系统管理员 | `super_admin` | 全局 | 管理所有企业和所有用户；维护企业级管理员 |
| 企业管理员 | `enterprise_admin` | 本企业 | 管理本企业下的用户账号（仅 member） |
| 普通用户 | `member` | 本企业 | 使用业务功能 |

---

## 4. 数据模型变更

### 4.1 新增 `Enterprise`（企业表）

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| `id` | Integer | PK AUTO_INCREMENT | - |
| `credit_code` | String(18) | UNIQUE NOT NULL INDEX | **统一社会信用代码**（主业务键） |
| `name` | String(200) | NOT NULL | 企业全称 |
| `short_name` | String(100) | NULLABLE | 简称 |
| `contact` | String(50) | NULLABLE | 联系人 |
| `phone` | String(30) | NULLABLE | 电话 |
| `email` | String(120) | NULLABLE | 邮箱 |
| `address` | String(300) | NULLABLE | 地址 |
| `status` | String(20) | default='active' | active / disabled |
| `remark` | Text | NULLABLE | 备注 |
| `created_at` | DateTime | default=utcnow | 创建时间 |
| `updated_at` | DateTime | onupdate=utcnow | 更新时间 |

### 4.2 扩展 `User`（用户表）

新增以下字段：

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| `enterprise_id` | Integer | FK(enterprise.id), INDEX | super_admin 为 NULL，其他角色 NOT NULL |
| `role` | String(30) | NOT NULL default='member' | super_admin / enterprise_admin / member |
| `status` | String(20) | NOT NULL default='active' | active / disabled |

### 4.3 扩展业务表（添加冗余 enterprise_id 加速查询）

- `UnzipTask` + `enterprise_id` Integer FK(enterprise.id) INDEX
- `BidDownloadTask` + `enterprise_id` Integer FK(enterprise.id) INDEX

历史数据回填规则：`enterprise_id = user.enterprise_id`（根据 user_id 关联查找）

### 4.4 不变的数据（全局共享）

- `Notice`、`NoticeLot`、`NoticeLotPackage`、`NoticeScanCache`、`BidRequirement`
- `Post`（预留模型）

---

## 5. 权限矩阵

| 操作 | super_admin | enterprise_admin | member |
|------|:-:|:-:|:-:|
| 企业管理 CRUD | ✅ | ❌ | ❌ |
| 指定/变更企业管理员 | ✅ | ❌ | ❌ |
| 创建 enterprise_admin | ✅ | ❌ | ❌ |
| 创建 member | ✅（任意企业） | ✅（仅本企业） | ❌ |
| 编辑用户 | ✅（所有） | ✅（本企业 member） | ❌ |
| 删除用户 | ✅（所有，除自己） | ✅（本企业 member） | ❌ |
| 查看用户列表 | ✅（所有） | ✅（本企业） | ❌ |
| 查看公告 | ✅ | ✅ | ✅ |
| 创建下载/解压任务 | ✅ | ✅ | ✅ |
| 查看任务列表 | 全部 | 仅本企业 | 仅本企业 |

---

## 6. 数据迁移策略

启动时 `_init_db()` 自动执行（类似现有 `bid_requirement` 的 auto-migration 模式）：

1. `db.create_all()` 创建新表 Enterprise
2. 检查 `user` 表，若缺少 `enterprise_id` / `role` / `status` 则 ALTER TABLE ADD COLUMN
3. 检查 `unzip_task` / `bid_download_task`，若缺少 `enterprise_id` 则 ALTER TABLE ADD COLUMN
4. 若无任何企业：创建**默认企业**
   - `credit_code = 'DEFAULT_ENTERPRISE'`（或占位码）
   - `name = '默认企业'`
5. 现有用户迁移：
   - `username == 'admin'` → `role = 'super_admin'`, `enterprise_id = NULL`
   - 其他用户 → `role = 'member'`, `enterprise_id = 默认企业.id`
6. 业务数据回填：
   - `UnzipTask.enterprise_id = user.enterprise_id`（通过 user_id 关联）
   - `BidDownloadTask.enterprise_id = user.enterprise_id`

---

## 7. 实施步骤（12 步 TODO）

| # | 阶段 | 文件 / 模块 |
|---|------|-------------|
| 1 | **模型层** | `app/models.py` — 新增 Enterprise，扩展 User/UnzipTask/BidDownloadTask |
| 2 | **权限工具** | `app/utils/permissions.py` — `@super_admin_required`、`@enterprise_admin_required`、`filter_by_enterprise(query)` |
| 3 | **数据迁移** | `app/__init__.py` `_init_db()` — 自动迁移新表/新字段，创建默认企业，升级 admin，回填业务数据 |
| 4a | **企业管理路由** | `app/routes/enterprises.py`（新建，仅 super_admin） |
| 4b | **用户管理改造** | `app/routes/users.py` — 按角色过滤和限制 CRUD |
| 4c | **业务路由改造** | `app/routes/unzip.py`、`app/routes/bid_downloads.py` — 列表查询按企业过滤 |
| 5a | **企业模板** | `app/templates/enterprises.html`、`enterprise_form.html`（新建） |
| 5b | **用户模板** | `app/templates/users.html`、`user_form.html` — 加企业列/角色列/选择器 |
| 5c | **导航条** | `app/templates/base.html` — 角色判断菜单项 |
| 6 | **蓝图注册** | `app/routes/__init__.py` — 注册 enterprises 蓝图 |
| 7 | **文档更新** | `DATABASE.md`、`AGENTS.MD`、`API.md`（新增企业/角色章节） |
| 8 | **部署** | scp 上传所有变更文件，ssh 重启服务，验证迁移 |

---

## 8. API 规划（新增）

### 企业管理（仅 super_admin）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/enterprises` | 企业列表页 |
| GET | `/enterprises/add` | 新增企业表单 |
| POST | `/enterprises/add` | 提交新企业 |
| GET | `/enterprises/<id>/edit` | 编辑企业 |
| POST | `/enterprises/<id>/edit` | 提交编辑 |
| POST | `/enterprises/<id>/delete` | 删除企业（禁止删除有用户归属的企业，应先转移或清空） |
| POST | `/enterprises/<id>/set-admin` | 指定某 member 升级为 enterprise_admin（仅 super_admin） |
| POST | `/enterprises/<id>/revoke-admin` | 撤销某 enterprise_admin（降为 member） |

### 用户管理（改造现有路由，按角色限权）

- `GET /users` — super_admin 看全部；enterprise_admin 看本企业；member 禁止
- `GET /users/add` — super_admin 可选择企业和角色；enterprise_admin 自动归本企业、仅可选 member 角色
- `POST /users/add` — 限制角色和企业的合法性
- `GET /users/<id>/edit` — 限制：enterprise_admin 只能编辑本企业 member
- `POST /users/<id>/edit` — 同上
- `POST /users/<id>/delete` — 限制：enterprise_admin 只能删本企业 member；禁止自删

---

## 9. 前端变更要点

### base.html 导航
- super_admin：**企业管理**、**用户管理**
- enterprise_admin：**用户管理**
- member：不显示

### users.html
- 新增列：所属企业、角色、状态
- super_admin 可筛选企业

### user_form.html
- 企业选择下拉（super_admin 可选，enterprise_admin 锁定为本企业）
- 角色选择下拉（super_admin 可选全部，enterprise_admin 锁定为 member）

### enterprises.html（新增）
- 列：信用代码、企业名称、联系人、管理员列表、状态、操作
- 操作：编辑、禁用、指定/撤销管理员

### enterprise_form.html（新增）
- 表单：信用代码、名称、简称、联系人、电话、邮箱、地址、备注
- 信用代码前端校验：18 位数字+字母（可选严格校验）

---

## 10. 兼容性与回滚

- **向后兼容**：auto-migration 只 ADD COLUMN，不删除字段；现有 API 行为不变，仅增加权限限制层
- **回滚**：若升级后发现问题，可通过数据库备份回滚；代码层面保留 git 可回退
- **默认企业**：为简化迁移，统一社会信用代码用 `DEFAULT_ENTERPRISE`（18 位占位符），可在后台编辑改为真实企业

---

## 11. 风险与测试点

| 风险 | 缓解 |
|------|------|
| 老 admin 升级失败 | `_init_db()` 幂等，启动时自动校验和修正 |
| 现有 UnzipTask/BidDownloadTask 查询变慢 | enterprise_id 加索引；super_admin 绕过过滤 |
| enterprise_admin 越权 | 所有敏感路由加装饰器 `@enterprise_admin_required`，显式校验 `user.enterprise_id == target.enterprise_id` |
| 默认企业信用代码冲突 | 使用非合规占位符（`DEFAULT_ENTERPRISE`），建议 super_admin 及时替换 |

测试场景：
1. 初次启动：admin 自动升级，默认企业自动创建
2. super_admin 创建新企业 → 指定 enterprise_admin → 该 admin 登录后只能看本企业
3. enterprise_admin 创建 member → member 登录后只能看本企业任务
4. member 尝试访问 `/enterprises` → 403
5. enterprise_admin 尝试编辑其他企业用户 → 403
6. 删除企业前必须转移或清空用户

---

## 12. 进度跟踪

每完成一步，在本文件对应 TODO 行标记 `[x]`，并在本章节简要记录完成情况。

- [x] 阶段1：模型层（Enterprise 新表，User/UnzipTask/BidDownloadTask 扩展字段）
- [x] 阶段2：权限工具（`app/utils/permissions.py`：super_admin_required / enterprise_admin_required / scope_query / can_manage_user）
- [x] 阶段3：数据迁移（`_init_db()` 自动添加字段、创建 DEFAULT_ENTERPRISE、admin 升级、历史数据回填）
- [x] 阶段4a：企业管理路由（`app/routes/enterprises.py` CRUD + 指定/撤销管理员）
- [x] 阶段4b：用户管理改造（`app/routes/users.py` 按角色过滤 + 企业隔离）
- [x] 阶段4c：业务路由改造（`unzip.py`、`bid_downloads.py` 的列表 scope_query + 单任务企业权限校验）
- [x] 阶段5a：企业模板（`enterprises.html`、`enterprise_form.html`）
- [x] 阶段5b：用户模板（`users.html` 加企业/角色/状态列、`user_form.html` 加选择器；CSS 补充 tag/form-select 样式）
- [x] 阶段5c：导航条（base.html 根据角色显示企业/用户管理）
- [x] 阶段6：蓝图注册（`app/routes/__init__.py`）
- [x] 阶段7：文档更新（DATABASE.md 加 Enterprise 表、User 角色字段；AGENTS.MD 加 10.1 多租户与权限章节）
- [x] 阶段8：部署验证（scp + ssh 重启 + 日志确认迁移；已确认 app/scheduler 运行，`/login` 返回 200，`/users`、`/enterprises` 未登录返回 302，DATABASE/AGENTS/API 文档已同步）

---

*本文件作为多租户升级的实施指南和进度跟踪，实施完成后可归档至 `docs/` 或删除。*
