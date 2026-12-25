"""标书下载任务路由"""

import logging
import os
import re
import shutil
import tempfile
import threading
import unicodedata
import zipfile
from datetime import datetime

from flask import Blueprint, abort, current_app, jsonify, render_template, request, send_file
from flask_login import current_user, login_required
from sqlalchemy.orm import joinedload

from app import db
from app.config import BID_DOWNLOAD_CONFIG, PORTAL_PUBLIC_MODE
from app.config import UNZIP_CONFIG
from app.models import BidDownloadTask, Enterprise, Notice, NoticeLot, UnzipTask, STATUS_ACTIVE
from app.services.chunked_upload import (
    ChunkedUploadError, ChunkedUploadForbidden, ChunkedUploadNotFound,
)
from app.utils.permissions import scope_query
from app.utils.time_helpers import cn_now_naive
from app.utils.zip_helpers import compute_extract_zip_name

logger = logging.getLogger(__name__)

bp = Blueprint('bid_downloads', __name__)


@bp.before_request
def _block_public_bid_callback():
    if not current_app.config.get('PORTAL_PUBLIC_MODE', PORTAL_PUBLIC_MODE):
        return None
    path = request.path or ''
    if path.startswith('/api/bid-download/tasks/callback'):
        resp = jsonify({
            'code': 'PUBLIC_UPLOAD_DISABLED',
            'message': '公网官网已关闭标书文件回传通道，请通过弈举投标助手直传企业内网工作站',
        })
        resp.status_code = 410
        resp.headers['Cache-Control'] = 'no-store'
        return resp
    return None


def _allowed_zip_file(filename):
    if not filename or '.' not in filename:
        return False
    allowed = BID_DOWNLOAD_CONFIG['allowed_extensions']
    if '*' in allowed:
        return True
    ext = filename.rsplit('.', 1)[1].lower()
    return ext in allowed


def _safe_filename(filename):
    """生成安全的磁盘文件名，保留中文字符（替代 secure_filename）"""
    # NFC 标准化
    filename = unicodedata.normalize('NFC', filename)
    # 只保留字母、数字、中文、下划线、连字符、点号
    filename = re.sub(r'[^\w\u4e00-\u9fff.\-]', '_', filename)
    # 去除连续下划线
    filename = re.sub(r'_+', '_', filename).strip('_')
    return filename or 'upload'


def _get_owned_task(task_id):
    """获取标书下载任务并校验企业权限（super_admin 绕过）"""
    task = BidDownloadTask.query.get_or_404(task_id)
    if current_user.is_authenticated and not current_user.is_super_admin:
        if task.enterprise_id and task.enterprise_id != current_user.enterprise_id:
            abort(403)
    return task


@bp.route('/bid-downloads')
@login_required
def bid_downloads_page():
    """标书下载任务管理页"""
    enterprises = []
    if current_user.is_super_admin:
        enterprises = Enterprise.query.filter(Enterprise.status == STATUS_ACTIVE)\
            .order_by(Enterprise.name.asc()).all()
    return render_template('bid_downloads.html', enterprises=enterprises)


