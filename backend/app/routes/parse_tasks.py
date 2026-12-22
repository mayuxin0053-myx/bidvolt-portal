"""
招标文件深度解析路由（bid-parsing 集成，对标 analyzer/）

主入口: `POST /api/parse/from-unzip/<unzip_task_id>`（从解压任务发起，跳过重复解压）
次入口: `POST /parse/upload`（直接上传招标文件）+ `/api/parse/upload/*` 分片上传
"""

import io
import json
import logging
import os
import shutil
import threading
import uuid
from datetime import datetime
from pathlib import Path

from flask import (
    Blueprint, render_template, request, redirect, url_for,
    flash, jsonify, Response, stream_with_context, current_app,
    send_file, abort,
)
from flask_login import login_required, current_user

from app import db
from app.config import LLM_CONFIG, PARSE_UPLOAD_CONFIG, PORTAL_PUBLIC_MODE
from app.models import (
    ParseTask, TaskDocument, DocumentChapter, ParseResult,
    UnzipTask, Enterprise, STATUS_ACTIVE,
    DIMENSIONS, DIMENSION_LABELS,
)
from app.services.chunked_upload import (
    ChunkedUploadError, ChunkedUploadNotFound, ChunkedUploadForbidden,
)
from app.utils.permissions import scope_query

logger = logging.getLogger(__name__)
bp = Blueprint('parse_tasks', __name__)


@bp.before_request
def _block_public_parse_ingress():
    if not current_app.config.get('PORTAL_PUBLIC_MODE', PORTAL_PUBLIC_MODE):
        return None
    path = request.path or ''
    if (
        path == '/parse/upload'
        or path.startswith('/api/parse/upload')
        or path.startswith('/api/parse/from-unzip/')
    ):
        resp = jsonify({
            'code': 'PUBLIC_PARSE_DISABLED',
            'message': '公网官网已关闭云端文档解析上传通道，请在企业内网工作台执行解析',
        })
        resp.status_code = 410
        resp.headers['Cache-Control'] = 'no-store'
        return resp
    return None


# ============================================================
# 辅助函数
# ============================================================

def _allowed_parse_file(filename: str) -> bool:
    if '.' not in filename:
        return False
    ext = filename.rsplit('.', 1)[1].lower()
    return ext in PARSE_UPLOAD_CONFIG['allowed_extensions']


def _get_owned_parse_task(task_id: int) -> ParseTask:
    """获取任务并校验企业权限（super_admin 绕过）。"""
    task = ParseTask.query.get_or_404(task_id)
    if current_user.is_authenticated and not current_user.is_super_admin:
        if task.enterprise_id != current_user.enterprise_id:
            abort(403)
    return task


def _reject_super_admin_json():
    """系统管理员只读模式：拒绝写操作并返回 JSON 403。

    用于 API 路由；如果有用户不是 super_admin 则返回 None，否则返回 Flask 响应对象。
    调用方式：resp = _reject_super_admin_json(); if resp: return resp
    """
    if current_user.is_authenticated and current_user.is_super_admin:
        return jsonify({'error': '系统管理员为只读模式，如需操作请切换至企业帐号'}), 403
    return None


def _reject_super_admin_redirect():
    """同上，但用于表单提交的页面路由（flash + redirect 到列表页）。"""
    if current_user.is_authenticated and current_user.is_super_admin:
        flash('系统管理员为只读模式', 'error')
        return redirect(url_for('parse_tasks.task_list'))
    return None


def _try_fix_json(text: str):
    """尝试修复截断的 JSON 文本（来自 bid-parsing）。"""
    if not text:
        return None
    text = text.strip()
    start = text.find('{')
    if start == -1:
        return None
    text = text[start:]
    lines = text.split('\n')
    while lines:
        last = lines[-1].rstrip()
        if last.count('"') % 2 == 1:
            lines.pop()
        else:
            break
    text = '\n'.join(lines).rstrip()
    if text.endswith(','):
        text = text[:-1]
    open_braces = open_brackets = 0
    in_string = escape = False
    for ch in text:
        if escape:
            escape = False
            continue
        if ch == '\\':
            escape = True
            continue
        if ch == '"' and not escape:
            in_string = not in_string
            continue
        if in_string:
            continue
        if ch == '{': open_braces += 1
        elif ch == '}': open_braces -= 1
        elif ch == '[': open_brackets += 1
        elif ch == ']': open_brackets -= 1
    text += ']' * open_brackets + '}' * open_braces
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def _split_first_segment(s: str) -> str:
    """按 '_' 拆分取第一段；无 '_' 则返回原串。

    用于从「项目_分标_版本.zip」这类命名里提取首段。"""
    if not s:
        return ''
    return s.split('_', 1)[0]


def _resolve_parse_extract_root(task: 'ParseTask', unzip_map: dict) -> str:
    """返回 ParseTask 对应的「解压根目录」，用于提取分标名。

    - source_unzip_task_id 存在 → UnzipTask.extract_folder（主入口）
    - 否则 → PARSE_UPLOAD_CONFIG['extract_dir']/task_<id>（直传场景）
    """
    if task.source_unzip_task_id:
        return unzip_map.get(task.source_unzip_task_id) or ''
    candidate = os.path.join(PARSE_UPLOAD_CONFIG['extract_dir'], f'task_{task.id}')
    return candidate if os.path.isdir(candidate) else ''


