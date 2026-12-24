"""标讯官网 SPA 适配 API（/api/portal/*）

设计原则：
1. 严格不改动既有数据库表结构、字段名、旧路由路径与返回结构；
2. 仅以 JSON 方式透出既有 Notice / NoticeLot / NoticeLotPackage / BidDownloadTask /
   UnzipTask / User / Enterprise / ClientVersion 模型的原始字段；
3. 访客可公开查看招采公告列表与详情，标书下载任务与解压任务严格沿用既有企业隔离权限；
4. 跨系统能力（bidvolt-ops 统一账号、企业盒子工作台地址）通过 PORTAL_CONFIG 配置化暴露，
   不伪造不存在的后端字段或假成功。
"""

import logging
from datetime import datetime
from urllib.parse import urlencode, urlparse

from flask import Blueprint, current_app, jsonify, make_response, request, url_for
from flask_login import current_user, login_required, login_user, logout_user
from sqlalchemy import func

from app import db
from app.config import ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL, PORTAL_CONFIG, PREVIEW_CONFIG
from app.models import (
    BidDownloadTask,
    ClientVersion,
    Notice,
    NoticeLot,
    NoticeLotPackage,
    UnzipTask,
    User,
)
from app.routes.notices import _apply_keyword_filter
from app.routes.unzip import _format_file_size, _get_owned_task as _get_owned_unzip_task
from app.utils.permissions import scope_query
from app.utils.time_helpers import fmt_cn

logger = logging.getLogger(__name__)

bp = Blueprint('portal_api', __name__, url_prefix='/api/portal')


def _serialize_user(user):
    if not user or not user.is_authenticated:
        return None
    return {
        'id': user.id,
        'username': user.username,
        'name': user.name or '',
        'display_name': user.display_name,
        'email': user.email or '',
        'role': user.role,
        'status': user.status,
        'enterprise_id': user.enterprise_id,
        'is_super_admin': user.is_super_admin,
        'is_enterprise_admin': user.is_enterprise_admin,
    }


def _latest_published_client():
    v = (
        ClientVersion.query.filter_by(is_published=True)
        .order_by(ClientVersion.created_at.desc())
        .first()
    )
    if not v:
        return None
    data = v.to_dict()
    data['download_url'] = url_for(
        'client_versions.api_download_version',
        version=v.version,
        _external=False,
    )
    from app.routes.client_versions import _resolve_client_package_file
    resolved_path, _ = _resolve_client_package_file(v.file_path or '')
    data['file_available'] = bool(resolved_path)
    return data


def _serialize_notice_summary(n, now):
    ended = bool(n.bid_doc_sell_end and n.bid_doc_sell_end < now)
    lots = n.lots.order_by(NoticeLot.id.asc()).all()
    pkg_count = sum((lot.package_count or lot.packages.count()) for lot in lots)
    first_lot = None
    if lots:
        l0 = lots[0]
        first_lot = {
            'id': l0.id,
            'lot_code': l0.lot_code or '',
            'lot_name': l0.lot_name or '',
            'package_count': l0.package_count or l0.packages.count(),
        }
    return {
        'notice_id': n.notice_id,
        'project_code': n.project_code or '',
        'project_name': n.project_name or n.project_code or '未知',
        'notice_type': n.notice_type,
        'notice_type_name': n.notice_type_name or '',
        'doc_type': n.doc_type or '',
        'purchase_type': n.purchase_type or '',
        'pay_mode_name': n.pay_mode_name or '',
        'publish_org_name': n.publish_org_name or '',
        'bid_org': n.bid_org or '',
        'bid_agent': n.bid_agent or '',
        'ended': ended,
        'publish_time': fmt_cn(n.publish_time, '%Y-%m-%d %H:%M', default=''),
        'bid_doc_sell_start': fmt_cn(n.bid_doc_sell_start, '%Y-%m-%d', default=''),
        'bid_doc_sell_end': fmt_cn(n.bid_doc_sell_end, '%Y-%m-%d %H:%M', default=''),
        'open_bid_time': fmt_cn(n.open_bid_time, '%Y-%m-%d %H:%M', default=''),
        'lot_count': len(lots),
        'package_count': pkg_count,
        'first_lot': first_lot,
    }


