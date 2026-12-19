-- 国网投标智能 Copilot 数据库 DDL
-- 覆盖 app/models.py 中的全部模型表（共 17 张）
-- 适用数据库：MySQL 8.0+
-- 表和字段均包含 COMMENT 备注。执行顺序已按外键依赖排列。

SET NAMES utf8mb4;

-- 1. 企业（租户）：enterprise
CREATE TABLE IF NOT EXISTS `enterprise` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '企业ID',
	credit_code VARCHAR(30) NOT NULL COMMENT '统一社会信用代码（主业务键）',
	name VARCHAR(200) NOT NULL COMMENT '企业全称',
	short_name VARCHAR(100) COMMENT '简称',
	contact VARCHAR(50) COMMENT '联系人',
	phone VARCHAR(30) COMMENT '联系电话',
	email VARCHAR(120) COMMENT '邮箱',
	address VARCHAR(300) COMMENT '地址',
	status VARCHAR(20) NOT NULL COMMENT 'active / disabled',
	remark TEXT COMMENT '备注',
	created_at DATETIME COMMENT '创建时间',
	updated_at DATETIME COMMENT '更新时间',
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='企业（租户）';
CREATE UNIQUE INDEX ix_enterprise_credit_code ON enterprise (credit_code);

-- 2. 用户：user
CREATE TABLE IF NOT EXISTS `user` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '用户ID',
	username VARCHAR(100) NOT NULL COMMENT '用户名（登录用）',
	name VARCHAR(80) COMMENT '真实姓名',
	email VARCHAR(120) NOT NULL COMMENT '邮箱地址',
	password_hash VARCHAR(256) COMMENT '密码哈希值（使用 werkzeug.security）',
	enterprise_id INTEGER COMMENT '所属企业（super_admin 为 NULL）',
	`role` VARCHAR(30) NOT NULL COMMENT 'super_admin / enterprise_admin / member',
	status VARCHAR(20) NOT NULL COMMENT 'active / disabled',
	created_at DATETIME COMMENT '创建时间',
	PRIMARY KEY (id), 
	UNIQUE (username), 
	UNIQUE (email), 
	FOREIGN KEY(enterprise_id) REFERENCES enterprise (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户';
CREATE INDEX ix_user_enterprise_id ON `user` (enterprise_id);

-- 3. 预留帖子：post
CREATE TABLE IF NOT EXISTS `post` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '文章ID',
	title VARCHAR(200) NOT NULL COMMENT '标题',
	content TEXT NOT NULL COMMENT '内容',
	created_at DATETIME COMMENT '创建时间',
	user_id INTEGER NOT NULL COMMENT '作者ID',
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES `user` (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='预留帖子';

-- 4. 公告抓取检查点：scrape_state
CREATE TABLE IF NOT EXISTS `scrape_state` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '检查点ID',
	job_name VARCHAR(50) NOT NULL COMMENT '任务名称',
	last_completed_at DATETIME NOT NULL COMMENT '最近成功完成时间（UTC）',
	created_at DATETIME COMMENT '创建时间',
	updated_at DATETIME COMMENT '更新时间',
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='公告抓取检查点';
CREATE UNIQUE INDEX ix_scrape_state_job_name ON scrape_state (job_name);

-- 5. 解压任务：unzip_task
CREATE TABLE IF NOT EXISTS `unzip_task` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '任务ID',
	original_filename VARCHAR(500) NOT NULL COMMENT '原始文件名',
	archive_name VARCHAR(500) COMMENT '存储文件名（带时间戳）',
	archive_size BIGINT COMMENT '压缩包大小（字节）',
	file_count INTEGER COMMENT '解压后文件数量',
	status VARCHAR(20) COMMENT '任务状态：processing/completed/failed',
	extract_folder VARCHAR(500) COMMENT '解压输出目录路径',
	upload_time DATETIME COMMENT '上传时间',
	complete_time DATETIME COMMENT '完成时间',
	error_msg TEXT COMMENT '错误信息（失败时）',
	user_id INTEGER COMMENT '操作用户ID',
	enterprise_id INTEGER COMMENT '所属企业ID（多租户隔离）',
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES `user` (id), 
	FOREIGN KEY(enterprise_id) REFERENCES enterprise (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='解压任务';
CREATE INDEX ix_unzip_task_enterprise_id ON unzip_task (enterprise_id);

-- 6. 公告主表（/notices 页面查询此表）：notice
CREATE TABLE IF NOT EXISTS `notice` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '内部ID',
	notice_id BIGINT NOT NULL COMMENT '公告ID（ECP平台原始ID）',
	project_code VARCHAR(100) COMMENT '项目编号',
	project_name VARCHAR(500) COMMENT '项目名称',
	notice_type INTEGER COMMENT '公告类型（代码）',
	notice_type_name VARCHAR(50) COMMENT '公告类型名称',
	doc_type VARCHAR(30) COMMENT '文档类型',
	project_status INTEGER COMMENT '项目状态',
	purchase_type VARCHAR(50) COMMENT '采购类型（物资/服务/工程）',
	project_intro TEXT COMMENT '项目简介',
	bid_org VARCHAR(200) COMMENT '招标机构',
	bid_agent VARCHAR(200) COMMENT '招标代理',
	bid_agent_addr VARCHAR(300) COMMENT '招标代理地址',
	publish_org_name VARCHAR(200) COMMENT '发布机构名称',
	publish_time DATETIME COMMENT '发布时间',
	bid_doc_sell_start DATETIME COMMENT '招标文件售卖开始时间',
	bid_doc_sell_end DATETIME COMMENT '招标文件售卖结束时间',
	open_bid_time DATETIME COMMENT '开标时间',
	open_bid_addr VARCHAR(300) COMMENT '开标地址',
	change_content TEXT COMMENT '变更内容',
	win_content TEXT COMMENT '中标内容',
	contact VARCHAR(100) COMMENT '联系人',
	tel VARCHAR(50) COMMENT '联系电话',
	email VARCHAR(120) COMMENT '联系邮箱',
	file_path VARCHAR(500) COMMENT '文件存储路径',
	impl_mode INTEGER COMMENT '实施模式',
	pay_mode_name VARCHAR(50) COMMENT '支付方式名称',
	org_id BIGINT COMMENT '机构ID',
	first_page_doc_id BIGINT COMMENT '首页文档ID',
	first_page_menu_id BIGINT COMMENT '首页菜单ID',
	online_bid_notice_id BIGINT COMMENT '在线投标公告ID（downLoadBid 参数）',
	created_at DATETIME COMMENT '创建时间',
	updated_at DATETIME COMMENT '更新时间',
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='公告主表（/notices 页面查询此表）';
CREATE UNIQUE INDEX ix_notice_notice_id ON notice (notice_id);
CREATE INDEX ix_notice_publish_time ON notice (publish_time);

-- 7. 公告分标：notice_lot
CREATE TABLE IF NOT EXISTS `notice_lot` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '分标ID',
	notice_id INTEGER NOT NULL COMMENT '公告ID',
	lot_code VARCHAR(100) COMMENT '分标编号（如 0526AA-1407000-9999）',
	lot_name VARCHAR(300) COMMENT '分标名称（Sheet名，如"金具"）',
	package_count INTEGER COMMENT '包数量',
	item_count INTEGER COMMENT '物资行数',
	material_categories TEXT COMMENT '物资类别汇总（JSON 数组）',
	voltage_levels VARCHAR(300) COMMENT '涉及电压等级',
	bidder_type TEXT COMMENT '投标人类型（如"A仅接受制造商"）。可能含长文本故用 Text',
	other_requirements TEXT COMMENT '其它资质要求（JSON）',
	created_at DATETIME COMMENT '创建时间',
	PRIMARY KEY (id), 
	FOREIGN KEY(notice_id) REFERENCES notice (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='公告分标';
CREATE INDEX ix_notice_lot_notice_id ON notice_lot (notice_id);

-- 8. 分标包：notice_lot_package
CREATE TABLE IF NOT EXISTS `notice_lot_package` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '包ID',
	lot_id INTEGER NOT NULL COMMENT '分标ID',
	package_name VARCHAR(200) COMMENT '包名称（如"包1"、"包2"）',
	sub_package_code VARCHAR(100) COMMENT '分包编号（如 SX100）',
	item_count INTEGER COMMENT '物资行数',
	project_units TEXT COMMENT '项目/需求单位（JSON 数组）',
	delivery_start VARCHAR(20) COMMENT '最早交货日期',
	delivery_end VARCHAR(20) COMMENT '最晚交货日期',
	created_at DATETIME COMMENT '创建时间',
	PRIMARY KEY (id), 
	FOREIGN KEY(lot_id) REFERENCES notice_lot (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='分标包';
CREATE INDEX ix_notice_lot_package_lot_id ON notice_lot_package (lot_id);

-- 9. 标书下载任务：bid_download_task
CREATE TABLE IF NOT EXISTS `bid_download_task` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '任务ID',
	notice_id INTEGER NOT NULL COMMENT '公告ID',
	lot_id INTEGER COMMENT '分标ID',
	project_code VARCHAR(100) NOT NULL COMMENT '项目编号（关键字段）',
	project_name VARCHAR(500) COMMENT '项目名称',
	lot_code VARCHAR(100) COMMENT '分标编号',
	lot_name VARCHAR(300) COMMENT '分标名称',
	package_name VARCHAR(500) NOT NULL COMMENT '分包名称（关键字段）',
	notice_type_name VARCHAR(50) COMMENT '公告类型名称',
	status VARCHAR(20) COMMENT '任务状态：pending/processing/completed/failed',
	request_time DATETIME COMMENT '请求时间',
	callback_time DATETIME COMMENT '回调时间',
	complete_time DATETIME COMMENT '完成时间',
	zip_filename VARCHAR(500) COMMENT 'ZIP 文件原始名称',
	zip_path VARCHAR(500) COMMENT 'ZIP 文件存储路径',
	zip_size BIGINT COMMENT 'ZIP 文件大小（字节）',
	error_msg TEXT COMMENT '错误信息',
	user_id INTEGER COMMENT '操作用户ID',
	enterprise_id INTEGER COMMENT '所属企业ID（多租户隔离）',
	unzip_task_id INTEGER COMMENT '下载完成后自动创建的解压任务ID（便于跳转解压详情）',
	PRIMARY KEY (id), 
	FOREIGN KEY(notice_id) REFERENCES notice (id), 
	FOREIGN KEY(lot_id) REFERENCES notice_lot (id), 
	FOREIGN KEY(user_id) REFERENCES `user` (id), 
	FOREIGN KEY(enterprise_id) REFERENCES enterprise (id), 
	FOREIGN KEY(unzip_task_id) REFERENCES unzip_task (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='标书下载任务';
CREATE INDEX ix_bid_download_task_enterprise_id ON bid_download_task (enterprise_id);
CREATE INDEX ix_bid_download_task_lot_id ON bid_download_task (lot_id);
CREATE INDEX ix_bid_download_task_notice_id ON bid_download_task (notice_id);
CREATE INDEX ix_bid_download_task_project_code ON bid_download_task (project_code);
CREATE INDEX ix_bid_download_task_request_time ON bid_download_task (request_time);
CREATE INDEX ix_bid_download_task_status ON bid_download_task (status);
CREATE INDEX ix_bid_download_task_unzip_task_id ON bid_download_task (unzip_task_id);

-- 10. 公告程序化扫描缓存：notice_scan_cache
CREATE TABLE IF NOT EXISTS `notice_scan_cache` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '缓存ID',
	notice_id INTEGER NOT NULL COMMENT '公告ID',
	announcement_type VARCHAR(10) COMMENT '公告类型："招标" / "采购"',
	bid_deadline VARCHAR(50) COMMENT '投标/应答截止时间',
	general_qual_type VARCHAR(20) COMMENT '通用资格类型："通用N条"',
	general_qual_text TEXT COMMENT '通用资格要求完整段落（用于与模板对比）',
	general_qual_diff TEXT COMMENT '与模板的差异（JSON），null=无差异',
	agent_policy VARCHAR(100) COMMENT '代理商政策："不接受"/"接受"/"见专用资格"',
	agent_policy_text TEXT COMMENT '代理商政策原文段落',
	has_attachment_xlsx BOOL COMMENT '是否有附件 xlsx',
	attachment_xlsx_content LONGTEXT COMMENT '附件 xlsx 内容（JSON），最大 4GB',
	chapter1_text MEDIUMTEXT COMMENT '第1~3章原文，最大 16MB',
	appendix_text MEDIUMTEXT COMMENT 'docx 附表文本，最大 16MB',
	files_json LONGTEXT COMMENT '公告文件清单缓存（list_zip_entries 展开结果 JSON，最大 4GB）',
	files_sig VARCHAR(64) COMMENT '`file_path` 下顶层文件 `name:size:mtime` 的 md5，与当前目录不一致时重算 files_json',
	scan_time DATETIME COMMENT '扫描时间',
	scan_status VARCHAR(20) COMMENT '扫描状态：pending/done/error',
	error_msg TEXT COMMENT '错误信息（失败时）',
	lot_count INTEGER COMMENT '扫描到的分标数',
	PRIMARY KEY (id), 
	FOREIGN KEY(notice_id) REFERENCES notice (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='公告程序化扫描缓存';
CREATE UNIQUE INDEX ix_notice_scan_cache_notice_id ON notice_scan_cache (notice_id);

-- 11. 分标资质要求（LLM 分析结果）：bid_requirement
CREATE TABLE IF NOT EXISTS `bid_requirement` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '资质要求ID',
	notice_id INTEGER NOT NULL COMMENT '公告ID',
	lot_code VARCHAR(100) COMMENT '分标编号',
	material_name VARCHAR(500) COMMENT '物资名称',
	contract_package VARCHAR(100) COMMENT '合同包/分包名称',
	bidder_type VARCHAR(100) COMMENT '允许投标人类别：制造商/代理商/集货商',
	bidder_requirement TEXT COMMENT '投标人要求',
	performance_requirement TEXT COMMENT '销售业绩/合同业绩',
	license_requirement TEXT COMMENT '生产许可证/入网许可证',
	equipment_requirement TEXT COMMENT '设备要求（已废弃，保留向后兼容）',
	test_report_requirement TEXT COMMENT '型式试验报告/检测报告',
	qualification_requirement TEXT COMMENT '3C认证、ISO等资质',
	other_requirement TEXT COMMENT '其他要求',
	created_at DATETIME COMMENT '创建时间',
	PRIMARY KEY (id), 
	FOREIGN KEY(notice_id) REFERENCES notice (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='分标资质要求（LLM 分析结果）';
CREATE INDEX ix_bid_requirement_notice_id ON bid_requirement (notice_id);

-- 12. 公告 LLM 分析任务：notice_analyze_task
CREATE TABLE IF NOT EXISTS `notice_analyze_task` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '任务ID',
	notice_id INTEGER NOT NULL COMMENT '公告ID',
	status VARCHAR(20) COMMENT 'processing / done / error',
	current_step VARCHAR(200) COMMENT '当前阶段描述（供前端显示）',
	progress_pct INTEGER COMMENT '0–100',
	saved BOOL COMMENT '是否已自动保存到 BidRequirement（首次分析）',
	result_json MEDIUMTEXT COMMENT '分析结果 JSON；`saved=False` 时缓存供前端对比',
	error_msg TEXT COMMENT '失败信息',
	retry_count INTEGER COMMENT '连续失败重试次数，`>=3` 时调度器跳过自动分析',
	total_prompt_tokens INTEGER COMMENT '累计 prompt token',
	total_completion_tokens INTEGER COMMENT '累计 completion token',
	total_llm_calls INTEGER COMMENT 'LLM 调用次数',
	estimated_cost FLOAT COMMENT '预估费用（元）',
	started_at DATETIME COMMENT '开始时间',
	finished_at DATETIME COMMENT '完成时间',
	user_id INTEGER COMMENT '发起人',
	PRIMARY KEY (id), 
	FOREIGN KEY(notice_id) REFERENCES notice (id), 
	FOREIGN KEY(user_id) REFERENCES `user` (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='公告 LLM 分析任务';
CREATE UNIQUE INDEX ix_notice_analyze_task_notice_id ON notice_analyze_task (notice_id);
CREATE INDEX ix_notice_analyze_task_status ON notice_analyze_task (status);

-- 13. 客户端版本：client_version
CREATE TABLE IF NOT EXISTS `client_version` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '版本ID',
	version VARCHAR(20) NOT NULL COMMENT '版本号（如 `1.0.3`）',
	file_path VARCHAR(500) COMMENT '服务器内存储路径',
	file_size BIGINT COMMENT '安装包字节数',
	file_hash VARCHAR(64) COMMENT 'SHA-256 哈希',
	release_notes TEXT COMMENT '发布说明',
	is_mandatory BOOL COMMENT '是否强制更新',
	is_published BOOL COMMENT '是否已发布（未发布版本客户端看不到）',
	created_at DATETIME COMMENT '上传时间',
	published_at DATETIME COMMENT '发布时间',
	PRIMARY KEY (id), 
	UNIQUE (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='客户端版本';

-- 14. 招标文件深度解析任务：parse_task
CREATE TABLE IF NOT EXISTS `parse_task` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键 ID',
	filename VARCHAR(500) NOT NULL COMMENT '存储文件名（UUID 或沿用 UnzipTask.archive_name）',
	original_name VARCHAR(500) NOT NULL COMMENT '原始文件名',
	file_size BIGINT COMMENT '字节数',
	file_type VARCHAR(10) COMMENT 'pdf/docx/zip/rar/7z/...',
	status VARCHAR(20) COMMENT 'pending / extracting / parsing / analyzing / done / error',
	total_pages INTEGER COMMENT '总页数',
	current_step VARCHAR(200) COMMENT '当前阶段描述（供前端显示）',
	progress_pct INTEGER COMMENT '0–100',
	error_msg TEXT COMMENT '失败信息',
	total_prompt_tokens INTEGER COMMENT '累计 prompt token',
	total_completion_tokens INTEGER COMMENT '累计 completion token',
	total_llm_calls INTEGER COMMENT 'LLM 调用次数',
	estimated_cost FLOAT COMMENT '预估费用（元，基于 `[llm]` 价格字段）',
	source_unzip_task_id INTEGER COMMENT '弱关联：从解压任务发起时填充；删除 UnzipTask 不级联删除本表',
	user_id INTEGER COMMENT '发起人',
	enterprise_id INTEGER COMMENT '租户隔离',
	created_at DATETIME COMMENT '创建时间',
	finished_at DATETIME COMMENT '完成时间',
	PRIMARY KEY (id), 
	FOREIGN KEY(source_unzip_task_id) REFERENCES unzip_task (id), 
	FOREIGN KEY(user_id) REFERENCES `user` (id), 
	FOREIGN KEY(enterprise_id) REFERENCES enterprise (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='招标文件深度解析任务';
CREATE INDEX ix_parse_task_enterprise_id ON parse_task (enterprise_id);
CREATE INDEX ix_parse_task_source_unzip_task_id ON parse_task (source_unzip_task_id);

-- 15. 解析任务文档：task_document
CREATE TABLE IF NOT EXISTS `task_document` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键 ID',
	task_id INTEGER NOT NULL COMMENT '父任务',
	doc_name VARCHAR(500) NOT NULL COMMENT '文档名',
	doc_path VARCHAR(1000) NOT NULL COMMENT '解压后绝对路径',
	doc_type VARCHAR(10) COMMENT 'pdf/docx/pptx/xlsx/wps/...',
	file_size BIGINT COMMENT '字节数',
	parse_status VARCHAR(20) COMMENT 'pending/parsing/done/error',
	page_count INTEGER COMMENT '页数',
	error_msg TEXT COMMENT '单文档解析失败信息',
	created_at DATETIME COMMENT '时间',
	PRIMARY KEY (id), 
	FOREIGN KEY(task_id) REFERENCES parse_task (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='解析任务文档';
CREATE INDEX ix_task_document_task_id ON task_document (task_id);

-- 16. 文档章节：document_chapter
CREATE TABLE IF NOT EXISTS `document_chapter` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键 ID',
	task_id INTEGER NOT NULL COMMENT '父任务',
	doc_id INTEGER COMMENT '所属文档',
	chapter_name VARCHAR(300) NOT NULL COMMENT '章节名',
	sequence INTEGER COMMENT '全局顺序号',
	start_page INTEGER COMMENT '起始页（溯源用）',
	end_page INTEGER COMMENT '结束页',
	content MEDIUMTEXT COMMENT '章节正文 Markdown（MySQL 下 MEDIUMTEXT，最长 16MB）',
	token_count INTEGER COMMENT '估算 token 数',
	PRIMARY KEY (id), 
	FOREIGN KEY(task_id) REFERENCES parse_task (id), 
	FOREIGN KEY(doc_id) REFERENCES task_document (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='文档章节';
CREATE INDEX ix_document_chapter_doc_id ON document_chapter (doc_id);
CREATE INDEX ix_document_chapter_task_id ON document_chapter (task_id);

-- 17. 七维度解析结果：parse_result
CREATE TABLE IF NOT EXISTS `parse_result` (
	id INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键 ID',
	task_id INTEGER NOT NULL COMMENT '父任务',
	dimension VARCHAR(30) NOT NULL COMMENT 'basic_info / eligibility / scoring / bid_format / invalid_bid / checklist / contract_risk',
	result_json MEDIUMTEXT COMMENT '维度结果 JSON（中文字段名，MySQL MEDIUMTEXT 16MB）',
	source_pages VARCHAR(200) COMMENT '溯源页码 "3,5-8,12"',
	source_doc VARCHAR(500) COMMENT '来源文档名（多个用 `, ` 分隔）',
	prompt_tokens INTEGER COMMENT '本维度消耗',
	completion_tokens INTEGER COMMENT 'completion_tokens 字段',
	llm_calls INTEGER COMMENT '本维度 LLM 调用次数（Map-Reduce 可能多次）',
	created_at DATETIME COMMENT '时间',
	PRIMARY KEY (id), 
	FOREIGN KEY(task_id) REFERENCES parse_task (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='七维度解析结果';
CREATE INDEX ix_parse_result_task_id ON parse_result (task_id);