def _first_subdir_name(folder: str) -> str:
    """返回 folder 下首个子目录的名字（无则空串）。"""
    if not folder or not os.path.isdir(folder):
        return ''
    try:
        for entry in sorted(os.listdir(folder)):
            if os.path.isdir(os.path.join(folder, entry)):
                return entry
    except OSError:
        return ''
    return ''


def _compute_task_filled_count(tasks) -> dict:
    """批量统计每个已完成任务的「有效维度数」。

    判满：result_json 长度 > 10（排除 `{}` / `[]` / `null` 等空占位）。
    返回 {task.id: filled_count}；未 done 或无结果的 task 不在 map 里。
    """
    from sqlalchemy import func
    task_ids = [t.id for t in tasks if t.status == 'done']
    if not task_ids:
        return {}
    rows = (
        db.session.query(ParseResult.task_id, func.count(ParseResult.id))
        .filter(ParseResult.task_id.in_(task_ids))
        .filter(func.length(ParseResult.result_json) > 10)
        .group_by(ParseResult.task_id)
        .all()
    )
    filled = {tid: cnt for tid, cnt in rows}
    # 未出现在 rows 里的 done task 补 0
    for tid in task_ids:
        filled.setdefault(tid, 0)
    return filled


def _compute_task_derived_names(tasks) -> dict:
    """批量计算 {task.id: {'project_name': ..., 'lot_name': ...}}。

    - 项目名称：task.original_name 首段
    - 分标名称：解压根目录下首个子目录名的首段（“压缩包内第一层目录”）

    批量预查 UnzipTask 表避免 N+1；文件系统 IO 会对每个 task 执行一次
    os.listdir，统计 20~50 个任务下影响不明显。
    """
    unzip_ids = {t.source_unzip_task_id for t in tasks if t.source_unzip_task_id}
    unzip_map = {}
    if unzip_ids:
        for ut in UnzipTask.query.filter(UnzipTask.id.in_(unzip_ids)).all():
            unzip_map[ut.id] = ut.extract_folder
    out = {}
    for t in tasks:
        project = _split_first_segment(t.original_name or '')
        root = _resolve_parse_extract_root(t, unzip_map)
        first_dir = _first_subdir_name(root) if root else ''
        lot = _split_first_segment(first_dir) if first_dir else ''
        out[t.id] = {'project_name': project, 'lot_name': lot}
    return out


def _update_task(task, status=None, step=None, progress=None, error=None, finished=False):
    """更新任务状态并 commit。"""
    if status:
        task.status = status
    if step is not None:
        task.current_step = step
    if progress is not None:
        task.progress_pct = progress
    if error:
        task.error_msg = error
    if finished:
        task.finished_at = datetime.utcnow()
    db.session.commit()


# ============================================================
# 页面路由
# ============================================================

@bp.route('/parse')
@login_required
def task_list():
    """任务列表页

    super_admin 可以通过 `?enterprise_id=X` 按企业筛选，同时列出所有 active 企业
    供前端下拉选择。企业帐号只看本企业任务（scope_query 自动过滤）。
    """
    q = ParseTask.query
    q = scope_query(q, ParseTask.enterprise_id)
    selected_ent_id = None
    enterprises = []
    if current_user.is_super_admin:
        enterprises = Enterprise.query.filter(Enterprise.status == STATUS_ACTIVE)\
            .order_by(Enterprise.name.asc()).all()
        ent_id = request.args.get('enterprise_id', type=int)
        if ent_id:
            q = q.filter(ParseTask.enterprise_id == ent_id)
            selected_ent_id = ent_id
    tasks = q.order_by(ParseTask.created_at.desc()).all()
    derived = _compute_task_derived_names(tasks)
    filled = _compute_task_filled_count(tasks)
    return render_template(
        'parse_tasks.html',
        tasks=tasks,
        enterprises=enterprises,
        selected_ent_id=selected_ent_id,
        derived=derived,
        filled=filled,
    )


@bp.route('/parse/<int:task_id>')
@login_required
def task_detail(task_id):
    """任务详情页"""
    task = _get_owned_parse_task(task_id)
    documents = task.documents.order_by(TaskDocument.doc_name).all()
    results = {}
    for r in task.results.all():
        raw = r.result_json or ''
        try:
            data = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            data = _try_fix_json(raw) or raw
        # 空占位判定：dispatcher 未分配章节 / 分析器未出内容时写入 `{}` 或 `[]`
        is_empty = (
            not data
            if isinstance(data, (dict, list))
            else not str(data or '').strip()
        )
        results[r.dimension] = {
            'label': r.dimension_label,
            'data': data,
            'is_empty': is_empty,
            'source_pages': r.source_pages or '',
            'source_doc': r.source_doc or '',
            'prompt_tokens': r.prompt_tokens or 0,
            'completion_tokens': r.completion_tokens or 0,
            'llm_calls': r.llm_calls or 0,
        }
    derived = _compute_task_derived_names([task]).get(task.id, {})
    return render_template(
        'parse_task_detail.html',
        task=task,
        documents=documents,
        results=results,
        dimensions=DIMENSIONS,
        dimension_labels=DIMENSION_LABELS,
        project_name=derived.get('project_name', ''),
        lot_name=derived.get('lot_name', ''),
    )


# ============================================================
# 次入口：/parse/upload 单次小文件上传
# ============================================================