def _serialize_notice_detail(n, now):
    ended = bool(n.bid_doc_sell_end and n.bid_doc_sell_end < now)
    return {
        'id': n.id,
        'notice_id': n.notice_id,
        'project_code': n.project_code or '',
        'project_name': n.project_name or n.project_code or '未知',
        'notice_type': n.notice_type,
        'notice_type_name': n.notice_type_name or '',
        'doc_type': n.doc_type or '',
        'project_status': n.project_status,
        'purchase_type': n.purchase_type or '',
        'project_intro': n.project_intro or '',
        'bid_org': n.bid_org or '',
        'bid_agent': n.bid_agent or '',
        'bid_agent_addr': n.bid_agent_addr or '',
        'publish_org_name': n.publish_org_name or '',
        'publish_time': fmt_cn(n.publish_time, '%Y-%m-%d %H:%M', default=''),
        'bid_doc_sell_start': fmt_cn(n.bid_doc_sell_start, '%Y-%m-%d %H:%M', default=''),
        'bid_doc_sell_end': fmt_cn(n.bid_doc_sell_end, '%Y-%m-%d %H:%M', default=''),
        'open_bid_time': fmt_cn(n.open_bid_time, '%Y-%m-%d %H:%M', default=''),
        'open_bid_addr': n.open_bid_addr or '',
        'change_content': n.change_content or '',
        'win_content': n.win_content or '',
        'contact': n.contact or '',
        'tel': n.tel or '',
        'email': n.email or '',
        'pay_mode_name': n.pay_mode_name or '',
        'ended': ended,
        'created_at': fmt_cn(n.created_at, default=''),
        'updated_at': fmt_cn(n.updated_at, default=''),
        'scan': n.scan_cache.to_dict() if n.scan_cache else None,
    }


# ---------------------------------------------------------------------------
# 1. 运行配置与登录态
# ---------------------------------------------------------------------------

@bp.route('/config')
def api_portal_config():
    """返回官网跨系统接入配置与最新已发布 UKey 客户端版本。"""
    resp = make_response(jsonify({
        'workbench_default_url': PORTAL_CONFIG['workbench_default_url'],
        'ops_auth_mode': PORTAL_CONFIG['ops_auth_mode'],
        'ops_auth_url': PORTAL_CONFIG['ops_auth_url'],
        'ukey_daemon_url': PORTAL_CONFIG['ukey_daemon_url'],
        'onlyoffice_configured': bool(PREVIEW_CONFIG.get('onlyoffice_url')),
        'allow_public_notice_download_all': bool(current_app.config.get(
            'ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL',
            ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL,
        )),
        'latest_client': _latest_published_client(),
    }), 200)
    resp.headers['Cache-Control'] = 'no-store'
    return resp


@bp.route('/session')
def api_portal_session():
    """获取当前登录用户与所属企业信息（未登录返回 authenticated=false）。"""
    if not current_user.is_authenticated:
        return jsonify({
            'authenticated': False,
            'user': None,
            'enterprise': None,
        })
    enterprise = getattr(current_user, 'enterprise', None)
    return jsonify({
        'authenticated': True,
        'user': _serialize_user(current_user),
        'enterprise': enterprise.to_dict() if enterprise else None,
    })


@bp.route('/login', methods=['POST'])
def api_portal_login():
    """官网前端 JSON 登录接口，复用既有 User/Flask-Login Session。"""
    data = request.get_json(silent=True) or request.form or {}
    username = str(data.get('username') or '').strip()
    password = str(data.get('password') or '')
    remember = bool(data.get('remember', False))

    if not username or not password:
        return jsonify({'error': '请输入用户名和密码'}), 400

    user = User.query.filter_by(username=username).first()
    if not user or not user.check_password(password):
        return jsonify({'error': '用户名或密码错误'}), 401
    if not user.is_active:
        return jsonify({'error': '该账号已被禁用，请联系管理员'}), 403

    login_user(user, remember=remember)
    enterprise = getattr(user, 'enterprise', None)
    return jsonify({
        'ok': True,
        'user': _serialize_user(user),
        'enterprise': enterprise.to_dict() if enterprise else None,
    })


@bp.route('/logout', methods=['POST'])
def api_portal_logout():
    """退出当前登录态。"""
    if current_user.is_authenticated:
        logout_user()
    return jsonify({'ok': True})


# ---------------------------------------------------------------------------
# 2. 公开招采公告统计、列表与详情（全部使用 Notice 原始字段名）
# ---------------------------------------------------------------------------

@bp.route('/stats')
def api_portal_stats():
    """首页公告统计指标（全部基于既有 Notice / NoticeLot / NoticeLotPackage 实时查询）。"""
    now = datetime.utcnow()
    notice_count = db.session.query(func.count(Notice.id)).scalar() or 0
    bid_notice_count = (
        db.session.query(func.count(Notice.id))
        .filter(Notice.notice_type_name == '招标公告')
        .scalar()
        or 0
    )
    active_notice_count = (
        db.session.query(func.count(Notice.id))
        .filter(Notice.bid_doc_sell_end.isnot(None), Notice.bid_doc_sell_end >= now)
        .scalar()
        or 0
    )
    lot_count = db.session.query(func.count(NoticeLot.id)).scalar() or 0
    package_count = db.session.query(func.count(NoticeLotPackage.id)).scalar() or 0
    return jsonify({
        'notice_count': notice_count,
        'bid_notice_count': bid_notice_count,
        'active_notice_count': active_notice_count,
        'lot_count': lot_count,
        'package_count': package_count,
    })


