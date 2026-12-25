"""主页路由

- 未登录 / super_admin 登录 → 营销首页 index.html
- 企业用户（enterprise_admin / member）登录 → 数据面板 dashboard.html
"""

import logging
import os
from datetime import datetime, timedelta

from flask import Blueprint, jsonify, make_response, render_template, send_from_directory, current_app
from flask_login import current_user
from sqlalchemy import func, or_, text

from app import db
from app.config import WECOM_CONFIG
from app.services.update_cache import compare_versions
from app.utils.time_helpers import cn_now_naive
from app.models import (
    BidDownloadTask, ClientVersion, Notice, NoticeLot, UnzipTask,
)

logger = logging.getLogger(__name__)

bp = Blueprint('main', __name__)


@bp.route('/health')
def health_check():
    """容器与反向代理健康检查探针（轻量验证数据库连通性）。"""
    try:
        db.session.execute(text('SELECT 1'))
        db_ok = True
    except Exception as exc:  # noqa: BLE001
        logger.warning('health check db probe failed: %s', exc)
        try:
            db.session.rollback()
        except Exception:
            pass
        db_ok = False

    payload = {
        'status': 'ok' if db_ok else 'degraded',
        'database': 'ok' if db_ok else 'error',
        'public_mode': bool(current_app.config.get('PORTAL_PUBLIC_MODE', True)),
        'x_accel_enabled': bool(current_app.config.get('USE_NGINX_X_ACCEL', False)),
        'scraper_enabled': bool(current_app.config.get('ENABLE_SCRAPER', False)),
    }
    resp = make_response(jsonify(payload), 200 if db_ok else 503)
    resp.headers['Cache-Control'] = 'no-store'
    return resp


@bp.route('/favicon.ico')
def favicon():
    return send_from_directory(
        os.path.join(current_app.root_path, 'static'),
        'favicon.svg',
        mimetype='image/svg+xml',
    )


@bp.route('/')
def index():
    # 企业用户走数据面板；其它（未登录 / super_admin）走营销首页
    if (current_user.is_authenticated
            and not current_user.is_super_admin
            and current_user.enterprise_id):
        return _render_dashboard(current_user)
    return render_template('index.html')


@bp.route('/about')
def about():
    latest_client = _safe(lambda: (
        ClientVersion.query
        .filter_by(is_published=True)
        .order_by(ClientVersion.created_at.desc())
        .first()
    ), None)
    fallback = '1.1.1'
    if latest_client and compare_versions(latest_client.version, fallback):
        latest_client = None
    return render_template('about.html', latest_client=latest_client, fallback_version=fallback)


# ---------------------------------------------------------------------------
# 数据面板（企业用户首页）
# ---------------------------------------------------------------------------

def _safe(fn, default):
    """包装查询：异常时回滚 session，记录日志，返回默认值。

    保证 dashboard 任何单项查询失败都不会导致整页 500（schema 不一致、
    临时连接异常等场景下保持降级可用）。
    """
    try:
        return fn()
    except Exception as e:  # noqa: BLE001 — dashboard 容错优先
        logger.warning('dashboard query failed: %s', e)
        try:
            db.session.rollback()
        except Exception:
            pass
        return default