@bp.route('/parse/upload', methods=['POST'])
@login_required
def upload():
    """上传文件并创建解析任务（XHR，返回 JSON）"""
    resp = _reject_super_admin_json()
    if resp:
        return resp
    if 'file' not in request.files:
        return jsonify({'error': '未选择文件'}), 400
    file = request.files['file']
    if not file.filename:
        return jsonify({'error': '未选择文件'}), 400
    if not _allowed_parse_file(file.filename):
        return jsonify({'error': f'不支持的文件类型: {file.filename}'}), 400

    ext = Path(file.filename).suffix.lower().lstrip('.')
    safe_name = f"{uuid.uuid4().hex}.{ext}"
    save_path = os.path.join(PARSE_UPLOAD_CONFIG['upload_dir'], safe_name)
    file.save(save_path)

    task = _finalize_parse_upload(
        archive_path=save_path,
        original_filename=file.filename,
        stored_filename=safe_name,
        user_id=current_user.id,
        enterprise_id=current_user.enterprise_id,
    )
    return jsonify({'task_id': task.id})


# ============================================================
# 主入口：/api/parse/from-unzip/<id>  从解压任务发起深度解析
# ============================================================

@bp.route('/api/parse/from-unzip/<int:unzip_task_id>', methods=['POST'])
@login_required
def from_unzip(unzip_task_id):
    """基于已完成的解压任务发起 7 维度深度解析。

    流程：
      1. 校验解压任务存在、已完成、企业权限
      2. 幂等：若已存在非 error 的 ParseTask，返回该 task_id
      3. 否则新建 ParseTask（source_unzip_task_id），跳过 extracting 阶段
      4. 后台 `_run_parse_pipeline_from_dir` 直接扫描 UnzipTask.extract_folder
    """
    resp = _reject_super_admin_json()
    if resp:
        return resp

    unzip_task = UnzipTask.query.get_or_404(unzip_task_id)

    # 企业权限
    if not current_user.is_super_admin:
        if unzip_task.enterprise_id != current_user.enterprise_id:
            return jsonify({'error': '无权访问此解压任务'}), 403

    if unzip_task.status != 'completed':
        return jsonify({'error': '解压任务未完成，无法发起解析'}), 400
    if not unzip_task.extract_folder or not os.path.isdir(unzip_task.extract_folder):
        return jsonify({'error': '解压目录不存在或已被清理'}), 400

    # 幂等：已有非 error 的 ParseTask → 直接返回
    existing = (
        ParseTask.query
        .filter_by(source_unzip_task_id=unzip_task_id)
        .filter(ParseTask.status != 'error')
        .order_by(ParseTask.created_at.desc())
        .first()
    )
    if existing:
        return jsonify({'task_id': existing.id, 'reused': True})

    task = _start_parse_from_unzip(
        unzip_task=unzip_task,
        user_id=current_user.id,
        enterprise_id=current_user.enterprise_id,
    )
    return jsonify({'task_id': task.id, 'reused': False})


# ============================================================
# 任务管理 API
# ============================================================

@bp.route('/parse/<int:task_id>/delete', methods=['POST'])
@login_required
def delete_task(task_id):
    """删除任务（含上传文件）"""
    resp = _reject_super_admin_redirect()
    if resp:
        return resp
    task = _get_owned_parse_task(task_id)
    # 只有直接上传的才物理删文件；从解压任务发起的不动源文件（属于 UnzipTask）
    if not task.source_unzip_task_id and task.filename:
        upload_path = os.path.join(PARSE_UPLOAD_CONFIG['upload_dir'], task.filename)
        if os.path.exists(upload_path):
            try:
                os.remove(upload_path)
            except OSError:
                pass
    # 删解析产物目录
    extract_dir = os.path.join(PARSE_UPLOAD_CONFIG['extract_dir'], f'task_{task.id}')
    if os.path.isdir(extract_dir):
        shutil.rmtree(extract_dir, ignore_errors=True)
    db.session.delete(task)
    db.session.commit()
    flash('任务已删除', 'success')
    return redirect(url_for('parse_tasks.task_list'))


@bp.route('/parse/<int:task_id>/status')
@login_required
def task_status(task_id):
    """获取任务状态（JSON）"""
    task = _get_owned_parse_task(task_id)
    return jsonify(task.to_dict())


@bp.route('/parse/list.json')
@login_required
def task_list_json():
    """任务列表 JSON（前端轮询），super_admin 支持 `?enterprise_id=X` 筛选"""
    q = ParseTask.query
    q = scope_query(q, ParseTask.enterprise_id)
    if current_user.is_super_admin:
        ent_id = request.args.get('enterprise_id', type=int)
        if ent_id:
            q = q.filter(ParseTask.enterprise_id == ent_id)
    tasks = q.order_by(ParseTask.created_at.desc()).all()
    derived = _compute_task_derived_names(tasks)
    filled = _compute_task_filled_count(tasks)
    items = []
    for t in tasks:
        d = t.to_dict()
        d.update(derived.get(t.id) or {'project_name': '', 'lot_name': ''})
        d['filled_count'] = filled.get(t.id)
        items.append(d)
    return jsonify({'tasks': items})