@bp.route('/notices')
def api_portal_notices():
    """访客与登录用户共用的公告列表 JSON API，查询参数与 /api/notices 完全一致。"""
    page = max(1, request.args.get('page', 1, type=int))
    per_page = min(max(request.args.get('per_page', 20, type=int), 1), 100)
    doc_type = request.args.get('doc_type', '').strip()
    notice_type = request.args.get('notice_type', '').strip()
    purchase_type = request.args.get('purchase_type', '').strip()
    status = request.args.get('status', '').strip()
    keyword = request.args.get('keyword', '').strip()

    now = datetime.utcnow()
    query = Notice.query
    if doc_type:
        query = query.filter_by(doc_type=doc_type)
    if notice_type:
        query = query.filter_by(notice_type_name=notice_type)
    if purchase_type:
        query = query.filter_by(purchase_type=purchase_type)
    if status == 'ongoing':
        query = query.filter(Notice.bid_doc_sell_end >= now)
    elif status == 'ended':
        query = query.filter(Notice.bid_doc_sell_end < now)
    query = _apply_keyword_filter(query, keyword)

    pagination = query.order_by(Notice.publish_time.desc(), Notice.id.desc()).paginate(
        page=page, per_page=per_page, error_out=False
    )

    notice_types = [
        r[0]
        for r in db.session.query(Notice.notice_type_name)
        .filter(Notice.notice_type_name.isnot(None), Notice.notice_type_name != '')
        .distinct()
        .all()
    ]
    purchase_types = [
        r[0]
        for r in db.session.query(Notice.purchase_type)
        .filter(Notice.purchase_type.isnot(None), Notice.purchase_type != '')
        .distinct()
        .all()
    ]

    return jsonify({
        'items': [_serialize_notice_summary(n, now) for n in pagination.items],
        'has_next': pagination.has_next,
        'page': pagination.page,
        'per_page': per_page,
        'total': pagination.total,
        'total_pages': max(1, (pagination.total + per_page - 1) // per_page),
        'notice_types': sorted(notice_types),
        'purchase_types': sorted(purchase_types),
    })


@bp.route('/notices/<int:notice_id>')
def api_portal_notice_detail(notice_id):
    """公开公告详情 JSON API，透出 Notice 原始字段及扫描摘要。"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    return jsonify({
        'notice': _serialize_notice_detail(notice, datetime.utcnow()),
    })


@bp.route('/unzip-tasks/<int:task_id>')
@login_required
def api_portal_unzip_task_detail(task_id):
    """查询单条解压任务状态（含标书下载任务自动生成的 UnzipTask，按企业隔离）。"""
    task = _get_owned_unzip_task(task_id)
    return jsonify({
        'task': {
            'id': task.id,
            'original_filename': task.original_filename,
            'archive_size': _format_file_size(task.archive_size),
            'file_count': task.file_count or 0,
            'status': task.status,
            'status_text': {
                'processing': '进行中',
                'completed': '已完成',
                'failed': '失败',
            }.get(task.status, task.status),
            'upload_time': fmt_cn(task.upload_time),
            'complete_time': fmt_cn(task.complete_time),
            'error_msg': task.error_msg or '',
        }
    })


# ---------------------------------------------------------------------------
# 3. 一键投标 / 工作台交接契约构造（严禁伪造不存在的外部项目号或假成功）
# ---------------------------------------------------------------------------

def _validate_workbench_url(raw_url):
    candidate = (raw_url or PORTAL_CONFIG['workbench_default_url'] or '').strip()
    if not candidate:
        return ''
    parsed = urlparse(candidate)
    if parsed.scheme not in ('http', 'https') or not parsed.netloc:
        return ''
    return candidate.rstrip('/')


@bp.route('/workbench/handoff', methods=['POST'])
def api_portal_workbench_handoff():
    """构造「一键投标 / 去投标」交接信息，严格基于真实 DB 记录与可配置工作台地址。"""
    payload = request.get_json(silent=True) or {}
    notice_id = payload.get('notice_id')
    lot_id = payload.get('lot_id')
    lot_code = str(payload.get('lot_code') or '').strip()
    lot_name = str(payload.get('lot_name') or '').strip()
    package_name = str(payload.get('package_name') or '').strip()
    bid_download_task_id = payload.get('bid_download_task_id')
    unzip_task_id = payload.get('unzip_task_id')
    custom_workbench_url = str(payload.get('workbench_url') or '').strip()

    workbench_base = _validate_workbench_url(custom_workbench_url)
    if not workbench_base:
        return jsonify({'error': '目标投标工作台地址格式无效，请填写 http(s):// 地址'}), 400

    notice = None
    if notice_id is not None and str(notice_id).strip() != '':
        try:
            notice = Notice.query.filter_by(notice_id=int(notice_id)).first()
        except (TypeError, ValueError):
            return jsonify({'error': 'notice_id 参数错误'}), 400
        if not notice:
            return jsonify({'error': '对应招标公告不存在'}), 404

    lot = None
    if lot_id is not None and str(lot_id).strip() != '' and notice is not None:
        try:
            lot = NoticeLot.query.filter_by(id=int(lot_id), notice_id=notice.id).first()
        except (TypeError, ValueError):
            return jsonify({'error': 'lot_id 参数错误'}), 400

    if lot:
        lot_code = lot_code or (lot.lot_code or '')
        lot_name = lot_name or (lot.lot_name or '')

    # 登录态下按企业隔离查询真实的下载任务与解压任务就绪情况
    dl_task = None
    unzip_task = None
    if current_user.is_authenticated:
        dl_q = scope_query(BidDownloadTask.query, BidDownloadTask.enterprise_id)
        if bid_download_task_id:
            try:
                dl_task = dl_q.filter(BidDownloadTask.id == int(bid_download_task_id)).first()
            except (TypeError, ValueError):
                dl_task = None
        elif notice is not None:
            q = dl_q.filter(BidDownloadTask.notice_id == notice.id)
            if lot is not None:
                q = q.filter(BidDownloadTask.lot_id == lot.id)
            dl_task = q.order_by(BidDownloadTask.request_time.desc()).first()

        resolved_unzip_id = unzip_task_id or (dl_task.unzip_task_id if dl_task else None)
        if resolved_unzip_id:
            try:
                u_q = scope_query(UnzipTask.query, UnzipTask.enterprise_id)
                unzip_task = u_q.filter(UnzipTask.id == int(resolved_unzip_id)).first()
            except (TypeError, ValueError):
                unzip_task = None

    resolved_project_code = (
        (notice.project_code if notice else '')
        or (dl_task.project_code if dl_task else '')
        or str(payload.get('project_code') or '')
    ).strip()
    resolved_project_name = (
        (notice.project_name if notice else '')
        or (dl_task.project_name if dl_task else '')
        or (unzip_task.original_filename if unzip_task else '')
        or str(payload.get('project_name') or '')
    ).strip()
    resolved_lot_code = lot_code or (dl_task.lot_code if dl_task else '') or ''
    resolved_lot_name = lot_name or (dl_task.lot_name if dl_task else '') or ''
    resolved_package_name = package_name or (dl_task.package_name if dl_task else '') or ''

    download_ready = bool(
        unzip_task and unzip_task.status == 'completed'
    )
    query_params = {
        'source': 'bidvolt-portal',
        'notice_id': str(notice.notice_id) if notice else '',
        'project_code': resolved_project_code,
        'lot_code': resolved_lot_code,
        'package_name': resolved_package_name,
        'bid_download_task_id': str(dl_task.id) if dl_task else '',
        'unzip_task_id': str(unzip_task.id) if unzip_task else '',
    }
    clean_params = {k: v for k, v in query_params.items() if v}
    handoff_url = f'{workbench_base}/' + (f'?{urlencode(clean_params)}' if clean_params else '')

    ops_sso_ready = bool(
        PORTAL_CONFIG['ops_auth_mode'] == 'bidvolt_ops' and PORTAL_CONFIG['ops_auth_url']
    )

    return jsonify({
        'ok': True,
        'authenticated': current_user.is_authenticated,
        'handoff': {
            'notice_id': notice.notice_id if notice else None,
            'project_code': resolved_project_code,
            'project_name': resolved_project_name,
            'lot_id': lot.id if lot else (dl_task.lot_id if dl_task else None),
            'lot_code': resolved_lot_code,
            'lot_name': resolved_lot_name,
            'package_name': resolved_package_name,
            'bid_download_task_id': dl_task.id if dl_task else None,
            'download_status': dl_task.status if dl_task else None,
            'unzip_task_id': unzip_task.id if unzip_task else None,
            'unzip_status': unzip_task.status if unzip_task else None,
            'extracted_file_count': (unzip_task.file_count or 0) if unzip_task else 0,
            'download_ready': download_ready,
            'target_workbench_url': workbench_base,
            'handoff_url': handoff_url,
        },
        'integration_status': {
            'ops_sso_ready': ops_sso_ready,
            'cross_instance_delivery_ready': False,
            'mode': 'lan_direct_handoff',
            'notice': (
                '当前跳转采用「可配置目标工作台 URL + 来源参数」直达方式；'
                '跨实例自动传件回执与 bidvolt-ops 一次性免登门票待总部账号与盒子绑定接口联调后接入。'
            ),
        },
    })
