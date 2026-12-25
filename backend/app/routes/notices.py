"""公告路由"""

from flask import Blueprint, render_template, request, jsonify
from flask_login import login_required
from sqlalchemy import String, cast, exists, or_

from app.models import Notice, NoticeLot
from app.config import PREVIEW_CONFIG
from app.utils.time_helpers import cn_now_naive, fmt_cn_local

bp = Blueprint('notices', __name__)


def _apply_keyword_filter(query, keyword):
    """按公告字段或分标名称筛选，使用 EXISTS 避免一条公告重复显示。"""
    if not keyword:
        return query
    return query.filter(or_(
        Notice.project_code.contains(keyword),
        cast(Notice.notice_id, String).contains(keyword),
        Notice.project_name.contains(keyword),
        exists().where(
            NoticeLot.notice_id == Notice.id,
            NoticeLot.lot_name.contains(keyword),
        ),
    ))


@bp.route('/notices')
@login_required
def notices():
    """公告列表页"""
    page = request.args.get('page', 1, type=int)
    per_page = 20
    doc_type = request.args.get('doc_type', 'doci-bid')
    notice_type = request.args.get('notice_type', '招标公告')
    purchase_type = request.args.get('purchase_type', '物资')
    status = request.args.get('status', 'ongoing')
    keyword = request.args.get('keyword', '')

    query = Notice.query
    if doc_type:
        query = query.filter_by(doc_type=doc_type)
    if notice_type:
        query = query.filter_by(notice_type_name=notice_type)
    if purchase_type:
        query = query.filter_by(purchase_type=purchase_type)
    now = cn_now_naive()
    if status == 'ongoing':
        query = query.filter(Notice.bid_doc_sell_end >= now)
    elif status == 'ended':
        query = query.filter(Notice.bid_doc_sell_end < now)
    query = _apply_keyword_filter(query, keyword)

    pagination = query.order_by(Notice.publish_time.desc()).paginate(
        page=page, per_page=per_page, error_out=False
    )
    return render_template('notices.html',
                           notices=pagination.items,
                           pagination=pagination,
                           notice_type=notice_type,
                           purchase_type=purchase_type,
                           status=status,
                           keyword=keyword,
                           now=now)


@bp.route('/api/notices')
@login_required
def api_notices():
    """公告列表 JSON API，供无限滚动加载"""
    page = request.args.get('page', 1, type=int)
    per_page = 20
    doc_type = request.args.get('doc_type', 'doci-bid')
    notice_type = request.args.get('notice_type', '招标公告')
    purchase_type = request.args.get('purchase_type', '物资')
    status = request.args.get('status', 'ongoing')
    keyword = request.args.get('keyword', '')

    query = Notice.query
    if doc_type:
        query = query.filter_by(doc_type=doc_type)
    if notice_type:
        query = query.filter_by(notice_type_name=notice_type)
    if purchase_type:
        query = query.filter_by(purchase_type=purchase_type)
    now = cn_now_naive()
    if status == 'ongoing':
        query = query.filter(Notice.bid_doc_sell_end >= now)
    elif status == 'ended':
        query = query.filter(Notice.bid_doc_sell_end < now)
    query = _apply_keyword_filter(query, keyword)

    pagination = query.order_by(Notice.publish_time.desc()).paginate(
        page=page, per_page=per_page, error_out=False
    )
    items = []
    for n in pagination.items:
        ended = bool(n.bid_doc_sell_end and n.bid_doc_sell_end < now)
        items.append({
            'notice_id': n.notice_id,
            'notice_type_name': n.notice_type_name or '',
            'project_name': n.project_name or n.project_code or '未知',
            'publish_org_name': n.publish_org_name or '-',
            'purchase_type': n.purchase_type or '-',
            'ended': ended,
            'publish_time': fmt_cn_local(n.publish_time, '%Y-%m-%d'),
            'bid_doc_sell_end': fmt_cn_local(n.bid_doc_sell_end, '%Y-%m-%d'),
        })
    return jsonify({
        'items': items,
        'has_next': pagination.has_next,
        'page': pagination.page,
        'total': pagination.total,
    })


@bp.route('/notices/<int:notice_id>')
@login_required
def notice_detail(notice_id):
    """公告详情页"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    return render_template('notice_detail.html', notice=notice,
                           onlyoffice_url=PREVIEW_CONFIG['onlyoffice_url'],
                           now=cn_now_naive())