def _render_dashboard(user):
    """聚合企业租户视角的核心指标，渲染 dashboard.html。"""
    eid = user.enterprise_id
    now = cn_now_naive()
    today = now.date()
    month_start = datetime(today.year, today.month, 1)
    week_ago = now - timedelta(days=7)
    days_30_ago = now - timedelta(days=30)
    in_3_days = now + timedelta(days=3)
    in_7_days = now + timedelta(days=7)

    # ── KPI ① 本月采购公告 ──
    kpi_notice_purchase = _safe(lambda: (
        db.session.query(func.count(Notice.id))
        .filter(Notice.publish_time >= month_start, Notice.notice_type_name == '采购公告')
        .scalar() or 0
    ), 0)

    # ── KPI ② 本月招标公告 ──
    kpi_notice_bid = _safe(lambda: (
        db.session.query(func.count(Notice.id))
        .filter(Notice.publish_time >= month_start, Notice.notice_type_name == '招标公告')
        .scalar() or 0
    ), 0)

    # ── KPI ③ 监控购买截止（分采购与招标） ──
    kpi_near_purchase = _safe(lambda: (
        db.session.query(func.count(Notice.id))
        .filter(
            Notice.bid_doc_sell_end.isnot(None),
            Notice.bid_doc_sell_end >= now,
            Notice.bid_doc_sell_end <= in_7_days,
            Notice.notice_type_name == '采购公告',
        ).scalar() or 0
    ), 0)
    kpi_near_bid = _safe(lambda: (
        db.session.query(func.count(Notice.id))
        .filter(
            Notice.bid_doc_sell_end.isnot(None),
            Notice.bid_doc_sell_end >= now,
            Notice.bid_doc_sell_end <= in_7_days,
            Notice.notice_type_name == '招标公告',
        ).scalar() or 0
    ), 0)

    # ── KPI ④ 本月标书下载（按 enterprise_id 隔离） ──
    # 下载任务的 request_time 仍按 UTC 统计。
    month_start_utc = datetime.utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    bd_status_counts = _safe(lambda: dict(
        db.session.query(BidDownloadTask.status, func.count())
        .filter(
            BidDownloadTask.enterprise_id == eid,
            BidDownloadTask.request_time >= month_start_utc,
        )
        .group_by(BidDownloadTask.status)
        .all()
    ), {})
    kpi_bd_total = sum(bd_status_counts.values())
    kpi_bd_pending = bd_status_counts.get('pending', 0)
    kpi_bd_processing = bd_status_counts.get('processing', 0)
    kpi_bd_failed = bd_status_counts.get('failed', 0)

    # ── 中部左：最近 10 条下载任务 ──
    recent_tasks = _safe(lambda: (
        BidDownloadTask.query
        .filter(BidDownloadTask.enterprise_id == eid)
        .order_by(BidDownloadTask.request_time.desc())
        .limit(10)
        .all()
    ), [])

    # ── 中部右：临近开标公告（7 天内） ──
    upcoming_notices = _safe(lambda: (
        Notice.query
        .filter(
            Notice.open_bid_time.isnot(None),
            Notice.open_bid_time >= now,
            Notice.open_bid_time <= in_7_days,
        )
        .order_by(Notice.open_bid_time.asc())
        .limit(10)
        .all()
    ), [])

    # ── 待办事项（红/橙/灰 3 张小卡） ──
    todo_failed_dl = kpi_bd_failed
    todo_no_unzip = _safe(lambda: (
        db.session.query(func.count(BidDownloadTask.id))
        .filter(
            BidDownloadTask.enterprise_id == eid,
            BidDownloadTask.status == 'completed',
            BidDownloadTask.unzip_task_id.is_(None),
        ).scalar() or 0
    ), 0)
    todo_failed_unzip = _safe(lambda: (
        db.session.query(func.count(UnzipTask.id))
        .filter(UnzipTask.enterprise_id == eid, UnzipTask.status == 'failed')
        .scalar() or 0
    ), 0)

    # ── 趋势图：近 30 天按公告类型（采购公告/招标公告）每日数量 ──
    _trend_types = ['采购公告', '招标公告']
    trend_type_maps = {}
    for _tname in _trend_types:
        raw = _safe(lambda tn=_tname: dict(
            db.session.query(func.date(Notice.publish_time), func.count(Notice.id))
            .filter(Notice.publish_time >= days_30_ago, Notice.notice_type_name == tn)
            .group_by(func.date(Notice.publish_time))
            .all()
        ), {})
        trend_type_maps[_tname] = {str(k): v for k, v in raw.items()}
    trend_dates = []
    trend_by_type = {t: [] for t in _trend_types}
    for i in range(30):
        d = (today - timedelta(days=29 - i)).isoformat()
        trend_dates.append(d[5:])  # MM-DD
        for _tname in _trend_types:
            trend_by_type[_tname].append(trend_type_maps[_tname].get(d, 0))

    # ── 匹配的公告（按 wecom 配置过滤本周） ──
    matched_notices = _safe(lambda: _query_matched_notices(week_ago), [])

    return render_template(
        'dashboard.html',
        user=user,
        now=now,
        kpi_notice_purchase=kpi_notice_purchase,
        kpi_notice_bid=kpi_notice_bid,
        kpi_near_purchase=kpi_near_purchase,
        kpi_near_bid=kpi_near_bid,
        kpi_bd_total=kpi_bd_total,
        kpi_bd_pending=kpi_bd_pending,
        kpi_bd_processing=kpi_bd_processing,
        kpi_bd_failed=kpi_bd_failed,
        recent_tasks=recent_tasks,
        upcoming_notices=upcoming_notices,
        todo_failed_dl=todo_failed_dl,
        todo_no_unzip=todo_no_unzip,
        todo_failed_unzip=todo_failed_unzip,
        trend_dates=trend_dates,
        trend_by_type=trend_by_type,
        matched_notices=matched_notices,
    )


def _query_matched_notices(since_dt, limit=5):
    """按 WECOM_CONFIG.notify_agent_match_* 三条件过滤本周公告。

    - notice_type_name 包含任一关键字
    - purchase_type 等于任一
    - NoticeLot.bidder_type 包含任一关键字（通过 exists 子查询）

    返回 List[Notice]，按发布时间倒序，至多 limit 条。
    """
    cfg = WECOM_CONFIG
    notice_types = cfg.get('notify_agent_match_notice_types') or []
    purchase_types = cfg.get('notify_agent_match_purchase_types') or []
    bidder_keywords = cfg.get('notify_agent_match_bidder_keywords') or []

    q = Notice.query.filter(Notice.publish_time >= since_dt)
    if notice_types:
        q = q.filter(or_(*[Notice.notice_type_name.like(f'%{t}%') for t in notice_types]))
    if purchase_types:
        q = q.filter(Notice.purchase_type.in_(purchase_types))
    if bidder_keywords:
        sub_q = (
            db.session.query(NoticeLot.notice_id)
            .filter(or_(*[NoticeLot.bidder_type.like(f'%{k}%') for k in bidder_keywords]))
            .distinct()
        )
        q = q.filter(Notice.id.in_(sub_q))
    return q.order_by(Notice.publish_time.desc()).limit(limit).all()