@bp.route('/parse/<int:task_id>/stream')
@login_required
def task_stream(task_id):
    """SSE 事件流（DB 轮询实现，兼容多 worker）"""
    import time
    # 先校验权限（路由外执行以便 abort 生效）
    _get_owned_parse_task(task_id)

    # 单次 SSE 连接最大时长（秒）。到期主动 close 让客户端重连：
    # - 避免单个长连接占线程资源过久
    # - EventSource 默认断开后 3 秒自动重连，重新建立新流，用户无感知
    MAX_STREAM_SECONDS = 60 * 10
    start_ts = time.monotonic()

    def generate():
        last_pct = -1
        last_status = None
        last_docs_sig = None
        while True:
            # 达到单连接最大时长 → 结束当前流，触发客户端重连
            if time.monotonic() - start_ts > MAX_STREAM_SECONDS:
                yield ": max duration reached, reconnect\n\n"
                break
            # 单次快照：读完 DB 立即 close session 将连接归还 pool。
            # 避免 SSE 长连接独占一个 pymysql 连接（10 分钟）导致：
            # - pool 被打满（gthread worker 只有有限 threads 个连接）
            # - 客户端异常断开时 connection 残留半脏状态，后续请求命中
            #   pre_ping 时爆出 "Packet sequence number wrong"
            try:
                task = db.session.get(ParseTask, task_id)
                if task is None:
                    task_missing = True
                    pct = status = step = error_msg = None
                    total_calls = total_prompt = total_completion = 0
                    estimated_cost = 0.0
                    docs_data = []
                else:
                    task_missing = False
                    pct = task.progress_pct or 0
                    status = task.status
                    step = task.current_step or ''
                    error_msg = task.error_msg or ''
                    total_calls = task.total_llm_calls or 0
                    total_prompt = task.total_prompt_tokens or 0
                    total_completion = task.total_completion_tokens or 0
                    estimated_cost = round(task.estimated_cost or 0, 4)
                    docs = (
                        TaskDocument.query
                        .filter_by(task_id=task_id)
                        .order_by(TaskDocument.doc_name)
                        .all()
                    )
                    docs_data = [{
                        'id': d.id,
                        'doc_name': d.doc_name,
                        'doc_type': d.doc_type or '',
                        'page_count': d.page_count or 0,
                        'parse_status': d.parse_status or '',
                    } for d in docs]
            finally:
                # 立即释放连接回 pool；scoped_session 下次访问会自动开新 Session
                db.session.close()

            if task_missing:
                yield f"event: error\ndata: {json.dumps({'msg': '任务不存在'}, ensure_ascii=False)}\n\n"
                break
            if pct != last_pct or status != last_status:
                last_pct = pct
                last_status = status
                yield f"event: progress\ndata: {json.dumps({'pct': pct, 'msg': step}, ensure_ascii=False)}\n\n"
            # 文档清单增量推送：_parse_documents_and_analyze 登记 TaskDocument 后
            # 前端才能看到子文档列表；签名变化（新增 / 解析状态更新 / 页数更新）时推送
            docs_sig = tuple(
                (d['id'], d['parse_status'], d['page_count']) for d in docs_data
            )
            if docs_sig != last_docs_sig:
                last_docs_sig = docs_sig
                yield (
                    "event: documents\ndata: "
                    + json.dumps({'docs': docs_data}, ensure_ascii=False)
                    + "\n\n"
                )
            if status == 'done':
                if total_calls:
                    yield (
                        "event: token\ndata: "
                        + json.dumps({
                            'prompt_tokens': total_prompt,
                            'completion_tokens': total_completion,
                            'llm_calls': total_calls,
                            'estimated_cost': estimated_cost,
                        }, ensure_ascii=False)
                        + "\n\n"
                    )
                yield f"event: done\ndata: {json.dumps({'msg': '解析完成'}, ensure_ascii=False)}\n\n"
                break
            if status == 'error':
                yield f"event: error\ndata: {json.dumps({'msg': error_msg or '解析出错'}, ensure_ascii=False)}\n\n"
                break
            yield ": heartbeat\n\n"
            time.sleep(1)

    return Response(
        stream_with_context(generate()),
        mimetype='text/event-stream',
        headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'},
    )


# ============================================================
# 分片上传路由（次入口，复用 app.chunked_uploader）
# ============================================================

@bp.route('/api/parse/upload/init', methods=['POST'])
@login_required
def api_parse_upload_init():
    """初始化分片上传会话。"""
    resp = _reject_super_admin_json()
    if resp:
        return resp
    data = request.get_json(silent=True) or {}
    filename = (data.get('filename') or '').strip()
    if not filename:
        return jsonify({'error': '缺少 filename'}), 400
    if not _allowed_parse_file(filename):
        return jsonify({'error': f'不支持的文件类型: {filename}'}), 400
    try:
        file_size = int(data.get('file_size', 0))
        total_chunks = int(data.get('total_chunks', 0))
    except (TypeError, ValueError):
        return jsonify({'error': 'file_size / total_chunks 必须为整数'}), 400
    file_md5 = (data.get('file_md5') or '').strip()
    try:
        upload_id = current_app.chunked_uploader.init_session(
            user_id=current_user.id,
            namespace='parse',
            filename=filename,
            file_size=file_size,
            total_chunks=total_chunks,
            file_md5=file_md5,
            extra_meta={'enterprise_id': current_user.enterprise_id},
        )
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400
    return jsonify({'success': True, 'upload_id': upload_id})


@bp.route('/api/parse/upload/chunk', methods=['POST'])
@login_required
def api_parse_upload_chunk():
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