@bp.route('/api/notices/<int:notice_id>/bid-download-tasks', methods=['POST'])
@login_required
def api_create_bid_download_task(notice_id):
    """从公告分标行创建标书下载任务"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    if (notice.notice_type_name or '').strip() != '招标公告':
        return jsonify({'error': '仅招标公告支持标书下载'}), 400
    if notice.bid_doc_sell_end and notice.bid_doc_sell_end < cn_now_naive():
        return jsonify({'error': '招标文件获取已截止，无法创建下载任务'}), 400

    payload = request.get_json(silent=True) or {}
    lot_id = payload.get('lot_id')
    lot = None
    if lot_id is not None:
        try:
            lot_id = int(lot_id)
        except (TypeError, ValueError):
            return jsonify({'error': 'lot_id 参数错误'}), 400
        lot = NoticeLot.query.filter_by(id=lot_id, notice_id=notice.id).first()
        if not lot:
            return jsonify({'error': '分标不存在或不属于当前公告'}), 404

    lot_code = (payload.get('lot_code') or (lot.lot_code if lot else '') or '').strip()
    lot_name = (payload.get('lot_name') or (lot.lot_name if lot else '') or '').strip()
    package_name = (payload.get('package_name') or '').strip()
    if not package_name and lot:
        package_names = [p.package_name.strip() for p in lot.packages.all() if p.package_name and p.package_name.strip()]
        package_name = '、'.join(package_names)
    if not package_name:
        package_name = lot_name or lot_code
    if not package_name:
        return jsonify({'error': '分包名称不能为空'}), 400

    task = BidDownloadTask(
        notice_id=notice.id,
        lot_id=lot.id if lot else None,
        project_code=(notice.project_code or '').strip() or str(notice.notice_id),
        project_name=notice.project_name,
        lot_code=lot_code,
        lot_name=lot_name,
        package_name=package_name,
        notice_type_name=notice.notice_type_name,
        status='pending',
        user_id=current_user.id,
        enterprise_id=current_user.enterprise_id,
    )
    db.session.add(task)
    db.session.commit()
    return jsonify({'success': True, 'task_id': task.id, 'task': task.to_dict()})


@bp.route('/api/notices/<int:notice_id>/bid-download-tasks/batch', methods=['POST'])
@login_required
def api_create_bid_download_tasks_batch(notice_id):
    """为公告所有分标批量创建标书下载任务"""
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    if (notice.notice_type_name or '').strip() != '招标公告':
        return jsonify({'error': '仅招标公告支持标书下载'}), 400
    if notice.bid_doc_sell_end and notice.bid_doc_sell_end < cn_now_naive():
        return jsonify({'error': '招标文件获取已截止，无法创建下载任务'}), 400

    lots = NoticeLot.query.filter_by(notice_id=notice.id).all()
    if not lots:
        return jsonify({'error': '该公告无分标信息'}), 400

    created = []
    for lot in lots:
        package_names = [p.package_name.strip() for p in lot.packages.all()
                        if p.package_name and p.package_name.strip()]
        package_name = '、'.join(package_names) if package_names else (lot.lot_name or lot.lot_code or '')
        if not package_name:
            continue
        task = BidDownloadTask(
            notice_id=notice.id,
            lot_id=lot.id,
            project_code=(notice.project_code or '').strip() or str(notice.notice_id),
            project_name=notice.project_name,
            lot_code=lot.lot_code,
            lot_name=lot.lot_name,
            package_name=package_name,
            notice_type_name=notice.notice_type_name,
            status='pending',
            user_id=current_user.id,
            enterprise_id=current_user.enterprise_id,
        )
        db.session.add(task)
        created.append(task)

    if not created:
        return jsonify({'error': '无有效分标可创建下载任务'}), 400

    db.session.commit()
    return jsonify({
        'success': True,
        'count': len(created),
        'task_ids': [t.id for t in created],
    })


@bp.route('/api/bid-download/tasks')
@login_required
def api_bid_download_tasks():
    """获取标书下载任务列表（按企业过滤，支持关键词搜索和分页）"""
    query = scope_query(BidDownloadTask.query, BidDownloadTask.enterprise_id)
    # super_admin 可按企业筛选
    if current_user.is_super_admin:
        ent_id = request.args.get('enterprise_id', type=int)
        if ent_id:
            query = query.filter(BidDownloadTask.enterprise_id == ent_id)

    # 状态筛选
    _status = request.args.get('status', '').strip()
    if _status:
        query = query.filter(BidDownloadTask.status == _status)

    # 关键词搜索
    _keyword = request.args.get('keyword', '').strip()
    if _keyword:
        # 项目名称、分标名称模糊搜索
        like_kw = f'%{_keyword}%'
        keyword_filter = db.or_(
            BidDownloadTask.project_name.like(like_kw),
            BidDownloadTask.lot_name.like(like_kw),
        )
        # 项目编号、分标编号精确搜索
        exact_filter = db.or_(
            BidDownloadTask.project_code == _keyword,
            BidDownloadTask.lot_code == _keyword,
        )
        query = query.filter(db.or_(keyword_filter, exact_filter))

    # 按创建时间倒序
    query = query.order_by(BidDownloadTask.request_time.desc())

    # 分页
    _page = request.args.get('page', 1, type=int)
    _per_page = request.args.get('per_page', 20, type=int)
    _per_page = min(max(_per_page, 5), 200)
    _total = query.count()
    tasks = (query
             .options(joinedload(BidDownloadTask.notice))
             .options(joinedload(BidDownloadTask.unzip_task))
             .offset((_page - 1) * _per_page)
             .limit(_per_page)
             .all())

    # 超时检测：processing 超过 10 分钟回退为 pending
    _TIMEOUT_MINUTES = 10
    now = datetime.utcnow()
    for t in tasks:
        if t.status == 'processing' and t.request_time:
            elapsed = (now - t.request_time).total_seconds()
            if elapsed > _TIMEOUT_MINUTES * 60:
                t.status = 'pending'
                logger.info('标书下载任务 #%d 超时(%ds)，回退为 pending', t.id, int(elapsed))
    # 客户端拉取 pending 任务时，自动标记为 processing（防止重复拉取）
    # 仅客户端请求执行此逻辑，网页请求只读不写
    _is_client = (request.headers.get('X-Client-Type', '').lower() == 'desktop'
                  or 'python-requests' in request.headers.get('User-Agent', ''))
    if _status == 'pending' and _is_client:
        for t in tasks:
            if t.status == 'pending':
                t.status = 'processing'
                logger.info('标书下载任务 #%d 被客户端拉取，标记为 processing', t.id)
    db.session.commit()
    return jsonify({
        'tasks': [t.to_dict() for t in tasks],
        'total': _total,
        'page': _page,
        'per_page': _per_page,
        'total_pages': max(1, (_total + _per_page - 1) // _per_page),
    })


@bp.route('/api/bid-download/tasks/<int:task_id>/file')
@login_required
def api_bid_download_task_file(task_id):
    """下载已回调上传的标书 ZIP（completed 或带 zip 的 failed 均可下载）"""
    task = _get_owned_task(task_id)
    if task.status not in ('completed', 'partial_success', 'failed'):
        abort(404)
    if not task.zip_path or not os.path.isfile(task.zip_path):
        abort(404)
    download_name = task.zip_filename or os.path.basename(task.zip_path)
    return send_file(task.zip_path, as_attachment=True, download_name=download_name)


@bp.route('/api/bid-download/tasks/<int:task_id>/extracted')
@login_required
def api_bid_download_task_extracted(task_id):
    """下载解压后的文件（打包为 ZIP）"""
    task = _get_owned_task(task_id)
    if task.status not in ('completed', 'partial_success', 'failed') or not task.unzip_task_id:
        abort(404)
    unzip_task = UnzipTask.query.get(task.unzip_task_id)
    if not unzip_task or not unzip_task.extract_folder or not os.path.isdir(unzip_task.extract_folder):
        abort(404)
    # 将解压目录打包为临时 ZIP
    download_name = compute_extract_zip_name(
        unzip_task.original_filename, unzip_task.extract_folder
    )
    tmp_dir = tempfile.mkdtemp(prefix='bid_dl_')
    tmp_zip = os.path.join(tmp_dir, download_name)
    try:
        with zipfile.ZipFile(tmp_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
            for root, dirs, files in os.walk(unzip_task.extract_folder):
                for f in files:
                    full = os.path.join(root, f)
                    arc = os.path.relpath(full, unzip_task.extract_folder)
                    zf.write(full, arc)
        return send_file(tmp_zip, as_attachment=True, download_name=download_name)
    finally:
        # 延迟清理临时文件（send_file 需要文件存在直到传输完成）
        def _cleanup():
            import time
            time.sleep(5)
            shutil.rmtree(tmp_dir, ignore_errors=True)
        threading.Thread(target=_cleanup, daemon=True).start()


def _build_download_save_path(task, original_name):
    """根据公告发布日期 + task_id 生成下载文件落地路径，并确保父目录存在。"""
    safe_name = _safe_filename(original_name)
    if not safe_name.lower().endswith('.zip'):
        safe_name += '.zip'
    stamp = datetime.utcnow().strftime('%Y%m%d_%H%M%S')
    save_name = f'{task.id}_{stamp}_{safe_name}'
    publish_date = (
        task.notice.publish_time.strftime('%Y-%m-%d')
        if task.notice and task.notice.publish_time else 'unknown'
    )
    save_dir = os.path.join(BID_DOWNLOAD_CONFIG['upload_dir'], publish_date, '标书')
    os.makedirs(save_dir, exist_ok=True)
    return os.path.join(save_dir, save_name)


def _finalize_download_task(task, save_path, original_name, *, status='completed', message=''):
    """下载任务的业务终态：更新 task 字段 + 创建 UnzipTask + 启动解压。

    此函数同时被单次上传（`/callback`）和分片上传（`/callback/complete`）调用，
    保证两条路径对 DB / 磁盘的影响 100% 一致。
    前置要求：`save_path` 已是最终落定的 ZIP 文件，调用方已搬运完成。

    参数:
      status : 最终任务状态，默认 'completed'；客户端侦测到部分批次失败但仍有产物时可传 'partial_success'，
               此时依然保存 zip + 建解压任务，任务展示为部分成功；完全失败可传 'failed'。
      message: 回传消息文本（如 "已下载 6/8 个分包；失败批次 2"），写入 task.error_msg
               作为状态说明；成功场景同样可写，用来展示分包数。
    """
    now = datetime.utcnow()
    task.status = status
    task.callback_time = now
    task.complete_time = now
    task.zip_filename = original_name
    task.zip_path = save_path
    task.zip_size = os.path.getsize(save_path)
    task.error_msg = message or None

    # 自动创建解压任务
    extract_stamp = now.strftime('%Y%m%d_%H%M%S')
    extract_folder = os.path.join(UNZIP_CONFIG['extract_dir'], f'bid_{task.id}_{extract_stamp}')
    os.makedirs(extract_folder, exist_ok=True)
    unzip_task = UnzipTask(
        original_filename=original_name,
        archive_name=os.path.basename(save_path),
        archive_size=os.path.getsize(save_path),
        extract_folder=extract_folder,
        user_id=task.user_id,
        enterprise_id=task.enterprise_id,
    )
    db.session.add(unzip_task)
    db.session.flush()
    task.unzip_task_id = unzip_task.id
    db.session.commit()
    logger.info(
        '标书下载任务 #%d 回调完成(%s): %s (%d bytes), 解压任务 #%d | %s',
        task.id, status, original_name, task.zip_size, unzip_task.id, message or '-',
    )

    # 后台线程执行解压
    from app.routes.unzip import _do_extract
    app = current_app._get_current_object()
    t = threading.Thread(
        target=_do_extract, args=(app, unzip_task.id, save_path, extract_folder)
    )
    t.daemon = True
    t.start()
    return unzip_task


def _handle_status_only_callback(task, status_field, error_msg):
    """处理仅上报状态（failed / not_downloadable）的回调。"""
    now = datetime.utcnow()
    task.status = status_field
    task.callback_time = now
    task.complete_time = now
    task.error_msg = error_msg
    db.session.commit()
    logger.info('标书下载任务 #%d 回调 %s: %s', task.id, status_field, error_msg)
    return jsonify({'success': True, 'task_id': task.id, 'status': status_field})


@bp.route('/api/bid-download/tasks/callback', methods=['POST'])
@login_required
def api_bid_download_callback():
    """接收下载完成通知并上传 ZIP 包（单次上传，适合小文件 < 50 MB）。

    大文件请用分片上传接口 (/api/bid-download/tasks/callback/init|chunk|complete)。
    此接口保留用于：
      1. 小文件快速上传（少一次 round-trip）；
      2. 仅上报 failed / not_downloadable 状态（无文件）；
      3. 部分失败上报：status=failed + 带文件 —— 保留 zip 让用户仍可下载已得到的分包；
      4. 兼容旧版桌面客户端。

    新增字段（客户端可选携带）：
      message       : 结果描述文本（如 "已下载 6/8 个分包；失败批次 2"），写入 error_msg；
      package_count : 本次实际下载的分包数量（仅附在 message 末尾展示，当前不单独建列）。
    """
    task_id = request.form.get('task_id', type=int)
    if not task_id:
        return jsonify({'error': '缺少 task_id'}), 400
    task = BidDownloadTask.query.get(task_id)
    if not task:
        return jsonify({'error': 'task 不存在'}), 404

    status_field = request.form.get('status', '').strip()
    # message：优先读新字段，回退到 error_msg（兼容老客户端的 status=failed 上报）
    form_message = (request.form.get('message') or '').strip()
    form_error_msg = (request.form.get('error_msg') or '').strip()
    result_message = form_message or form_error_msg
    package_count_raw = (request.form.get('package_count') or '').strip()
    try:
        package_count = int(package_count_raw) if package_count_raw else 0
    except (TypeError, ValueError):
        package_count = 0

    # 不可下载：仅上报状态（无文件）
    if status_field == 'not_downloadable':
        return _handle_status_only_callback(
            task, 'not_downloadable', result_message or '不可下载',
        )

    # 无文件的失败上报：按原路径处理（完全失败，无 zip 可存）
    if status_field == 'failed' and 'file' not in request.files:
        return _handle_status_only_callback(
            task, 'failed', result_message or '下载失败',
        )

    # 带文件的 completed / partial_success / failed：走文件保存 + 终态落库
    if 'file' not in request.files:
        return jsonify({'error': '缺少 zip 文件'}), 400
    upload = request.files['file']
    if not upload or not upload.filename:
        return jsonify({'error': '文件名为空'}), 400
    if not _allowed_zip_file(upload.filename):
        return jsonify({'error': '仅支持 zip 文件'}), 400

    if status_field == 'failed':
        final_status = 'failed'
    elif status_field == 'partial_success':
        final_status = 'partial_success'
    else:
        final_status = 'completed'
    original_name = upload.filename
    save_path = _build_download_save_path(task, original_name)
    try:
        upload.save(save_path)
    except Exception as e:
        logger.error('标书下载任务 #%d 文件保存失败: %s', task.id, e)
        task.status = 'failed'
        task.error_msg = f'文件保存失败: {e}'
        task.callback_time = datetime.utcnow()
        db.session.commit()
        return jsonify({'error': '文件保存失败'}), 500

    unzip_task = _finalize_download_task(
        task, save_path, original_name,
        status=final_status,
        message=result_message,
    )
    return jsonify({
        'success': True,
        'task_id': task.id,
        'unzip_task_id': unzip_task.id,
        'status': final_status,
        'package_count': package_count,
    })


# ---------------------------------------------------------------------------
# 分片上传接口（大文件下载回调用）
# ---------------------------------------------------------------------------
# 客户端流程：
#   1. POST /api/bid-download/tasks/callback/init      - 传 task_id / filename /
#                                                         file_size / total_chunks / file_md5
#   2. POST /api/bid-download/tasks/callback/chunk * N - 循环传分片
#      （可随时用 /callback/status/<upload_id> 查已收分片，支持断点续传）
#   3. POST /api/bid-download/tasks/callback/complete  - 合并 + MD5 校验 + 建 UnzipTask
# 仍使用 Session 鉴权（@login_required）。详见 app/services/chunked_upload.py。


@bp.route('/api/bid-download/tasks/callback/init', methods=['POST'])
@login_required
def api_bid_download_callback_init():
    """初始化下载回调的分片上传会话，返回 upload_id。"""
    data = request.get_json(silent=True) or {}
    try:
        task_id = int(data.get('task_id', 0))
    except (TypeError, ValueError):
        return jsonify({'error': 'task_id 必须为整数'}), 400
    if not task_id:
        return jsonify({'error': '缺少 task_id'}), 400
    task = BidDownloadTask.query.get(task_id)
    if not task:
        return jsonify({'error': 'task 不存在'}), 404

    filename = (data.get('filename') or '').strip()
    if not filename or not _allowed_zip_file(filename):
        return jsonify({'error': '文件名不合法或类型不支持'}), 400
    try:
        file_size = int(data.get('file_size', 0))
        total_chunks = int(data.get('total_chunks', 0))
    except (TypeError, ValueError):
        return jsonify({'error': 'file_size / total_chunks 必须为整数'}), 400
    file_md5 = (data.get('file_md5') or '').strip()

    try:
        upload_id = current_app.chunked_uploader.init_session(
            user_id=current_user.id,
            namespace='bid_download',
            filename=filename,
            file_size=file_size,
            total_chunks=total_chunks,
            file_md5=file_md5,
            extra_meta={'task_id': task.id},
        )
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400
    return jsonify({'success': True, 'upload_id': upload_id, 'task_id': task.id})


@bp.route('/api/bid-download/tasks/callback/chunk', methods=['POST'])
@login_required
def api_bid_download_callback_chunk():
    """上传单个分片。Form: upload_id + chunk_index + chunk(file)。"""
    upload_id = (request.form.get('upload_id') or '').strip()
    try:
        chunk_index = int(request.form.get('chunk_index', ''))
    except (TypeError, ValueError):
        return jsonify({'error': 'chunk_index 非法'}), 400
    if 'chunk' not in request.files:
        return jsonify({'error': '缺少 chunk 文件'}), 400

    try:
        received = current_app.chunked_uploader.save_chunk(
            upload_id=upload_id,
            chunk_index=chunk_index,
            chunk_storage=request.files['chunk'],
            user_id=current_user.id,
        )
    except ChunkedUploadNotFound as e:
        return jsonify({'error': str(e)}), 404
    except ChunkedUploadForbidden as e:
        return jsonify({'error': str(e)}), 403
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400
    return jsonify({'success': True, 'chunk_index': chunk_index, 'received': received})


@bp.route('/api/bid-download/tasks/callback/status/<upload_id>')
@login_required
def api_bid_download_callback_status(upload_id):
    """查询上传会话状态（断点续传用）。"""
    try:
        info = current_app.chunked_uploader.get_status(upload_id, current_user.id)
    except ChunkedUploadNotFound as e:
        return jsonify({'error': str(e)}), 404
    except ChunkedUploadForbidden as e:
        return jsonify({'error': str(e)}), 403
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400
    return jsonify({'success': True, **info})


@bp.route('/api/bid-download/tasks/callback/complete', methods=['POST'])
@login_required
def api_bid_download_callback_complete():
    """合并分片 + 校验 MD5，搬运到业务目录，触发终态。

    JSON 字段:
      upload_id     : 必填，分片上传会话 ID
      status        : 最终任务状态，默认 'completed'；部分失败可传 'failed'（保留 zip 但标 failed）
      message       : 结果描述文本，写入 task.error_msg（如 "已下载 6/8 个分包"）
      error_msg     : 兼容字段；status=failed 时若未提供 message 则回退到此
      package_count : 本次实际下载的分包数量（仅用于响应回显）
    """
    data = request.get_json(silent=True) or {}
    upload_id = (data.get('upload_id') or '').strip()
    if not upload_id:
        return jsonify({'error': '缺少 upload_id'}), 400

    raw_status = (data.get('status') or 'completed').strip().lower()
    if raw_status == 'failed':
        final_status = 'failed'
    elif raw_status == 'partial_success':
        final_status = 'partial_success'
    else:
        final_status = 'completed'
    result_message = (
        (data.get('message') or '').strip()
        or (data.get('error_msg') or '').strip()
    )
    try:
        package_count = int(data.get('package_count') or 0)
    except (TypeError, ValueError):
        package_count = 0

    try:
        merged_path, session = current_app.chunked_uploader.complete(
            upload_id, current_user.id
        )
    except ChunkedUploadNotFound as e:
        return jsonify({'error': str(e)}), 404
    except ChunkedUploadForbidden as e:
        return jsonify({'error': str(e)}), 403
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400

    # 从 session extra_meta 里拿回 task_id
    extra = session.get('extra_meta') or {}
    task_id = extra.get('task_id')
    task = BidDownloadTask.query.get(task_id) if task_id else None
    if not task:
        # 任务可能已被删除 —— 丢弃合并文件，不创建僵尸记录
        try:
            merged_path.unlink(missing_ok=True)
        except Exception:
            pass
        return jsonify({'error': '关联的下载任务不存在'}), 404

    original_name = session['filename']
    save_path = _build_download_save_path(task, original_name)
    try:
        os.replace(str(merged_path), save_path)
    except Exception as e:
        logger.exception('标书下载任务 #%d 搬运合并文件失败: %s', task.id, e)
        try:
            merged_path.unlink(missing_ok=True)
        except Exception:
            pass
        task.status = 'failed'
        task.error_msg = f'文件搬运失败: {e}'
        task.callback_time = datetime.utcnow()
        db.session.commit()
        return jsonify({'error': '文件搬运失败'}), 500

    try:
        unzip_task = _finalize_download_task(
            task, save_path, original_name,
            status=final_status,
            message=result_message,
        )
    except Exception as e:
        logger.exception('标书下载任务 #%d 终态处理失败: %s', task.id, e)
        try:
            os.remove(save_path)
        except Exception:
            pass
        return jsonify({'error': f'创建解压任务失败: {e}'}), 500

    return jsonify({
        'success': True,
        'task_id': task.id,
        'unzip_task_id': unzip_task.id,
        'status': final_status,
        'package_count': package_count,
    })


@bp.route('/api/bid-download/tasks/callback/abort', methods=['POST'])
@login_required
def api_bid_download_callback_abort():
    """主动放弃分片上传（清理会话）。幂等。"""
    data = request.get_json(silent=True) or {}
    upload_id = (data.get('upload_id') or '').strip()
    if not upload_id:
        return jsonify({'error': '缺少 upload_id'}), 400
    try:
        current_app.chunked_uploader.abort(upload_id, current_user.id)
    except ChunkedUploadForbidden as e:
        return jsonify({'error': str(e)}), 403
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400
    return jsonify({'success': True})


@bp.route('/api/bid-download/tasks/<int:task_id>', methods=['DELETE'])
@login_required
def api_bid_download_task_delete(task_id):
    """删除标书下载任务"""
    task = _get_owned_task(task_id)
    # 删除关联的解压任务及文件
    if task.unzip_task_id:
        import shutil
        unzip = UnzipTask.query.get(task.unzip_task_id)
        if unzip:
            if unzip.extract_folder and os.path.isdir(unzip.extract_folder):
                shutil.rmtree(unzip.extract_folder, ignore_errors=True)
            db.session.delete(unzip)
    # 删除 ZIP 文件
    if task.zip_path and os.path.isfile(task.zip_path):
        os.remove(task.zip_path)
    db.session.delete(task)
    db.session.commit()
    logger.info('标书下载任务 #%d 已删除', task_id)
    return jsonify({'success': True})


@bp.route('/api/bid-download/tasks/<int:task_id>/retry-unzip', methods=['POST'])
@login_required
def api_bid_download_task_retry_unzip(task_id):
    """重新创建解压任务（当解压任务被删除时）"""
    task = _get_owned_task(task_id)
    if task.status != 'completed':
        return jsonify({'error': '仅已完成的下载任务可以重新解压'}), 400
    if not task.zip_path or not os.path.isfile(task.zip_path):
        return jsonify({'error': '原始 ZIP 文件不存在'}), 400
    if task.unzip_task_id:
        unzip = UnzipTask.query.get(task.unzip_task_id)
        if unzip:
            return jsonify({'error': '解压任务已存在'}), 400

    # 创建新的解压任务
    now = datetime.utcnow()
    extract_stamp = now.strftime('%Y%m%d_%H%M%S')
    extract_folder = os.path.join(UNZIP_CONFIG['extract_dir'], f'bid_{task.id}_{extract_stamp}')
    os.makedirs(extract_folder, exist_ok=True)
    unzip_task = UnzipTask(
        original_filename=task.zip_filename or os.path.basename(task.zip_path),
        archive_name=os.path.basename(task.zip_path),
        archive_size=os.path.getsize(task.zip_path),
        extract_folder=extract_folder,
        user_id=task.user_id,
        enterprise_id=task.enterprise_id,
    )
    db.session.add(unzip_task)
    db.session.flush()
    task.unzip_task_id = unzip_task.id
    db.session.commit()
    logger.info('标书下载任务 #%d 重新创建解压任务 #%d', task.id, unzip_task.id)

    # 后台线程执行解压
    from app.routes.unzip import _do_extract
    app = current_app._get_current_object()
    t = threading.Thread(target=_do_extract, args=(app, unzip_task.id, task.zip_path, extract_folder))
    t.daemon = True
    t.start()

    return jsonify({'success': True, 'unzip_task_id': unzip_task.id})


@bp.route('/api/bid-download/tasks/<int:task_id>/retry', methods=['POST'])
@login_required
def api_bid_download_task_retry(task_id):
    """重试标书下载任务（重置为 pending 状态）"""
    task = _get_owned_task(task_id)
    if task.status not in ('failed', 'partial_success', 'completed', 'processing', 'not_downloadable'):
        return jsonify({'error': '仅失败、部分成功、已完成、不可下载或下载中的任务可重试'}), 400
    # BOSP 类不可下载不可重试（标书需从 BOSP 系统获取，自动下载无法解决）
    if task.status == 'not_downloadable':
        return jsonify({'error': '该标书需从BOSP系统获取，不支持自动下载重试'}), 400
    # 清理已下载的 ZIP 文件
    if task.zip_path and os.path.isfile(task.zip_path):
        os.remove(task.zip_path)
        logger.info('重试：已删除 ZIP 文件 %s', task.zip_path)
    # 清理关联的解压任务及文件
    if task.unzip_task_id:
        unzip = UnzipTask.query.get(task.unzip_task_id)
        if unzip:
            if unzip.extract_folder and os.path.isdir(unzip.extract_folder):
                shutil.rmtree(unzip.extract_folder, ignore_errors=True)
                logger.info('重试：已删除解压目录 %s', unzip.extract_folder)
            db.session.delete(unzip)
            logger.info('重试：已删除解压任务 #%d', unzip.id)
    task.status = 'pending'
    task.callback_time = None
    task.complete_time = None
    task.zip_filename = None
    task.zip_path = None
    task.zip_size = None
    task.error_msg = None
    task.unzip_task_id = None
    task.request_time = datetime.utcnow()
    db.session.commit()
    logger.info('标书下载任务 #%d 已重置为 pending（已清理下载文件与解压任务）', task_id)
    return jsonify({'success': True, 'task': task.to_dict()})
