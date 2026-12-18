"""数据模型"""

from datetime import datetime

from flask_login import UserMixin
from app.utils.time_helpers import fmt_cn
from werkzeug.security import generate_password_hash, check_password_hash

from app import db


# 角色常量
ROLE_SUPER_ADMIN = 'super_admin'        # 系统管理员（enterprise_id 为 NULL）
ROLE_ENTERPRISE_ADMIN = 'enterprise_admin'  # 企业管理员
ROLE_MEMBER = 'member'                  # 普通用户

STATUS_ACTIVE = 'active'
STATUS_DISABLED = 'disabled'
STATUS_DELETED = 'deleted'


class Enterprise(db.Model):
    """企业（租户）模型

    credit_code（统一社会信用代码，18 位）为业务主键。
    所有非 super_admin 用户必须归属于某个企业。
    """
    id = db.Column(db.Integer, primary_key=True)
    credit_code = db.Column(db.String(30), unique=True, nullable=False, index=True)
    name = db.Column(db.String(200), nullable=False)
    short_name = db.Column(db.String(100))
    contact = db.Column(db.String(50))
    phone = db.Column(db.String(30))
    email = db.Column(db.String(120))
    address = db.Column(db.String(300))
    status = db.Column(db.String(20), default=STATUS_ACTIVE, nullable=False)
    remark = db.Column(db.Text)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            'id': self.id,
            'credit_code': self.credit_code or '',
            'name': self.name or '',
            'short_name': self.short_name or '',
            'contact': self.contact or '',
            'phone': self.phone or '',
            'email': self.email or '',
            'address': self.address or '',
            'status': self.status or STATUS_ACTIVE,
            'remark': self.remark or '',
            'created_at': fmt_cn(self.created_at, default=''),
        }

    def __repr__(self):
        return f'<Enterprise {self.credit_code} {self.name}>'


class User(UserMixin, db.Model):
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(100), unique=True, nullable=False)
    name = db.Column(db.String(80), nullable=True)
    email = db.Column(db.String(120), unique=True, nullable=False)
    password_hash = db.Column(db.String(256), nullable=True)
    # 多租户字段
    enterprise_id = db.Column(db.Integer, db.ForeignKey('enterprise.id'), nullable=True, index=True)
    role = db.Column(db.String(30), default=ROLE_MEMBER, nullable=False)
    status = db.Column(db.String(20), default=STATUS_ACTIVE, nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    enterprise = db.relationship('Enterprise', backref=db.backref('users', lazy='dynamic'))

    @property
    def display_name(self):
        return self.name or self.username

    @property
    def is_super_admin(self):
        return self.role == ROLE_SUPER_ADMIN

    @property
    def is_enterprise_admin(self):
        return self.role == ROLE_ENTERPRISE_ADMIN

    @property
    def is_admin(self):
        """系统管理员或企业管理员"""
        return self.role in (ROLE_SUPER_ADMIN, ROLE_ENTERPRISE_ADMIN)

    @property
    def is_active(self):
        """Flask-Login 用于判断用户是否可登录"""
        return (self.status or STATUS_ACTIVE) == STATUS_ACTIVE

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)

    def __repr__(self):
        return f'<User {self.username} role={self.role}>'


