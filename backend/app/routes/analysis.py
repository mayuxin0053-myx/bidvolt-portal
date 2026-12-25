"""LLM 分析 + 程序化扫描路由"""

import json
import logging
import threading
import time

# 防止批量任务并发执行
_analyze_lock = threading.Lock()
_scan_lock = threading.Lock()

from datetime import datetime, timedelta

from flask import Blueprint, current_app, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy.exc import IntegrityError

from app import db
from app.config import LLM_CONFIG
from app.models import (
    BidDownloadTask, BidRequirement, Notice, NoticeAnalyzeTask,
    NoticeLot, NoticeLotPackage, NoticeScanCache,
)
from app.utils.time_helpers import cn_now_naive

bp = Blueprint('analysis', __name__)
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# 内部工具函数
# ---------------------------------------------------------------------------

_REQ_CONTENT_FIELDS = (
    'bidder_type', 'bidder_requirement',
    'performance_requirement', 'license_requirement',
    'equipment_requirement', 'test_report_requirement',
    'qualification_requirement', 'other_requirement',
)


def _is_empty_requirement(req):
    """判定 LLM 返回的条目是否完全无内容（所有关键字段均为空）。

    LLM 在无法从公告提取到任何资质信息时，会按 prompt 兜底输出
    lot_code="通用" 但字段全空的记录。这类记录没有展示价值，
    入库会污染 BidRequirement 表并让虚拟 lot 列表多一行空"通用"。
    """
    for f in _REQ_CONTENT_FIELDS:
        if (req.get(f) or '').strip():
            return False
    return True


def _save_requirements(notice, requirements):
    """保存分析结果到数据库，并回写 NoticeLot 的 bidder_type / other_requirements。"""
    BidRequirement.query.filter_by(notice_id=notice.id).delete()
    saved = 0
    for req in requirements:
        if _is_empty_requirement(req):
            logger.info('跳过空 BidRequirement 条目: lot_code=%r', req.get('lot_code', ''))
            continue
        db.session.add(BidRequirement(
            notice_id=notice.id,
            lot_code=req.get('lot_code', ''),
            material_name=req.get('material_name', ''),
            contract_package=req.get('contract_package', ''),
            bidder_type=req.get('bidder_type', ''),
            bidder_requirement=req.get('bidder_requirement', ''),
            performance_requirement=req.get('performance_requirement', ''),
            license_requirement=req.get('license_requirement', ''),
            equipment_requirement=req.get('equipment_requirement', ''),
            test_report_requirement=req.get('test_report_requirement', ''),
            qualification_requirement=req.get('qualification_requirement', ''),
            other_requirement=req.get('other_requirement', ''),
        ))
        saved += 1
    db.session.flush()

    # 回写 NoticeLot —— 将 LLM 提取的 bidder_type / 资质要求合并到分标记录
    _backfill_lots_from_requirements(notice.id, requirements)
    db.session.commit()


def _backfill_lots_from_requirements(notice_id, requirements):
    """将 LLM 分析结果按 lot_code 回写到 NoticeLot。"""
    lots = NoticeLot.query.filter_by(notice_id=notice_id).all()
    if not lots:
        return

    # 构建 lot_code -> requirement 映射（同 lot_code 取最长 bidder_type）
    req_by_code = {}  # lot_code -> {bidder_type, reqs}
    for req in requirements:
        code = (req.get('lot_code') or '').strip()
        if not code:
            continue
        bt = (req.get('bidder_type') or '').strip()
        reqs = {}
        for key, field in [('performance', 'performance_requirement'),
                           ('license', 'license_requirement'),
                           ('test_report', 'test_report_requirement'),
                           ('certification', 'qualification_requirement'),
                           ('other', 'other_requirement')]:
            v = (req.get(field) or '').strip()
            if v:
                reqs[key] = v
        if code not in req_by_code:
            req_by_code[code] = {'bidder_type': bt, 'reqs': reqs}
        else:
            existing = req_by_code[code]
            if len(bt) > len(existing['bidder_type']):
                existing['bidder_type'] = bt
            for k, v in reqs.items():
                if k not in existing['reqs'] or len(v) > len(existing['reqs'].get(k, '')):
                    existing['reqs'][k] = v

    # 按 lot_code 匹配回写（也尝试 lot_name，应对 scanner='1' vs LLM='标1' 的情形）
    updated = 0
    for lot in lots:
        info = req_by_code.get(lot.lot_code) or req_by_code.get(lot.lot_name or '')
        if not info:
            continue
        if not lot.bidder_type and info['bidder_type']:
            lot.bidder_type = info['bidder_type']
        if not lot.other_requirements and info['reqs']:
            lot.other_requirements = json.dumps(info['reqs'], ensure_ascii=False)
        updated += 1

    if updated:
        logger.info('回写 %d 个 NoticeLot 的 bidder_type/other_requirements', updated)