@bp.route('/api/parse/upload/status/<upload_id>')
@login_required
def api_parse_upload_status(upload_id):
    try:
        info = current_app.chunked_uploader.get_status(upload_id, current_user.id)
    except ChunkedUploadNotFound as e:
        return jsonify({'error': str(e)}), 404
    except ChunkedUploadForbidden as e:
        return jsonify({'error': str(e)}), 403
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400
    return jsonify({'success': True, **info})


@bp.route('/api/parse/upload/complete', methods=['POST'])
@login_required
def api_parse_upload_complete():
    """合并分片 + 建 ParseTask + 启动后台解析。"""
    resp = _reject_super_admin_json()
    if resp:
        return resp
    data = request.get_json(silent=True) or {}
    upload_id = (data.get('upload_id') or '').strip()
    if not upload_id:
        return jsonify({'error': '缺少 upload_id'}), 400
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

    original_filename = session['filename']
    ext = Path(original_filename).suffix.lower().lstrip('.')
    safe_name = f"{uuid.uuid4().hex}.{ext}"
    save_path = os.path.join(PARSE_UPLOAD_CONFIG['upload_dir'], safe_name)
    try:
        os.replace(str(merged_path), save_path)
    except Exception as e:
        logger.exception('搬运合并文件失败: %s', e)
        try:
            merged_path.unlink(missing_ok=True)
        except Exception:
            pass
        return jsonify({'error': f'搬运文件失败: {e}'}), 500

    try:
        task = _finalize_parse_upload(
            archive_path=save_path,
            original_filename=original_filename,
            stored_filename=safe_name,
            user_id=current_user.id,
            enterprise_id=current_user.enterprise_id,
        )
    except Exception as e:
        logger.exception('创建解析任务失败: %s', e)
        try:
            os.remove(save_path)
        except Exception:
            pass
        return jsonify({'error': f'创建任务失败: {e}'}), 500

    return jsonify({'success': True, 'task_id': task.id})


@bp.route('/api/parse/upload/abort', methods=['POST'])
@login_required
def api_parse_upload_abort():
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


# ============================================================
# 业务终态 & 后台流水线
# ============================================================

def _finalize_parse_upload(archive_path, original_filename, stored_filename,
                           user_id, enterprise_id):
    """次入口共用的业务终态：建 ParseTask + 启动 _run_parse_pipeline。"""
    ext = Path(original_filename).suffix.lower().lstrip('.')
    file_size = os.path.getsize(archive_path)
    task = ParseTask(
        filename=stored_filename,
        original_name=original_filename,
        file_size=file_size,
        file_type=ext,
        status='pending',
        user_id=user_id,
        enterprise_id=enterprise_id,
    )
    db.session.add(task)
    db.session.commit()
    logger.info('创建解析任务 #%s: %s (%d bytes)', task.id, original_filename, file_size)

    app = current_app._get_current_object()
    t = threading.Thread(
        target=_run_parse_pipeline,
        args=(app, task.id, archive_path),
        daemon=True,
    )
    t.start()
    return task


def _start_parse_from_unzip(unzip_task: UnzipTask, user_id: int, enterprise_id: int):
    """主入口业务终态：建 ParseTask（跳过 extracting）+ 启动 from_dir 流水线。"""
    ext = Path(unzip_task.original_filename or '').suffix.lower().lstrip('.') or 'zip'
    task = ParseTask(
        filename=unzip_task.archive_name or unzip_task.original_filename or '',
        original_name=unzip_task.original_filename or '',
        file_size=unzip_task.archive_size or 0,
        file_type=ext,
        status='parsing',          # 跳过 extracting 阶段
        current_step='解析文档内容...',
        progress_pct=10,
        source_unzip_task_id=unzip_task.id,
        user_id=user_id,
        enterprise_id=enterprise_id,
    )
    db.session.add(task)
    db.session.commit()
    logger.info(
        '从解压任务 #%s 创建解析任务 #%s: %s',
        unzip_task.id, task.id, unzip_task.original_filename,
    )

    app = current_app._get_current_object()
    t = threading.Thread(
        target=_run_parse_pipeline_from_dir,
        args=(app, task.id, unzip_task.extract_folder),
        daemon=True,
    )
    t.start()
    return task


def _run_parse_pipeline(app, task_id: int, file_path: str):
    """完整 4 阶段解析（直传场景）：extracting → parsing → analyzing → done"""
    with app.app_context():
        task = db.session.get(ParseTask, task_id)
        if not task:
            return
        try:
            # ---- 阶段 1: 文件预处理 ----
            _update_task(task, status='extracting', step='解压和扫描文件...', progress=5)
            from app.parser import extract_and_scan
            extract_dir = os.path.join(
                PARSE_UPLOAD_CONFIG['extract_dir'], f'task_{task_id}'
            )
            doc_list = extract_and_scan(file_path, extract_dir)
            if not doc_list:
                raise ValueError('未找到可解析的文档文件（支持 PDF/Word/PPT/Excel/WPS）')
            _parse_documents_and_analyze(task, doc_list)
        except Exception as e:
            logger.error('任务 #%s 解析失败: %s', task_id, e, exc_info=True)
            _update_task(task, status='error', step='解析出错', error=str(e))