class Post(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(200), nullable=False)
    content = db.Column(db.Text, nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    user_id = db.Column(db.Integer, db.ForeignKey('user.id'), nullable=False)

    def __repr__(self):
        return f'<Post {self.title}>'


class ScrapeState(db.Model):
    """公告抓取任务检查点。"""
    id = db.Column(db.Integer, primary_key=True)
    job_name = db.Column(db.String(50), unique=True, nullable=False, index=True)
    last_completed_at = db.Column(db.DateTime, nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(
        db.DateTime,
        default=datetime.utcnow,
        onupdate=datetime.utcnow,
    )

    def __repr__(self):
        return f'<ScrapeState {self.job_name} {self.last_completed_at}>'


class UnzipTask(db.Model):
    """解压任务数据模型"""
    id = db.Column(db.Integer, primary_key=True)
    original_filename = db.Column(db.String(500), nullable=False)
    archive_name = db.Column(db.String(500))
    archive_size = db.Column(db.BigInteger)
    file_count = db.Column(db.Integer, default=0)
    status = db.Column(db.String(20), default='processing')
    extract_folder = db.Column(db.String(500))
    upload_time = db.Column(db.DateTime, default=datetime.utcnow)
    complete_time = db.Column(db.DateTime)
    error_msg = db.Column(db.Text)
    user_id = db.Column(db.Integer, db.ForeignKey('user.id'))
    enterprise_id = db.Column(db.Integer, db.ForeignKey('enterprise.id'), index=True)

    def __repr__(self):
        return f'<UnzipTask {self.original_filename}>'


class BidDownloadTask(db.Model):
    """标书下载任务（异步下载 + 回调上传 ZIP）"""
    id = db.Column(db.Integer, primary_key=True)
    notice_id = db.Column(db.Integer, db.ForeignKey('notice.id'), nullable=False, index=True)
    lot_id = db.Column(db.Integer, db.ForeignKey('notice_lot.id'), index=True)
    project_code = db.Column(db.String(100), nullable=False, index=True)
    project_name = db.Column(db.String(500))
    lot_code = db.Column(db.String(100))
    lot_name = db.Column(db.String(300))
    package_name = db.Column(db.String(500), nullable=False)  # 关键字段：分包名称
    notice_type_name = db.Column(db.String(50))
    status = db.Column(db.String(20), default='pending', index=True)  # pending|processing|completed|failed
    request_time = db.Column(db.DateTime, default=datetime.utcnow, index=True)
    callback_time = db.Column(db.DateTime)
    complete_time = db.Column(db.DateTime)
    zip_filename = db.Column(db.String(500))
    zip_path = db.Column(db.String(500))
    zip_size = db.Column(db.BigInteger)
    error_msg = db.Column(db.Text)
    user_id = db.Column(db.Integer, db.ForeignKey('user.id'))
    enterprise_id = db.Column(db.Integer, db.ForeignKey('enterprise.id'), index=True)
    unzip_task_id = db.Column(db.Integer, db.ForeignKey('unzip_task.id'), index=True)

    notice = db.relationship('Notice', backref=db.backref('bid_download_tasks', lazy='dynamic'))
    lot = db.relationship('NoticeLot', backref=db.backref('bid_download_tasks', lazy='dynamic'))
    unzip_task = db.relationship('UnzipTask', backref=db.backref('bid_download_task', uselist=False))

    def to_dict(self):
        # 已完成但无解压任务 → 显示"未解压"
        display_status = self.status or 'pending'
        display_unzip_task_id = self.unzip_task_id
        if display_status == 'completed':
            if not self.unzip_task_id:
                display_status = 'completed_no_unzip'
            elif self.unzip_task is None:
                # 外键还在但行已被删（历史脏数据兜底）
                display_status = 'completed_no_unzip'
                display_unzip_task_id = None

        status_map = {
            'pending': '待下载',
            'processing': '下载中',
            'completed': '已完成',
            'completed_no_unzip': '未解压',
            'partial_success': '部分成功',
            'failed': '失败',
            'not_downloadable': '不可下载',
        }

        return {
            'id': self.id,
            'notice_id': self.notice.notice_id if self.notice else None,
            'project_code': self.project_code or '',
            'project_name': self.project_name or '',
            'lot_code': self.lot_code or '',
            'lot_name': self.lot_name or '',
            'package_name': self.package_name or '',
            'status': display_status,
            'status_text': status_map.get(display_status, display_status),
            'request_time': fmt_cn(self.request_time),
            'complete_time': fmt_cn(self.complete_time),
            'zip_filename': self.zip_filename or '',
            'zip_size': self.zip_size or 0,
            'error_msg': self.error_msg or '',
            'unzip_task_id': display_unzip_task_id,
            'package_count': self.lot.package_count if self.lot else 0,
        }


class Notice(db.Model):
    """采购/招标公告数据模型"""
    id = db.Column(db.Integer, primary_key=True)
    notice_id = db.Column(db.BigInteger, unique=True, nullable=False, index=True)
    project_code = db.Column(db.String(100))
    project_name = db.Column(db.String(500))
    notice_type = db.Column(db.Integer)
    notice_type_name = db.Column(db.String(50))
    doc_type = db.Column(db.String(30))
    project_status = db.Column(db.Integer)
    purchase_type = db.Column(db.String(50))
    project_intro = db.Column(db.Text)
    bid_org = db.Column(db.String(200))
    bid_agent = db.Column(db.String(200))
    bid_agent_addr = db.Column(db.String(300))
    publish_org_name = db.Column(db.String(200))
    publish_time = db.Column(db.DateTime, index=True)
    bid_doc_sell_start = db.Column(db.DateTime)
    bid_doc_sell_end = db.Column(db.DateTime)
    open_bid_time = db.Column(db.DateTime)
    open_bid_addr = db.Column(db.String(300))
    change_content = db.Column(db.Text)
    win_content = db.Column(db.Text)
    contact = db.Column(db.String(100))
    tel = db.Column(db.String(50))
    email = db.Column(db.String(120))
    file_path = db.Column(db.String(500))
    impl_mode = db.Column(db.Integer)
    pay_mode_name = db.Column(db.String(50))
    org_id = db.Column(db.BigInteger)
    first_page_doc_id = db.Column(db.BigInteger)
    first_page_menu_id = db.Column(db.BigInteger)
    online_bid_notice_id = db.Column(db.BigInteger)  # ONLINE_BID_NOTICE_ID，downLoadBid 的 noticeId 参数
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def __repr__(self):
        return f'<Notice {self.project_code} - {self.notice_type_name}>'


class NoticeLot(db.Model):
    """分标信息（从 xlsx 货物清单程序化提取）"""
    id = db.Column(db.Integer, primary_key=True)
    notice_id = db.Column(db.Integer, db.ForeignKey('notice.id'), nullable=False, index=True)
    lot_code = db.Column(db.String(100))          # 分标编号 如 0526AA-1407000-9999
    lot_name = db.Column(db.String(300))           # Sheet名 如 "金具"、"005-物资配件"
    package_count = db.Column(db.Integer)           # 包数量
    item_count = db.Column(db.Integer)              # 物资行数
    material_categories = db.Column(db.Text)        # 物资类别汇总 (JSON 数组)
    voltage_levels = db.Column(db.String(300))      # 涉及电压等级
    bidder_type = db.Column(db.Text)                 # 投标人类型（可能含长文本）
    other_requirements = db.Column(db.Text)           # 其它资质要求 (JSON)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    notice = db.relationship('Notice', backref=db.backref('lots', lazy='dynamic'))

    def to_dict(self):
        import json
        return {
            'id': self.id,
            'lot_code': self.lot_code or '',
            'lot_name': self.lot_name or '',
            'package_count': self.package_count or 0,
            'item_count': self.item_count or 0,
            'material_categories': json.loads(self.material_categories) if self.material_categories else [],
            'voltage_levels': self.voltage_levels or '',
            'bidder_type': self.bidder_type or '',
            'other_requirements': json.loads(self.other_requirements) if self.other_requirements else {},
        }


class NoticeLotPackage(db.Model):
    """包信息（从 xlsx 按包名称聚合提取）"""
    id = db.Column(db.Integer, primary_key=True)
    lot_id = db.Column(db.Integer, db.ForeignKey('notice_lot.id'), nullable=False, index=True)
    package_name = db.Column(db.String(200))        # 包1、包2...
    sub_package_code = db.Column(db.String(100))    # 分包编号 如 SX100
    item_count = db.Column(db.Integer)              # 物资行数
    project_units = db.Column(db.Text)              # 项目/需求单位 (JSON 数组)
    delivery_start = db.Column(db.String(20))       # 最早交货日期
    delivery_end = db.Column(db.String(20))         # 最晚交货日期
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    lot = db.relationship('NoticeLot', backref=db.backref('packages', lazy='dynamic'))

    def to_dict(self):
        import json
        return {
            'id': self.id,
            'package_name': self.package_name or '',
            'sub_package_code': self.sub_package_code or '',
            'item_count': self.item_count or 0,
            'project_units': json.loads(self.project_units) if self.project_units else [],
            'delivery_start': self.delivery_start or '',
            'delivery_end': self.delivery_end or '',
        }


class NoticeScanCache(db.Model):
    """公告扫描缓存（避免重复解析 ZIP/docx）"""
    id = db.Column(db.Integer, primary_key=True)
    notice_id = db.Column(db.Integer, db.ForeignKey('notice.id'), nullable=False, unique=True, index=True)
    announcement_type = db.Column(db.String(10))    # "招标" | "采购"
    bid_deadline = db.Column(db.String(50))         # 投标/应答截止时间
    general_qual_type = db.Column(db.String(20))    # "通用N条"
    general_qual_text = db.Column(db.Text)          # 通用资格要求完整段落
    general_qual_diff = db.Column(db.Text)          # 与模板的差异 (JSON), null=无差异
    agent_policy = db.Column(db.String(100))        # 代理商政策: "不接受"/"接受"/"见专用资格"
    agent_policy_text = db.Column(db.Text)          # 代理商政策原文段落
    has_attachment_xlsx = db.Column(db.Boolean, default=False)
    attachment_xlsx_content = db.Column(db.Text(length=4294967295))  # 附件 xlsx 内容 (JSON)，LONGTEXT
    chapter1_text = db.Column(db.Text(length=16777215))            # 第1~3章原文，MEDIUMTEXT
    appendix_text = db.Column(db.Text(length=16777215))            # docx 附表文本，MEDIUMTEXT
    # 文件清单缓存（/api/notices/<id>/files 加速）
    files_json = db.Column(db.Text(length=4294967295))             # list_zip_entries 结果 JSON，LONGTEXT
    files_sig = db.Column(db.String(64))                           # file_path 下顶层文件签名（name:size:mtime 的 md5）
    scan_time = db.Column(db.DateTime)
    scan_status = db.Column(db.String(20), default='pending')  # pending|done|error
    error_msg = db.Column(db.Text)
    lot_count = db.Column(db.Integer)               # 扫描到的分标数

    notice = db.relationship('Notice', backref=db.backref('scan_cache', uselist=False))

    def to_dict(self):
        return {
            'id': self.id,
            'announcement_type': self.announcement_type or '',
            'bid_deadline': self.bid_deadline or '',
            'general_qual_type': self.general_qual_type or '',
            'general_qual_text': self.general_qual_text or '',
            'agent_policy': self.agent_policy or '',
            'agent_policy_text': self.agent_policy_text or '',
            'has_attachment_xlsx': self.has_attachment_xlsx,
            'scan_time': self.scan_time.isoformat() if self.scan_time else '',
            'scan_status': self.scan_status or '',
            'lot_count': self.lot_count or 0,
            'error_msg': self.error_msg or '',
        }


class BidRequirement(db.Model):
    """分标资质要求（LLM 分析结果）"""
    id = db.Column(db.Integer, primary_key=True)
    notice_id = db.Column(db.Integer, db.ForeignKey('notice.id'), nullable=False, index=True)
    lot_code = db.Column(db.String(100))
    material_name = db.Column(db.String(500))
    contract_package = db.Column(db.String(100))
    bidder_type = db.Column(db.String(100))          # 允许投标人类别: 制造商/代理商/集货商
    bidder_requirement = db.Column(db.Text)
    performance_requirement = db.Column(db.Text)     # 销售业绩/合同业绩
    license_requirement = db.Column(db.Text)          # 生产许可证/入网许可证
    equipment_requirement = db.Column(db.Text)       # (deprecated, 保留向后兼容)
    test_report_requirement = db.Column(db.Text)     # 型式试验报告/检测报告
    qualification_requirement = db.Column(db.Text)   # 3C认证、ISO等
    other_requirement = db.Column(db.Text)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    notice = db.relationship('Notice', backref=db.backref('bid_requirements', lazy='dynamic'))

    def to_dict(self):
        return {
            'id': self.id,
            'lot_code': self.lot_code or '',
            'material_name': self.material_name or '',
            'contract_package': self.contract_package or '',
            'bidder_type': self.bidder_type or '',
            'bidder_requirement': self.bidder_requirement or '',
            'performance_requirement': self.performance_requirement or '',
            'license_requirement': self.license_requirement or '',
            'test_report_requirement': self.test_report_requirement or '',
            'qualification_requirement': self.qualification_requirement or '',
            'other_requirement': self.other_requirement or '',
        }


class NoticeAnalyzeTask(db.Model):
    """LLM 分析任务（异步进度跟踪，每个公告至多一条）"""
    id = db.Column(db.Integer, primary_key=True)
    notice_id = db.Column(db.Integer, db.ForeignKey('notice.id'), nullable=False, unique=True, index=True)
    status = db.Column(db.String(20), default='processing', index=True)  # processing | done | error
    current_step = db.Column(db.String(200), default='')
    progress_pct = db.Column(db.Integer, default=0)
    saved = db.Column(db.Boolean, default=False)  # 是否已自动保存到 BidRequirement（首次分析）
    result_json = db.Column(db.Text(length=16777215))  # 分析结果 JSON（saved=False 时缓存供前端对比）
    error_msg = db.Column(db.Text)
    retry_count = db.Column(db.Integer, default=0)  # 连续失败重试次数，>=3 时跳过自动分析
    # Token 消耗统计
    total_prompt_tokens = db.Column(db.Integer, default=0)
    total_completion_tokens = db.Column(db.Integer, default=0)
    total_llm_calls = db.Column(db.Integer, default=0)
    estimated_cost = db.Column(db.Float, default=0.0)
    started_at = db.Column(db.DateTime, default=datetime.utcnow)
    finished_at = db.Column(db.DateTime)
    user_id = db.Column(db.Integer, db.ForeignKey('user.id'))

    notice = db.relationship('Notice', backref=db.backref('analyze_task', uselist=False))

    def to_dict(self):
        return {
            'id': self.id,
            'notice_id': self.notice_id,
            'status': self.status or 'processing',
            'current_step': self.current_step or '',
            'progress_pct': self.progress_pct or 0,
            'saved': bool(self.saved),
            'error_msg': self.error_msg or '',
            'retry_count': self.retry_count or 0,
            'total_prompt_tokens': self.total_prompt_tokens or 0,
            'total_completion_tokens': self.total_completion_tokens or 0,
            'total_llm_calls': self.total_llm_calls or 0,
            'estimated_cost': round(self.estimated_cost or 0, 4),
            'started_at': self.started_at.isoformat() if self.started_at else '',
            'finished_at': self.finished_at.isoformat() if self.finished_at else '',
        }


class ClientVersion(db.Model):
    """客户端版本管理"""
    id = db.Column(db.Integer, primary_key=True)
    version = db.Column(db.String(20), nullable=False, unique=True)
    file_path = db.Column(db.String(500))
    file_size = db.Column(db.BigInteger, default=0)
    file_hash = db.Column(db.String(64))
    release_notes = db.Column(db.Text)
    is_mandatory = db.Column(db.Boolean, default=False)
    is_published = db.Column(db.Boolean, default=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    published_at = db.Column(db.DateTime)

    def to_dict(self):
        return {
            'id': self.id,
            'version': self.version,
            'file_size': self.file_size or 0,
            'file_hash': self.file_hash or '',
            'release_notes': self.release_notes or '',
            'is_mandatory': self.is_mandatory,
            'is_published': self.is_published,
            'created_at': fmt_cn(self.created_at),
            'published_at': fmt_cn(self.published_at),
        }


# ============================================================
# 招标文件深度解析（parser 模块，7 维度尽调）
# ============================================================

DIMENSIONS = [
    'basic_info',       # 基础信息
    'eligibility',      # 资格要求
    'scoring',          # 评分标准
    'bid_format',       # 投标文件格式
    'invalid_bid',      # 废标条款
    'checklist',        # 提交文件清单
    'contract_risk',    # 合同风险
]

DIMENSION_LABELS = {
    'basic_info':    '基础信息',
    'eligibility':   '资格要求',
    'scoring':       '评分标准',
    'bid_format':    '投标文件格式',
    'invalid_bid':   '废标条款',
    'checklist':     '提交文件清单',
    'contract_risk': '合同风险',
}

PARSE_STATUS_LABELS = {
    'pending':    '等待处理',
    'extracting': '解压文件',
    'parsing':    '解析文档',
    'analyzing':  'AI 分析',
    'done':       '已完成',
    'error':      '出错',
}


class ParseTask(db.Model):
    """文档深度解析任务（7 维度尽调）"""
    id = db.Column(db.Integer, primary_key=True)
    filename = db.Column(db.String(500), nullable=False)
    original_name = db.Column(db.String(500), nullable=False)
    file_size = db.Column(db.BigInteger, default=0)
    file_type = db.Column(db.String(10), default='pdf')

    status = db.Column(db.String(20), default='pending')
    total_pages = db.Column(db.Integer, default=0)
    current_step = db.Column(db.String(200), default='')
    progress_pct = db.Column(db.Integer, default=0)
    error_msg = db.Column(db.Text)

    total_prompt_tokens = db.Column(db.Integer, default=0)
    total_completion_tokens = db.Column(db.Integer, default=0)
    total_llm_calls = db.Column(db.Integer, default=0)
    estimated_cost = db.Column(db.Float, default=0.0)

    source_unzip_task_id = db.Column(db.Integer, db.ForeignKey('unzip_task.id'), nullable=True, index=True)
    user_id = db.Column(db.Integer, db.ForeignKey('user.id'))
    enterprise_id = db.Column(db.Integer, db.ForeignKey('enterprise.id'), index=True)

    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    finished_at = db.Column(db.DateTime)

    documents = db.relationship('TaskDocument', backref='task', lazy='dynamic', cascade='all, delete-orphan')
    chapters = db.relationship('DocumentChapter', backref='task', lazy='dynamic', cascade='all, delete-orphan')
    results = db.relationship('ParseResult', backref='task', lazy='dynamic', cascade='all, delete-orphan')

    @property
    def status_label(self):
        return PARSE_STATUS_LABELS.get(self.status, self.status)

    def to_dict(self):
        return {
            'id': self.id,
            'original_name': self.original_name or '',
            'file_type': self.file_type or '',
            'file_size': self.file_size or 0,
            'status': self.status or 'pending',
            'status_label': self.status_label,
            'total_pages': self.total_pages or 0,
            'current_step': self.current_step or '',
            'progress_pct': self.progress_pct or 0,
            'error_msg': self.error_msg or '',
            'source_unzip_task_id': self.source_unzip_task_id,
            'created_at': fmt_cn(self.created_at),
            'finished_at': fmt_cn(self.finished_at),
            'total_prompt_tokens': self.total_prompt_tokens or 0,
            'total_completion_tokens': self.total_completion_tokens or 0,
            'total_llm_calls': self.total_llm_calls or 0,
            'estimated_cost': round(self.estimated_cost or 0, 4),
        }


class TaskDocument(db.Model):
    """解析任务关联的文档（一个压缩包可能包含多个文档）"""
    id = db.Column(db.Integer, primary_key=True)
    task_id = db.Column(db.Integer, db.ForeignKey('parse_task.id'), nullable=False, index=True)
    doc_name = db.Column(db.String(500), nullable=False)
    doc_path = db.Column(db.String(1000), nullable=False)
    doc_type = db.Column(db.String(10), default='pdf')   # pdf/docx/pptx/xlsx/...
    file_size = db.Column(db.BigInteger, default=0)
    parse_status = db.Column(db.String(20), default='pending')  # pending/parsing/done/error
    page_count = db.Column(db.Integer, default=0)
    error_msg = db.Column(db.Text)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            'id': self.id,
            'doc_name': self.doc_name or '',
            'doc_type': self.doc_type or '',
            'file_size': self.file_size or 0,
            'parse_status': self.parse_status or 'pending',
            'page_count': self.page_count or 0,
            'error_msg': self.error_msg or '',
        }


class DocumentChapter(db.Model):
    """章节（Navigator Agent 切分后的分配单元）"""
    id = db.Column(db.Integer, primary_key=True)
    task_id = db.Column(db.Integer, db.ForeignKey('parse_task.id'), nullable=False, index=True)
    doc_id = db.Column(db.Integer, db.ForeignKey('task_document.id'), index=True)
    chapter_name = db.Column(db.String(300), nullable=False)
    sequence = db.Column(db.Integer, default=0)
    start_page = db.Column(db.Integer, default=0)
    end_page = db.Column(db.Integer, default=0)
    content = db.Column(db.Text(length=16777215))  # MEDIUMTEXT (~16MB)
    token_count = db.Column(db.Integer, default=0)

    document = db.relationship('TaskDocument', backref=db.backref('chapters', lazy='dynamic'))


class ParseResult(db.Model):
    """解析结果（7 个维度各存一行）"""
    id = db.Column(db.Integer, primary_key=True)
    task_id = db.Column(db.Integer, db.ForeignKey('parse_task.id'), nullable=False, index=True)
    dimension = db.Column(db.String(30), nullable=False)  # basic_info / eligibility / ...
    result_json = db.Column(db.Text(length=16777215))     # MEDIUMTEXT
    source_pages = db.Column(db.String(200))              # "3,5-8,12"
    source_doc = db.Column(db.String(500))

    prompt_tokens = db.Column(db.Integer, default=0)
    completion_tokens = db.Column(db.Integer, default=0)
    llm_calls = db.Column(db.Integer, default=0)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    @property
    def dimension_label(self):
        return DIMENSION_LABELS.get(self.dimension, self.dimension)
