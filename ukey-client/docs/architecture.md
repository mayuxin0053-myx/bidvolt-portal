# 弈举投标助手本机下载与送标接口

## v1.1.3 与官网协作

官网沿用本机环回接口。下列接口也接受在路径前加 `/api` 的同名请求。接口的来源校验、桥接请求头和本机文件访问限制保持一致。

| 请求 | 输入和响应 |
| --- | --- |
| `GET /status` | 运行版本和 `capabilities`，含 `multi_lot_download`、`multi_lot_send_bid`、`send_bid_dedupe_hint`、`portal_credit_code`。默认响应仅含脱敏 `credit_code_masked`，不含完整信用代码。 |
| `GET /portal/credit-code` | 仅限受信官网 Origin 且携带 `X-BidVolt-Bridge: 1`，响应带 `Cache-Control: no-store`。对本地配置信用代码做去空白转大写及 18 位 GB 32100 校验，合法时返回完整 `credit_code` 及企业身份快照，不合法或未配置时返回 `null`。 |
| `POST /tasks` | 单分标沿用项目编号、分标名和可选标包信息。联合下载提交 `lots` 数组，每项包含 `lot_code`、非空 `lot_name` 及可选的 `lot_id`、`package_count` 和 `packages`。按规范化编号与名称保序去重。 |
| `GET /tasks`、`GET /tasks/{id}` | 同一任务返回 `lots`、`archives`、进度和错误摘要。原包摘要含分标归属、原件 SHA-256 和内容指纹，助手内部用归档目录与 `stored_filename` 解析原件。 |
| `POST /workbench/send-bid` | 单条任务可用 `local_task_id`。跨任务传入 `source_task_ids` 和完整的 `archive_ids`，也可由原包标识反查来源。官网附上 `notice_id` 与所选 `lots` 用于交叉核验。返回 `job_id`、`status`、`reused`，复用时另有 `reuse_reason`，取值为 `in_progress` 或 `already_submitted`。 |
| `GET /workbench/send-bid/{id}` | 查询上传进度、项目标识和工作台直达路径。 |

## 任务生命周期

1. `LocalDownloadManager.enqueue_task` 在入队前校验参数。单分标保留独立登录，联合下载由 `task_runner.run_local_downloads` 通过一个持久会话串行拉取，每个分标单独落盘，最终关闭会话。
2. 国网的一份外层压缩包可能包含多个分包。助手用国网实际下载分包数核对已知的预期数量，另行验证原包文件。任一分标失败则整组失败，不提交部分归档。全部成功后原子保存每个原件，再从临时副本递归解压。
3. `verify_archives_for_send` 从本机索引核对任务完成状态、同公告归属、分标集合、原件路径及 SHA-256。任一原包缺失、过期、篡改或联合来源不完整均阻断送标。
4. 项目键使用公告标识、规范化分标集合及排序去重的内容指纹。指纹按 ZIP 内归一化成员路径和成员内容摘要计算，忽略打包顺序与外层时间戳。非 ZIP、损坏、加密或超限的压缩包沿用原件 SHA-256。默认上限为 512 MiB 文件及成员总量、1 万个条目和 8 MiB 中央目录。旧索引在核验原件后补算指纹。
5. 所有原包使用各自的上传标识，统一提交同一个写标项目后触发一次解析。复用已提交任务前重新核对工作台项目，删除后允许重建。建项和解析共享项目键，上传完成接口保留 300 秒超时，上传与解析共用一次 404 恢复机会。
