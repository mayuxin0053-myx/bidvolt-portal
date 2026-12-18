# BidVolt 公网官网与招采公告中心（bidvolt-portal）

BidVolt 商业化三仓体系中的 **对外门户与共享公告仓库**，部署于公司公网云服务器，与客户现场一体机（`bidvolt-v3`）、云端运营平台（`bidvolt-ops`）以及客户 Windows 办公电脑上的国网 UKey 下载助手（`bidbot`）解耦协作。

---

## 一、仓库目录结构

```text
bidvolt-portal/
├── .env.example                    # 统一环境变量模板（端口、目标工作台 URL、bidvolt-ops 预留项）
├── .gitignore                      # 严格排除密钥、config.toml、数据库、压缩包、构建与日志产物
├── README.md                       # 本说明文档
├── docs/
│   └── 前后端字段对齐与联调验收报告-20261218.md   # 通俗中文验收与对齐报告
├── frontend/                       # Vite + React + TypeScript 官网前端（6 大页面 + 弹窗/抽屉）
│   ├── public/assets/              # 官网品牌标、工作站展示图、产品流程实景图与客服二维码
│   └── src/
│       ├── types/api.ts            # 严格对齐后端既有模型的 TypeScript 字段定义
│       ├── api/                    # HTTP 封装、门户 API 与本机 UTCDaemon 安全预检
│       ├── components/             # 顶栏导航、登录弹窗、UKey 下载派单弹窗、一键投标交接弹窗等
│       ├── pages/                  # 首页 / 产品介绍 / 标讯大厅 / 公告详情 / 下载与解压 / 产品支持 / 弈举工作台
│       └── styles/portal.css       # 官网主样式表（青绿主色 #0F766E，结构清晰便于改 UI）
├── backend/                        # 原 bid-copilot Flask 后端（既有表结构、字段、契约 100% 保留）
│   ├── app/
│   │   ├── models.py               # 既有全部数据模型（零字段改动）
│   │   ├── routes/                 # 既有路由 + 仅新增只读/会话适配蓝图 portal_api.py
│   │   └── ...
│   ├── scraper/                    # 国网 ECP 2.0 公告抓取与定时调度
│   ├── scripts/seed_demo_data.py   # 一键写入本地联调示范公告与示范企业账号（幂等）
│   ├── tests/
│   │   ├── test_backend_contracts.py  # 后端字段与接口契约保护自动化测试
│   │   └── mock_bidbot_e2e.py         # 无实物 UKey 时的独立联调 Mock 脚本
│   └── config.example.toml         # 脱敏配置模板（本地运行请复制为 backend/config.toml）
└── ukey-client/                    # 国网 UKey 桌面下载助手（bidbot v1.0.4 原协议源码与打包脚本）
```

---

## 二、快速本地启动（前后端联调）

> 前置环境：Python 3.10+、Node.js 20+（推荐 22/24）。

### 1. 拉取代码并准备配置
```powershell
git pull origin dev
# 如需自定义目标工作台地址或端口，可复制环境变量模板：
copy .env.example .env
copy backend\config.example.toml backend\config.toml
```

### 2. 启动 Flask 后端（默认 `http://127.0.0.1:8080`）
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install flask flask-sqlalchemy flask-login python-dotenv requests openpyxl python-docx olefile lxml pytest

# 初始化本地示范公告与测试账号（幂等，可重复执行）
.\.venv\Scripts\python.exe scripts\seed_demo_data.py

# 启动后端服务
.\.venv\Scripts\python.exe -c "from app import create_app; app = create_app(); app.run(host='127.0.0.1', port=8080, debug=True)"
```

> 示范企业测试账号（仅本地 `seed_demo_data.py` 生成）：
> - 企业管理员：`zhanggong` / `Demo@2026`（所属企业：`云坪电力设备示例有限公司`）
> - 企业成员：`linzhou` / `Demo@2026`

### 3. 启动 React 前端（默认 `http://127.0.0.1:5173`）
新开一个终端窗口：
```powershell
cd frontend
npm install
npm run dev
```
打开浏览器访问 `http://127.0.0.1:5173` 即可预览完整官网。Vite 已配置代理，所有 `/api/*`、`/notices/file/*`、`/login` 请求会自动转发到 `http://127.0.0.1:8080`，无跨域困扰。

---

## 三、王倩二改前端 UI 与提 PR 指引

1. **改样式与配色**：直接编辑 `frontend/src/styles/portal.css`（顶部 `:root` 集中定义了主题色、字号、圆角、阴影变量）。
2. **改页面布局与文案**：按页面对应编辑 `frontend/src/pages/` 下的 TSX 文件：
   - 首页：`HomePage.tsx`
   - 产品介绍：`ProductPage.tsx`
   - 标讯大厅：`NoticesPage.tsx`
   - 公告详情：`NoticeDetailPage.tsx`
   - 下载与解压：`DownloadExtractPage.tsx`
   - 产品支持：`SupportPage.tsx`
   - 弈举工作台：`WorkbenchPage.tsx`
3. **改图片素材**：替换 `frontend/public/assets/` 下的同名图片即可生效。
4. **注意不要随意改字段名**：`frontend/src/types/api.ts` 中的字段名均严格对齐后端既有接口，只改展示文案和布局即可，切勿改 API 字段键名。
5. **提交前自检与提 PR**：
   ```powershell
   cd frontend
   npm run build        # 确认 TypeScript 类型检查与打包零报错
   ```
   然后基于 `dev` 拉取自己的特性分支提交并向 `dev` 发起 Pull Request：
   ```powershell
   git checkout -b feat/ui-polish
   git add frontend/
   git commit -m "style(portal): optimize homepage and notice hall UI"
   git push -u origin feat/ui-polish
   ```

---

## 四、自动化测试与无实物 UKey 联调

```powershell
# 1. 运行后端契约与协议自动化测试（隔离临时库，不污染本地数据）
cd backend
.\.venv\Scripts\python.exe -m pytest -v tests/test_backend_contracts.py

# 2. 在前后端均已本地启动时，运行独立 Mock UTCDaemon + Mock bidbot 全链路联调脚本
.\.venv\Scripts\python.exe tests/mock_bidbot_e2e.py --portal-url http://127.0.0.1:5173
```

---

## 五、协作与安全红线
- 默认开发分支为 `dev`，稳定发布分支为 `main`；功能开发请从 `dev` 拉出分支并提 Pull Request 合并。
- **后端字段红线**：既有数据库模型、接口路径、请求参数、响应 JSON 结构、状态枚举严禁随意改名或破坏原契约。
- **严禁将任何密钥、密码、API Key、`config.toml`、`.env`、客户私有 UKey 信息、原始压缩包或本地数据库文件提交进 Git**。
- 跨仓接口协议（`bidvolt-ops` 统一账号、盒子跨实例投递回执）以总架构定稿规范为准。