def _run_parse_pipeline_from_dir(app, task_id: int, extract_folder: str):
    """主入口流水线：跳过 extracting，直接扫描已解压目录"""
    with app.app_context():
        task = db.session.get(ParseTask, task_id)
        if not task:
            return
        try:
            _update_task(task, status='parsing', step='扫描解压目录...', progress=5)
            from app.parser import scan_extracted_dir
            doc_list = scan_extracted_dir(extract_folder)
            if not doc_list:
                raise ValueError('解压目录下未找到可解析的文档文件')
            _parse_documents_and_analyze(task, doc_list)
        except Exception as e:
            logger.error('任务 #%s 解析失败: %s', task_id, e, exc_info=True)
            _update_task(task, status='error', step='解析出错', error=str(e))


def _parse_documents_and_analyze(task: ParseTask, doc_list: list[dict]):
    """两条流水线共享的阶段 2/3/完成代码。"""
    task_id = task.id

    # 登记文档
    for doc_info in doc_list:
        doc = TaskDocument(
            task_id=task_id,
            doc_name=doc_info['name'],
            doc_path=doc_info['path'],
            doc_type=doc_info['type'],
            file_size=doc_info['size'],
        )
        db.session.add(doc)
    db.session.commit()
    _update_task(task, progress=10, step=f'发现 {len(doc_list)} 个文档')

    # ---- 阶段 2: 文档解析 ----
    _update_task(task, status='parsing', step='解析文档内容...', progress=15)
    from app.parser import parse_document, split_chapters

    all_chapters = []
    total_pages = 0
    documents = TaskDocument.query.filter_by(task_id=task_id).all()
    for i, doc in enumerate(documents):
        pct = 15 + int(40 * (i / max(len(documents), 1)))
        _update_task(task, progress=pct, step=f'解析 {doc.doc_name}...')
        try:
            result = parse_document(doc.doc_path)
            doc.page_count = result['total_pages']
            doc.parse_status = 'done'
            total_pages += result['total_pages']
            chapters = split_chapters(result['full_markdown'], result.get('pages'))
            for ch in chapters:
                db_ch = DocumentChapter(
                    task_id=task_id,
                    doc_id=doc.id,
                    chapter_name=ch.name,
                    sequence=ch.sequence,
                    start_page=ch.start_page,
                    end_page=ch.end_page,
                    content=ch.content,
                    token_count=ch.token_count,
                )
                db.session.add(db_ch)
                all_chapters.append({
                    'sequence': len(all_chapters),
                    'name': f"[{doc.doc_name}] {ch.name}",
                    'content': ch.content,
                    'token_count': ch.token_count,
                    'doc_name': doc.doc_name,
                    'start_page': ch.start_page,
                    'end_page': ch.end_page,
                })
        except Exception as e:
            logger.error('解析文档 %s 失败: %s', doc.doc_name, e)
            doc.parse_status = 'error'
            doc.error_msg = str(e)
    task.total_pages = total_pages
    db.session.commit()

    if not all_chapters:
        raise ValueError('所有文档解析均失败')
    _update_task(task, progress=55, step=f'文档解析完成，共 {len(all_chapters)} 个章节')

    # ---- 阶段 3: AI 分析 ----
    _update_task(task, status='analyzing', step='AI 智能分析...', progress=60)
    from app.parser import run_all_agents

    def agent_progress(dim_or_step, msg):
        try:
            _update_task(task, step=msg)
        except Exception:
            pass

    agent_output = run_all_agents(all_chapters, progress_callback=agent_progress)
    dim_results = agent_output['results']

    for dim, result in dim_results.items():
        source_docs = result.get('source_docs', [])
        pr = ParseResult(
            task_id=task_id,
            dimension=dim,
            result_json=result['result_json'],
            source_pages=result.get('source_pages', ''),
            source_doc=', '.join(source_docs) if source_docs else '',
            prompt_tokens=result.get('prompt_tokens', 0),
            completion_tokens=result.get('completion_tokens', 0),
            llm_calls=result.get('llm_calls', 0),
        )
        db.session.add(pr)

    total_prompt = agent_output.get('total_prompt_tokens', 0)
    total_completion = agent_output.get('total_completion_tokens', 0)
    total_calls = agent_output.get('total_llm_calls', 0)
    input_price = LLM_CONFIG.get('input_price_per_million', 1.0)
    output_price = LLM_CONFIG.get('output_price_per_million', 2.0)
    estimated_cost = (
        total_prompt / 1_000_000 * input_price +
        total_completion / 1_000_000 * output_price
    )
    task.total_prompt_tokens = total_prompt
    task.total_completion_tokens = total_completion
    task.total_llm_calls = total_calls
    task.estimated_cost = estimated_cost
    db.session.commit()

    _update_task(task, status='done', step='解析完成', progress=100, finished=True)


# ============================================================
# 单维度重新分析
# ============================================================

@bp.route('/parse/<int:task_id>/reanalyze/<dimension>', methods=['POST'])
@login_required
def reanalyze_dimension(task_id, dimension):
    """已完成任务的单个维度重新 AI 分析（章节从 DB 读）"""
    resp = _reject_super_admin_json()
    if resp:
        return resp
    task = _get_owned_parse_task(task_id)
    if task.status not in ('done', 'error'):
        return jsonify({'error': '任务尚未完成，无法重新分析'}), 400
    if dimension not in DIMENSIONS:
        return jsonify({'error': f'无效的维度: {dimension}'}), 400

    label = DIMENSION_LABELS[dimension]
    _update_task(task, status='analyzing', step=f'重新分析 {label}...', progress=10)

    app = current_app._get_current_object()
    t = threading.Thread(
        target=_run_reanalyze,
        args=(app, task_id, dimension),
        daemon=True,
    )
    t.start()
    return jsonify({'ok': True})