def _cleanup_stale_analyze_tasks():
    """清理卡住的 NoticeAnalyzeTask（processing > 30 分钟）"""
    stale = NoticeAnalyzeTask.query.filter(
        NoticeAnalyzeTask.status == 'processing',
        NoticeAnalyzeTask.started_at < datetime.utcnow() - timedelta(minutes=30),
    ).all()
    for t in stale:
        logger.warning('清理卡住的分析任务 #%d (公告 %s, 已运行 %d 分钟)',
                       t.id, t.notice_id,
                       (datetime.utcnow() - t.started_at).total_seconds() // 60)
        t.status = 'error'
        t.error_msg = '分析任务超时（线程异常退出）'
        t.finished_at = datetime.utcnow()
    if stale:
        db.session.commit()


def auto_analyze_pending_notices():
    """自动分析所有有文件但无分析结果的公告，返回成功数量

    防重试机制：
    - 失败时创建/更新 NoticeAnalyzeTask(status=error)，避免下次调度重复调 LLM
    - retry_count >= 3 的公告跳过自动分析
    - 卡住 > 30 分钟的 processing 任务自动标记为 error
    """
    if not LLM_CONFIG.get('api_key'):
        logger.info('LLM 未配置，跳过自动分析')
        return 0

    # 清理卡住的任务
    _cleanup_stale_analyze_tasks()

    from app.services.bid_analyzer import analyze_notice

    # 排除已有 BidRequirement 的公告
    analyzed_ids = db.session.query(BidRequirement.notice_id).distinct().subquery()
    completed_task_ids = db.session.query(NoticeAnalyzeTask.notice_id).filter(
        NoticeAnalyzeTask.status.in_(['done', 'processing'])
    ).subquery()
    # 排除 retry_count >= 3 的公告（已连续失败 3 次，不再自动重试）
    max_retry_ids = db.session.query(NoticeAnalyzeTask.notice_id).filter(
        NoticeAnalyzeTask.retry_count >= 3
    ).subquery()
    pending = Notice.query.filter(
        Notice.doc_type == 'doci-bid',
        Notice.purchase_type == '物资',
        Notice.file_path.isnot(None),
        Notice.file_path != '',
        ~Notice.id.in_(db.session.query(analyzed_ids)),
        ~Notice.id.in_(db.session.query(completed_task_ids)),
        ~Notice.id.in_(db.session.query(max_retry_ids)),
    ).all()

    if not pending:
        logger.info('没有待分析的公告')
        return 0

    logger.info('开始自动分析 %d 条公告', len(pending))
    success = 0
    input_price = LLM_CONFIG.get('input_price_per_million', 1.0)
    output_price = LLM_CONFIG.get('output_price_per_million', 2.0)
    from app.services.bid_analyzer import _text_from_scan_cache, extract_notice_text
    for notice in pending:
        # LLM 调用可能耗时数十分钟（多块串行），提前释放 DB 连接归还池
        # 避免被 MySQL wait_timeout 踢掉后 rollback 时爆 2013
        # 下次 DB 操作会自动新建连接（pool_pre_ping 保证新连接有效）
        _notice_code = notice.project_code
        _notice_file_path = notice.file_path
        # 1) 先在持有连接时查完 text（扫描缓存 or zip 提取）
        try:
            text = _text_from_scan_cache(notice)
            if not text and _notice_file_path:
                text = extract_notice_text(_notice_file_path, max_chars=200000)
        except Exception as e:
            text = None
            logger.warning('提取 %s 文本失败: %s', _notice_code, e)
        # 2) 立即释放连接，后续 LLM 调用（可能 10+ 分钟）不占 DB 连接
        try:
            db.session.close()
        except Exception:
            pass
        try:
            # 把预提取的 text 传进去，analyze_notice 内部不再触 DB
            requirements, token_usage = analyze_notice(
                notice, LLM_CONFIG, pre_extracted_text=text
            )
            _save_requirements(notice, requirements)
            success += 1
            # 更新/创建 NoticeAnalyzeTask 记录 token 用量
            task = NoticeAnalyzeTask.query.filter_by(notice_id=notice.id).first()
            if task:
                task.status = 'done'
                task.current_step = '完成'
                task.progress_pct = 100
                task.saved = True
                task.result_json = None
                task.retry_count = 0  # 成功后重置
                task.total_prompt_tokens = (task.total_prompt_tokens or 0) + token_usage['prompt_tokens']
                task.total_completion_tokens = (task.total_completion_tokens or 0) + token_usage['completion_tokens']
                task.total_llm_calls = (task.total_llm_calls or 0) + token_usage['llm_calls']
                task.estimated_cost = (task.estimated_cost or 0) + (
                    token_usage['prompt_tokens'] / 1_000_000 * input_price +
                    token_usage['completion_tokens'] / 1_000_000 * output_price
                )
                task.finished_at = datetime.utcnow()
            else:
                task = NoticeAnalyzeTask(
                    notice_id=notice.id,
                    status='done',
                    current_step='完成',
                    progress_pct=100,
                    saved=True,
                    total_prompt_tokens=token_usage['prompt_tokens'],
                    total_completion_tokens=token_usage['completion_tokens'],
                    total_llm_calls=token_usage['llm_calls'],
                    estimated_cost=(
                        token_usage['prompt_tokens'] / 1_000_000 * input_price +
                        token_usage['completion_tokens'] / 1_000_000 * output_price
                    ),
                    finished_at=datetime.utcnow(),
                )
                db.session.add(task)
            db.session.commit()
            logger.info('自动分析成功: %s (%d 个分标, LLM %d 次)',
                        notice.project_code, len(requirements), token_usage['llm_calls'])
            time.sleep(1)
        except Exception as e:
            # rollback 可能因连接已死而再抛错，兜底 close 重建 session
            try:
                db.session.rollback()
            except Exception as rb_err:
                logger.warning('rollback 失败（连接可能已断开）: %s', rb_err)
                try:
                    db.session.close()
                except Exception:
                    pass
            logger.warning('自动分析失败: %s -> %s', _notice_code, e)
            # 创建/更新 NoticeAnalyzeTask 记录失败，防止反复重试
            try:
                task = NoticeAnalyzeTask.query.filter_by(notice_id=notice.id).first()
                if task:
                    task.status = 'error'
                    task.error_msg = str(e)[:1000]
                    task.retry_count = (task.retry_count or 0) + 1
                    task.finished_at = datetime.utcnow()
                else:
                    task = NoticeAnalyzeTask(
                        notice_id=notice.id,
                        status='error',
                        error_msg=str(e)[:1000],
                        retry_count=1,
                        finished_at=datetime.utcnow(),
                    )
                    db.session.add(task)
                db.session.commit()
                logger.info('已记录失败 (retry_count=%d): %s',
                            task.retry_count, notice.project_code)
            except Exception as e2:
                db.session.rollback()
                logger.warning('记录分析失败状态时出错: %s', e2)
            time.sleep(2)

    logger.info('自动分析完成: %d/%d 成功', success, len(pending))
    return success


# ---------------------------------------------------------------------------
# 路由
# ---------------------------------------------------------------------------

def _update_analyze_task(task_id, **fields):
    """原子更新 NoticeAnalyzeTask 字段（供后台线程使用）"""
    try:
        t = NoticeAnalyzeTask.query.get(task_id)
        if not t:
            return
        for k, v in fields.items():
            setattr(t, k, v)
        db.session.commit()
    except Exception as e:
        logger.warning('更新分析任务 #%d 状态失败: %s', task_id, e)
        db.session.rollback()


def _run_analyze(app, task_id, notice_id):
    """后台线程：执行 LLM 分析并写回任务状态"""
    from app.services.bid_analyzer import analyze_notice

    with app.app_context():
        task = NoticeAnalyzeTask.query.get(task_id)
        notice = Notice.query.get(notice_id)
        if not task or not notice:
            logger.warning('异步分析任务 #%s 或公告 #%s 已不存在，放弃执行', task_id, notice_id)
            return

        project_code = notice.project_code
        try:
            def _on_progress(step, pct):
                _update_analyze_task(task_id, current_step=step, progress_pct=pct)

            requirements, token_usage = analyze_notice(notice, LLM_CONFIG, on_progress=_on_progress)

            # 已有结果 → 仅缓存供对比；首次 → 自动保存
            has_existing = BidRequirement.query.filter_by(notice_id=notice.id).first() is not None
            saved = False
            if not has_existing:
                _save_requirements(notice, requirements)
                saved = True
                logger.info('异步分析公告 %s 完成并自动保存，共 %d 条', project_code, len(requirements))
            else:
                logger.info('异步分析公告 %s 完成（已有结果，缓存待对比），共 %d 条',
                            project_code, len(requirements))

            input_price = LLM_CONFIG.get('input_price_per_million', 1.0)
            output_price = LLM_CONFIG.get('output_price_per_million', 2.0)
            t = NoticeAnalyzeTask.query.get(task_id)
            if t:
                t.status = 'done'
                t.current_step = '完成'
                t.progress_pct = 100
                t.saved = saved
                t.result_json = None if saved else json.dumps(requirements, ensure_ascii=False)
                t.retry_count = 0
                t.total_prompt_tokens = (t.total_prompt_tokens or 0) + token_usage['prompt_tokens']
                t.total_completion_tokens = (t.total_completion_tokens or 0) + token_usage['completion_tokens']
                t.total_llm_calls = (t.total_llm_calls or 0) + token_usage['llm_calls']
                t.estimated_cost = (t.estimated_cost or 0) + (
                    token_usage['prompt_tokens'] / 1_000_000 * input_price +
                    token_usage['completion_tokens'] / 1_000_000 * output_price
                )
                t.finished_at = datetime.utcnow()
                db.session.commit()
        except Exception as e:
            logger.error('异步分析公告 %s 失败: %s', project_code, e)
            db.session.rollback()
            t = NoticeAnalyzeTask.query.get(task_id)
            if t:
                t.status = 'error'
                t.error_msg = str(e)[:1000]
                t.retry_count = (t.retry_count or 0) + 1
                t.finished_at = datetime.utcnow()
                try:
                    db.session.commit()
                except Exception:
                    db.session.rollback()


@bp.route('/api/notices/<int:notice_id>/analyze', methods=['POST'])
@login_required
def api_notice_analyze(notice_id):
    """异步触发 LLM 分析公告资质要求。

    立即返回任务信息；前端需调用 /analyze/status 轮询进度。
    - 同一公告若已有 processing 任务，返回现有任务（幂等）。
    - 完成后：首次分析自动保存到 BidRequirement；已有结果时仅缓存 result_json 供前端对比。
    """
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    if not LLM_CONFIG.get('api_key'):
        return jsonify({'error': 'LLM 未配置，请在 config.toml 中设置 [llm] api_key'}), 500

    # 幂等：同一 notice 正在分析中 → 直接返回现有任务
    existing = NoticeAnalyzeTask.query.filter_by(notice_id=notice.id).first()
    if existing and existing.status == 'processing':
        return jsonify({'success': True, 'task': existing.to_dict(), 'already_running': True})

    # 删除旧的已结束任务，重新创建
    if existing:
        db.session.delete(existing)
        try:
            db.session.commit()
        except Exception:
            db.session.rollback()

    user_id = current_user.id if current_user.is_authenticated else None
    task = NoticeAnalyzeTask(
        notice_id=notice.id,
        status='processing',
        current_step='准备分析...',
        progress_pct=0,
        user_id=user_id,
    )
    db.session.add(task)
    try:
        db.session.commit()
    except IntegrityError:
        # 竞态：另一请求已创建任务 → 返回最新状态
        db.session.rollback()
        task = NoticeAnalyzeTask.query.filter_by(notice_id=notice.id).first()
        if task:
            return jsonify({'success': True, 'task': task.to_dict(), 'already_running': True})
        return jsonify({'error': '任务创建冲突，请重试'}), 409

    app = current_app._get_current_object()
    t = threading.Thread(target=_run_analyze, args=(app, task.id, notice.id), daemon=True)
    t.start()
    logger.info('创建异步分析任务 #%d（公告 %s）', task.id, notice.project_code)
    return jsonify({'success': True, 'task': task.to_dict()})


@bp.route('/api/notices/<int:notice_id>/analyze/status')
@login_required
def api_notice_analyze_status(notice_id):
    """查询 LLM 分析任务状态（前端轮询使用）"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    task = NoticeAnalyzeTask.query.filter_by(notice_id=notice.id).first()
    if not task:
        return jsonify({'task': None})

    data = task.to_dict()
    # done 且未保存 → 附带 requirements 供前端对比
    if task.status == 'done' and not task.saved and task.result_json:
        try:
            data['requirements'] = json.loads(task.result_json)
        except json.JSONDecodeError:
            data['requirements'] = []
    return jsonify({'task': data})


@bp.route('/api/notices/<int:notice_id>/analyze/task', methods=['DELETE'])
@login_required
def api_notice_analyze_task_delete(notice_id):
    """删除分析任务记录（用户采纳或拒绝对比结果后调用）"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    task = NoticeAnalyzeTask.query.filter_by(notice_id=notice.id).first()
    if task:
        # processing 中的任务不允许删除
        if task.status == 'processing':
            return jsonify({'error': '任务正在运行中，无法删除'}), 400
        db.session.delete(task)
        db.session.commit()
    return jsonify({'success': True})


@bp.route('/api/notices/<int:notice_id>/requirements')
def api_notice_requirements(notice_id):
    """获取公告资质要求分析结果"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    reqs = BidRequirement.query.filter_by(notice_id=notice.id).all()
    return jsonify({
        'requirements': [r.to_dict() for r in reqs],
        'count': len(reqs),
    })


@bp.route('/api/notices/<int:notice_id>/requirements', methods=['POST'])
@login_required
def api_notice_requirements_save(notice_id):
    """保存（替换）公告资质要求分析结果

    保存成功后顺带清理 NoticeAnalyzeTask，避免前端下次载入时再弹对比 UI。
    """
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    data = request.get_json()
    if not data or 'requirements' not in data:
        return jsonify({'error': '缺少 requirements 数据'}), 400
    try:
        _save_requirements(notice, data['requirements'])
        saved = BidRequirement.query.filter_by(notice_id=notice.id).all()
        # 清理分析任务（避免下次刷新再显示对比）
        task = NoticeAnalyzeTask.query.filter_by(notice_id=notice.id).first()
        if task and task.status != 'processing':
            db.session.delete(task)
            db.session.commit()
        return jsonify({
            'success': True,
            'count': len(saved),
            'requirements': [r.to_dict() for r in saved],
        })
    except Exception as e:
        db.session.rollback()
        logger.error(f'保存资质要求失败 {notice_id}: {e}')
        return jsonify({'error': str(e)}), 500


@bp.route('/api/notices/analyze-pending', methods=['POST'])
@login_required
def api_analyze_pending():
    """后台批量分析所有未分析的公告"""
    if not LLM_CONFIG.get('api_key'):
        return jsonify({'error': 'LLM 未配置'}), 500

    analyzed_ids = db.session.query(BidRequirement.notice_id).distinct().subquery()
    count = Notice.query.filter(
        Notice.doc_type == 'doci-bid',
        Notice.purchase_type == '物资',
        Notice.file_path.isnot(None),
        Notice.file_path != '',
        ~Notice.id.in_(db.session.query(analyzed_ids))
    ).count()

    if count == 0:
        return jsonify({'success': True, 'message': '没有待分析的公告', 'pending': 0})

    if not _analyze_lock.acquire(blocking=False):
        return jsonify({'success': False, 'message': '批量分析任务正在运行中，请勿重复触发'}), 409

    app = current_app._get_current_object()

    def _run():
        try:
            with app.app_context():
                auto_analyze_pending_notices()
        finally:
            _analyze_lock.release()

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return jsonify({'success': True, 'message': f'已启动后台分析 {count} 条公告', 'pending': count})


# ---------------------------------------------------------------------------
# 程序化扫描路由（不调 LLM）
# ---------------------------------------------------------------------------

@bp.route('/api/notices/<int:notice_id>/scan', methods=['POST'])
@login_required
def api_notice_scan(notice_id):
    """扫描单个公告，提取分标/分包结构化数据（不调 LLM）"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    try:
        from app.analyzer import scan_notice
        cache = scan_notice(notice)
        return jsonify({
            'success': True,
            'scan': cache.to_dict(),
            'lot_count': cache.lot_count or 0,
        })
    except Exception as e:
        logger.error('扫描公告 %s 失败: %s', notice_id, e)
        return jsonify({'error': str(e)}), 500


@bp.route('/api/notices/scan-pending', methods=['POST'])
@login_required
def api_scan_pending():
    """后台批量扫描所有未扫描的公告"""
    scanned_ids = db.session.query(NoticeScanCache.notice_id).filter(
        NoticeScanCache.scan_status == 'done'
    ).subquery()
    count = Notice.query.filter(
        Notice.file_path.isnot(None),
        Notice.file_path != '',
        ~Notice.id.in_(db.session.query(scanned_ids))
    ).count()

    if count == 0:
        return jsonify({'success': True, 'message': '没有待扫描的公告', 'pending': 0})

    if not _scan_lock.acquire(blocking=False):
        return jsonify({'success': False, 'message': '批量扫描任务正在运行中，请勿重复触发'}), 409

    app = current_app._get_current_object()

    def _run():
        try:
            with app.app_context():
                from app.analyzer import scan_all_pending
                scan_all_pending()
        finally:
            _scan_lock.release()

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return jsonify({'success': True, 'message': f'已启动后台扫描 {count} 条公告', 'pending': count})


@bp.route('/api/notices/<int:notice_id>/lots')
def api_notice_lots(notice_id):
    """获取公告的分标/分包结构化数据"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    lots = NoticeLot.query.filter_by(notice_id=notice.id).all()
    result = []
    for lot in lots:
        lot_dict = lot.to_dict()
        lot_dict['packages'] = [p.to_dict() for p in lot.packages.all()]
        result.append(lot_dict)
    return jsonify({
        'lots': result,
        'count': len(result),
        'scan': notice.scan_cache.to_dict() if notice.scan_cache else None,
    })


@bp.route('/api/notices/<int:notice_id>/scan-status')
def api_notice_scan_status(notice_id):
    """获取公告扫描状态"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    cache = NoticeScanCache.query.filter_by(notice_id=notice.id).first()
    if not cache:
        return jsonify({'scan_status': 'not_scanned'})
    return jsonify(cache.to_dict())


# ---------------------------------------------------------------------------
# 统一分标信息 API
# ---------------------------------------------------------------------------

@bp.route('/api/notices/<int:notice_id>/lot-info')
@login_required
def api_notice_lot_info(notice_id):
    """获取统一的分标信息列表（合并扫描器 + LLM 分析结果）。

    返回每个分标的：编号、名称、分包列表、投标人类型、采购信息、其它要求。
    数据来源优先级：扫描器（NoticeLot） > LLM（BidRequirement）。
    """
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()

    # ------------------------------------------------------------------
    # 所有只读查询先执行，避免 commit 后 expire_on_commit 触发
    # SQLAlchemy 2.x 偶发的 _indexes_for_keys NotImplementedError
    # （commit → expire → 后续 ORM 查询首次进入 _instance_processor 时
    #  statement cache 有概率被污染）
    # ------------------------------------------------------------------
    # 1. 扫描器数据
    lots = NoticeLot.query.filter_by(notice_id=notice.id).all()
    # 2. LLM 数据
    reqs = BidRequirement.query.filter_by(notice_id=notice.id).all()
    # 3. 扫描缓存
    scan = notice.scan_cache

    # 4. 当前企业的下载任务状态（分标级别）—— 涉及写入（超时回退）
    dl_query = BidDownloadTask.query.filter_by(notice_id=notice.id)
    if not current_user.is_super_admin:
        eid = current_user.enterprise_id
        dl_query = dl_query.filter_by(enterprise_id=eid) if eid else dl_query.filter(BidDownloadTask.enterprise_id.is_(None))
    dl_tasks = dl_query.all()
    # 超时检测：processing 超过 10 分钟回退为 pending
    _TIMEOUT_MINUTES = 10
    _now = datetime.utcnow()
    _need_commit = False
    for _t in dl_tasks:
        if _t.status == 'processing' and _t.request_time:
            if (_now - _t.request_time).total_seconds() > _TIMEOUT_MINUTES * 60:
                _t.status = 'pending'
                _need_commit = True
    if _need_commit:
        db.session.commit()
    dl_by_lot = {}        # lot_id -> list of task dicts
    dl_by_lot_code = {}   # lot_code -> list of task dicts（兜底给 lot_id=None 的虚拟分标）
    for t in dl_tasks:
        td = t.to_dict()
        entry = {
            'id': td['id'], 'status': td['status'],
            'request_time': td['request_time'],
            'unzip_task_id': td['unzip_task_id'],
        }
        if t.lot_id is not None:
            dl_by_lot.setdefault(t.lot_id, []).append(entry)
        code = (t.lot_code or '').strip()
        if code:
            dl_by_lot_code.setdefault(code, []).append(entry)

    # 构建 LLM 数据索引
    req_by_code = {}   # lot_code -> list[BidRequirement]
    req_by_name = {}   # material_name -> list[BidRequirement]
    req_by_pkg = {}    # (lot_code, contract_package) -> BidRequirement（包级别精确匹配）
    for r in reqs:
        code = (r.lot_code or '').strip()
        name = (r.material_name or '').strip()
        pkg  = (r.contract_package or '').strip()
        if code:
            req_by_code.setdefault(code, []).append(r)
        if name:
            req_by_name.setdefault(name, []).append(r)
        if code and pkg:
            req_by_pkg[(code, pkg)] = r

    result = []
    matched_req_codes = set()  # 已匹配的 lot_code

    for lot in lots:
        lot_dict = lot.to_dict()
        lot_dict['packages'] = [p.to_dict() for p in lot.packages.all()]
        # 附加下载任务状态
        lot_dict['dl_tasks'] = dl_by_lot.get(lot.id, [])

        # 给每个包附加 LLM 资质要求（按包名精确匹配 contract_package）
        for pkg_dict in lot_dict['packages']:
            pkg_name = pkg_dict.get('package_name', '')
            r = req_by_pkg.get((lot.lot_code, pkg_name)) or req_by_pkg.get((lot.lot_name, pkg_name))
            if r:
                pkg_dict['bidder_type']             = r.bidder_type or ''
                pkg_dict['performance_requirement'] = r.performance_requirement or ''
                pkg_dict['license_requirement']     = r.license_requirement or ''
                pkg_dict['test_report_requirement'] = r.test_report_requirement or ''
                pkg_dict['qualification_requirement'] = r.qualification_requirement or ''
                pkg_dict['other_requirement']       = r.other_requirement or ''

        # 采购信息摘要
        lot_dict['procurement_info'] = _build_procurement_info(lot_dict)

        # 合并 LLM 数据（分标级别：bidder_type / other_requirements）
        # 匹配顺序：scanner.lot_code → scanner.lot_name（应对 scanner='1' vs LLM='标1' 的情形）
        matched_reqs = (req_by_code.get(lot.lot_code, [])
                        or req_by_code.get(lot.lot_name, [])
                        or req_by_name.get(lot.lot_name, []))
        if matched_reqs:
            matched_req_codes.add(lot.lot_code)
            matched_req_codes.add(lot.lot_name)
            llm = _merge_llm_reqs(matched_reqs)
            # 投标人类型：扫描器优先，LLM 补充
            if not lot_dict['bidder_type'] and llm.get('bidder_type'):
                lot_dict['bidder_type'] = llm['bidder_type']
            # 其它要求：合并扫描器 + LLM
            lot_reqs = lot_dict.get('other_requirements') or {}
            for k, v in llm.get('requirements', {}).items():
                if k not in lot_reqs or not lot_reqs[k]:
                    lot_reqs[k] = v
            lot_dict['other_requirements'] = lot_reqs

        result.append(lot_dict)

    # 4. LLM 中有但扫描器没有的分标（补充）
    for r in reqs:
        code = (r.lot_code or '').strip()
        name = (r.material_name or '').strip()
        if code in matched_req_codes or name in matched_req_codes:
            continue
        matched_req_codes.add(code)
        matched_req_codes.add(name)
        # 构建虚拟分标记录
        llm = _merge_llm_reqs(req_by_code.get(code, [r]))
        # 跳过完全空的 LLM 记录（典型来源：LLM 对无法结构化提取的公告
        # 按 prompt 兜底输出 lot_code="通用" 但所有字段都为空）
        if not (llm.get('bidder_type') or '').strip() and not llm.get('requirements'):
            continue
        result.append({
            'id': None,
            'lot_code': code,
            'lot_name': name,
            'package_count': 0,
            'item_count': 0,
            'material_categories': [],
            'voltage_levels': '',
            'bidder_type': llm.get('bidder_type', ''),
            'other_requirements': llm.get('requirements', {}),
            'packages': [],
            'procurement_info': '',
            'source': 'llm',
            # 按 lot_code 回填（BidDownloadTask.lot_id=None 但 lot_code 相同）
            'dl_tasks': dl_by_lot_code.get(code, []),
        })

    # 是否可创建下载任务（公告类型 + 截止时间 + 非系统管理员）
    can_bid_dl = (notice.notice_type_name or '').strip() == '招标公告'
    bid_expired = notice.bid_doc_sell_end is not None and notice.bid_doc_sell_end < cn_now_naive()
    is_super_admin = current_user.is_authenticated and current_user.is_super_admin

    if is_super_admin:
        can_bid_dl = False
        bid_dl_reason = '系统管理员不参与投标，不可创建下载任务'
    elif bid_expired:
        bid_dl_reason = '招标文件获取已截止'
    elif not can_bid_dl:
        bid_dl_reason = '非招标公告，不支持标书下载'
    else:
        bid_dl_reason = ''

    return jsonify({
        'lots': result,
        'count': len(result),
        'scan': scan.to_dict() if scan else None,
        'has_llm': len(reqs) > 0,
        'can_bid_dl': can_bid_dl and not bid_expired and not is_super_admin,
        'bid_dl_reason': bid_dl_reason,
    })


def _build_procurement_info(lot_dict):
    """从分标数据构建采购信息摘要文本。"""
    parts = []
    cats = lot_dict.get('material_categories', [])
    if cats:
        cats_text = ', '.join(cats[:5])
        if len(cats) > 5:
            cats_text += f'等{len(cats)}类'
        parts.append(cats_text)
    if lot_dict.get('item_count'):
        parts.append(f"{lot_dict['item_count']}行")
    if lot_dict.get('voltage_levels'):
        parts.append(lot_dict['voltage_levels'])
    pkgs = lot_dict.get('packages', [])
    if pkgs:
        dates = set()
        for p in pkgs:
            if p.get('delivery_start'):
                dates.add(p['delivery_start'])
            if p.get('delivery_end'):
                dates.add(p['delivery_end'])
        if dates:
            sorted_dates = sorted(dates)
            parts.append(f"交货:{sorted_dates[0]}~{sorted_dates[-1]}" if len(sorted_dates) > 1 else f"交货:{sorted_dates[0]}")
    # 回退：需求一览表的采购内容存在 other_requirements.procurement 中
    if not parts:
        reqs = lot_dict.get('other_requirements') or {}
        procurement = reqs.get('procurement', '')
        if procurement:
            parts.append(procurement)
    return ' | '.join(parts)


def _merge_llm_reqs(req_list):
    """合并多条 BidRequirement 记录（同分标可能有多个分包）。"""
    bidder_type = ''
    reqs = {}
    for r in req_list:
        bt = (r.bidder_type or '').strip()
        if len(bt) > len(bidder_type):
            bidder_type = bt
        for key, field in [('performance', 'performance_requirement'),
                           ('license', 'license_requirement'),
                           ('test_report', 'test_report_requirement'),
                           ('certification', 'qualification_requirement'),
                           ('other', 'other_requirement')]:
            val = (getattr(r, field, '') or '').strip()
            if val and (key not in reqs or len(val) > len(reqs[key])):
                reqs[key] = val
    return {'bidder_type': bidder_type, 'requirements': reqs}