def _run_reanalyze(app, task_id: int, dimension: str):
    with app.app_context():
        task = db.session.get(ParseTask, task_id)
        if not task:
            return
        try:
            label = DIMENSION_LABELS[dimension]
            chapters_db = (
                DocumentChapter.query
                .filter_by(task_id=task_id)
                .order_by(DocumentChapter.sequence)
                .all()
            )
            if not chapters_db:
                raise ValueError('无章节数据，请重新上传文件')

            chapters = []
            for ch in chapters_db:
                doc = db.session.get(TaskDocument, ch.doc_id)
                doc_name = doc.doc_name if doc else ''
                chapters.append({
                    'sequence': ch.sequence,
                    'name': f'[{doc_name}] {ch.chapter_name}' if doc_name else ch.chapter_name,
                    'content': ch.content or '',
                    'token_count': ch.token_count or 0,
                    'doc_name': doc_name,
                    'start_page': ch.start_page or 0,
                    'end_page': ch.end_page or 0,
                })

            _update_task(task, step=f'{label}: 分析章节目录...', progress=20)
            from app.parser import navigate_chapters, extract_dimension, TokenUsage

            nav_usage = TokenUsage()
            toc = [{'sequence': c['sequence'], 'name': c['name'],
                    'token_count': c['token_count']} for c in chapters]
            mapping = navigate_chapters(toc, nav_usage)

            ch_infos = []
            for idx in mapping.get(dimension, []):
                if 0 <= idx < len(chapters):
                    c = chapters[idx]
                    ch_infos.append({
                        'content': c['content'],
                        'doc_name': c.get('doc_name', ''),
                        'start_page': c.get('start_page', 0),
                        'end_page': c.get('end_page', 0),
                    })

            _update_task(task, step=f'{label}: AI 提取中...', progress=50)

            def cb(_dim, msg):
                _update_task(task, step=msg)

            dim_result = extract_dimension(dimension, ch_infos, progress_callback=cb)

            # 覆盖原结果
            old = ParseResult.query.filter_by(task_id=task_id, dimension=dimension).first()
            if old:
                db.session.delete(old)
            source_docs = dim_result.get('source_docs', [])
            pr = ParseResult(
                task_id=task_id,
                dimension=dimension,
                result_json=dim_result['result_json'],
                source_pages=dim_result.get('source_pages', ''),
                source_doc=', '.join(source_docs) if source_docs else '',
                prompt_tokens=dim_result.get('prompt_tokens', 0),
                completion_tokens=dim_result.get('completion_tokens', 0),
                llm_calls=dim_result.get('llm_calls', 0),
            )
            db.session.add(pr)

            # 累加 token 统计
            pt_delta = dim_result.get('prompt_tokens', 0) + nav_usage.prompt_tokens
            ct_delta = dim_result.get('completion_tokens', 0) + nav_usage.completion_tokens
            task.total_prompt_tokens = (task.total_prompt_tokens or 0) + pt_delta
            task.total_completion_tokens = (task.total_completion_tokens or 0) + ct_delta
            task.total_llm_calls = ((task.total_llm_calls or 0)
                                    + dim_result.get('llm_calls', 0)
                                    + nav_usage.calls)
            input_price = LLM_CONFIG.get('input_price_per_million', 1.0)
            output_price = LLM_CONFIG.get('output_price_per_million', 2.0)
            task.estimated_cost = (task.estimated_cost or 0.0) + (
                pt_delta / 1_000_000 * input_price
                + ct_delta / 1_000_000 * output_price
            )

            _update_task(task, status='done', step='重新分析完成', progress=100, finished=True)
            db.session.commit()
        except Exception as e:
            logger.error('重新分析 %s 失败: %s', dimension, e, exc_info=True)
            _update_task(task, status='done', step=f'重新分析出错: {e}', error=str(e))


# ============================================================
# 导出 Word / Excel
# ============================================================

def _add_dict_to_doc(doc, data, level=0):
    if isinstance(data, dict):
        for key, value in data.items():
            if isinstance(value, (dict, list)):
                doc.add_paragraph(f'{key}:', style='List Bullet')
                _add_dict_to_doc(doc, value, level + 1)
            else:
                doc.add_paragraph(
                    f'{key}: {value if value is not None else "-"}',
                    style='List Bullet',
                )
    elif isinstance(data, list):
        for item in data:
            if isinstance(item, dict):
                parts = [f'{k}: {v}' for k, v in item.items() if v is not None]
                doc.add_paragraph(' | '.join(parts), style='List Bullet 2')
            else:
                doc.add_paragraph(str(item), style='List Bullet 2')
    else:
        doc.add_paragraph(str(data))


def _write_dict_to_excel(ws, data, row, prefix=''):
    if isinstance(data, dict):
        for key, value in data.items():
            full_key = f'{prefix}{key}' if not prefix else f'{prefix}.{key}'
            if isinstance(value, dict):
                row = _write_dict_to_excel(ws, value, row, full_key)
            elif isinstance(value, list):
                if value and isinstance(value[0], dict):
                    ws.cell(row=row, column=1, value=key)
                    row += 1
                    for item in value:
                        parts = [f'{k}: {v}' for k, v in item.items() if v is not None]
                        ws.cell(row=row, column=2, value=' | '.join(parts))
                        row += 1
                else:
                    ws.cell(row=row, column=1, value=key)
                    ws.cell(row=row, column=2, value=', '.join(str(v) for v in value if v is not None))
                    row += 1
            else:
                ws.cell(row=row, column=1, value=key)
                ws.cell(row=row, column=2, value=str(value) if value is not None else '-')
                row += 1
    elif isinstance(data, list):
        for item in data:
            if isinstance(item, dict):
                parts = [f'{k}: {v}' for k, v in item.items() if v is not None]
                ws.cell(row=row, column=1, value=' | '.join(parts))
            else:
                ws.cell(row=row, column=1, value=str(item))
            row += 1
    else:
        ws.cell(row=row, column=1, value=str(data))
        row += 1
    return row


@bp.route('/parse/<int:task_id>/export/word')
@login_required
def export_word(task_id):
    """导出 Word 报告"""
    task = _get_owned_parse_task(task_id)
    if task.status != 'done':
        flash('任务未完成', 'error')
        return redirect(url_for('parse_tasks.task_detail', task_id=task_id))
    try:
        from docx import Document
        from docx.shared import Pt
        from docx.enum.text import WD_ALIGN_PARAGRAPH

        doc = Document()
        title = doc.add_heading('招标文件解析报告', level=0)
        title.alignment = WD_ALIGN_PARAGRAPH.CENTER
        doc.add_paragraph(f'文件名: {task.original_name}')
        doc.add_paragraph(f'解析时间: {task.finished_at.strftime("%Y-%m-%d %H:%M") if task.finished_at else "-"}')
        doc.add_paragraph(f'总页数: {task.total_pages}')
        doc.add_paragraph('')

        for r in task.results.all():
            doc.add_heading(r.dimension_label, level=1)
            try:
                data = json.loads(r.result_json) if r.result_json else {}
                _add_dict_to_doc(doc, data)
            except json.JSONDecodeError:
                doc.add_paragraph(r.result_json or '无数据')
            if r.source_pages or r.source_doc:
                parts = []
                if r.source_pages:
                    parts.append(f'第 {r.source_pages} 页')
                if r.source_doc:
                    parts.append(r.source_doc)
                p = doc.add_paragraph(f'来源: {" / ".join(parts)}')
                p.runs[0].font.size = Pt(9)
                p.runs[0].font.italic = True

        buffer = io.BytesIO()
        doc.save(buffer)
        buffer.seek(0)
        filename = f"{Path(task.original_name).stem}_解析结果.docx"
        return send_file(
            buffer,
            as_attachment=True,
            download_name=filename,
            mimetype='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        )
    except Exception as e:
        logger.error('导出 Word 失败: %s', e)
        flash(f'导出失败: {e}', 'error')
        return redirect(url_for('parse_tasks.task_detail', task_id=task_id))


@bp.route('/parse/<int:task_id>/export/excel')
@login_required
def export_excel(task_id):
    """导出 Excel 报告（每维度一个 sheet）"""
    task = _get_owned_parse_task(task_id)
    if task.status != 'done':
        flash('任务未完成', 'error')
        return redirect(url_for('parse_tasks.task_detail', task_id=task_id))
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Font

        wb = Workbook()
        ws = wb.active
        ws.title = '概览'
        ws['A1'] = '招标文件解析报告'
        ws['A1'].font = Font(bold=True, size=16)
        ws.merge_cells('A1:B1')
        ws['A3'] = '文件名'
        ws['B3'] = task.original_name
        ws['A4'] = '解析时间'
        ws['B4'] = task.finished_at.strftime('%Y-%m-%d %H:%M') if task.finished_at else '-'
        ws['A5'] = '总页数'
        ws['B5'] = task.total_pages
        ws['A6'] = 'LLM 调用次数'
        ws['B6'] = task.total_llm_calls
        ws['A7'] = '预估费用'
        ws['B7'] = f'¥{task.estimated_cost or 0:.4f}'
        ws.column_dimensions['A'].width = 20
        ws.column_dimensions['B'].width = 50

        for r in task.results.all():
            sheet_name = r.dimension_label[:31]
            ws_dim = wb.create_sheet(title=sheet_name)
            try:
                data = json.loads(r.result_json) if r.result_json else {}
            except json.JSONDecodeError:
                data = {'raw': r.result_json}
            row = 1
            row = _write_dict_to_excel(ws_dim, data, row)
            if r.source_pages or r.source_doc:
                row += 1
                ws_dim.cell(row=row, column=1, value='来源')
                parts = []
                if r.source_pages:
                    parts.append(f'第 {r.source_pages} 页')
                if r.source_doc:
                    parts.append(r.source_doc)
                ws_dim.cell(row=row, column=2, value=' / '.join(parts))
            ws_dim.column_dimensions['A'].width = 25
            ws_dim.column_dimensions['B'].width = 60

        buffer = io.BytesIO()
        wb.save(buffer)
        buffer.seek(0)
        filename = f"{Path(task.original_name).stem}_解析结果.xlsx"
        return send_file(
            buffer,
            as_attachment=True,
            download_name=filename,
            mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
    except Exception as e:
        logger.error('导出 Excel 失败: %s', e)
        flash(f'导出失败: {e}', 'error')
        return redirect(url_for('parse_tasks.task_detail', task_id=task_id))
