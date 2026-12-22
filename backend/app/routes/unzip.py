"""解压助手路由"""

import base64
import hashlib
import hmac
import io
import json
import logging
import mimetypes
import os
import shutil
import tempfile
import threading
import zipfile
from datetime import datetime

from flask import Blueprint, abort, current_app, jsonify, render_template, request, send_file, url_for
from flask_login import current_user, login_required

from app import db
from app.utils.time_helpers import fmt_cn
from app.config import PORTAL_PUBLIC_MODE, PREVIEW_CONFIG, UNZIP_CONFIG
from app.models import BidDownloadTask, Enterprise, ParseTask, UnzipTask, STATUS_ACTIVE
from app.services.chunked_upload import (
    ChunkedUploadError, ChunkedUploadForbidden, ChunkedUploadNotFound,
)
from app.utils.permissions import scope_query
from app.utils.zip_helpers import compute_extract_zip_name, fix_zip_filename, read_zip_entry

bp = Blueprint('unzip', __name__)
logger = logging.getLogger(__name__)


@bp.before_request
def _block_public_unzip_ingress():
    if not current_app.config.get('PORTAL_PUBLIC_MODE', PORTAL_PUBLIC_MODE):
        return None
    path = request.path or ''
    if path.startswith('/api/unzip/upload') or (
        path.startswith('/api/unzip/tasks/') and path.endswith('/raw')
    ):
        resp = jsonify({
            'code': 'PUBLIC_UNZIP_DISABLED',
            'message': '公网官网已关闭云端压缩包上传与解压原文接口',
        })
        resp.status_code = 410
        resp.headers['Cache-Control'] = 'no-store'
        return resp
    return None


# ---------------------------------------------------------------------------
# 辅助函数
# ---------------------------------------------------------------------------

def _format_file_size(size):
    """格式化文件大小"""
    if size is None:
        return '0 B'
    for unit in ['B', 'KB', 'MB', 'GB']:
        if size < 1024.0:
            return f'{size:.1f} {unit}'
        size /= 1024.0
    return f'{size:.1f} TB'


def _allowed_unzip_file(filename):
    """检查解压助手是否允许该文件类型"""
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in UNZIP_CONFIG['allowed_extensions']


def _get_owned_task(task_id):
    """获取任务并校验企业权限（super_admin 绕过）"""
    task = UnzipTask.query.get_or_404(task_id)
    if current_user.is_authenticated and not current_user.is_super_admin:
        if task.enterprise_id and task.enterprise_id != current_user.enterprise_id:
            abort(403)
    return task


def _count_files(directory):
    """统计目录下所有文件数量"""
    count = 0
    for _, _, files in os.walk(_long_path(directory)):
        count += len(files)
    return count


# ---------------------------------------------------------------------------
# 压缩包解压引擎
# ---------------------------------------------------------------------------

_ARCHIVE_EXTS = {'.zip', '.rar', '.7z', '.tar', '.gz', '.tgz'}


def _long_path(p):
    """Windows 长路径支持：添加 \\\\?\\ 前缀以突破 260 字符限制。"""
    if os.name == 'nt' and os.path.isabs(p) and not p.startswith('\\\\?\\'):
        return '\\\\?\\' + os.path.normpath(p)
    return p


def _strip_lp(p):
    """去掉 \\\\?\\ 长路径前缀，返回普通路径。"""
    if os.name == 'nt' and len(p) > 4 and p[2:3] == '?':
        return p[4:]
    return p


def _safe_dir_name(name, max_len=60):
    """截断过长的目录名，保留可读性并用哈希保证唯一。"""
    if len(name) <= max_len:
        return name
    h = hashlib.md5(name.encode('utf-8')).hexdigest()[:8]
    return name[:max_len - 9] + '_' + h


def _is_archive_file(filename):
    """判断文件是否为压缩文件"""
    return os.path.splitext(filename)[1].lower() in _ARCHIVE_EXTS


# 压缩文件魔数表：某些标书包把 RAR 内容命名为 .zip 扩展名，按扩展名选解压器会抛
# BadZipFile；改为按 magic number 识别真实格式，扩展名仅作 tar 兜底。
_ARCHIVE_MAGIC_TABLE = (
    (b'PK\x03\x04', 'zip'),
    (b'PK\x05\x06', 'zip'),
    (b'PK\x07\x08', 'zip'),
    (b'Rar!\x1a\x07\x00', 'rar'),      # RAR v4
    (b'Rar!\x1a\x07\x01\x00', 'rar'),  # RAR v5
    (b'7z\xbc\xaf\x27\x1c', '7z'),
    (b'\x1f\x8b', 'gz'),
)


def _detect_archive_format(archive_path):
    """按文件魔数识别真实压缩格式。

    某些国网/央企标书包把 RAR 文件命名为 .zip，按扩展名解压会失败。
    返回 'zip' / 'rar' / '7z' / 'gz' / 'tar'，无法识别返回 None。
    """
    try:
        with open(_long_path(archive_path), 'rb') as f:
            head = f.read(8)
    except OSError:
        head = b''
    for magic, fmt in _ARCHIVE_MAGIC_TABLE:
        if head.startswith(magic):
            return fmt
    # tar 无固定 magic（ustar 标记在 offset 257），按扩展名兜底
    ext = os.path.splitext(archive_path)[1].lower().lstrip('.')
    if ext == 'tar':
        return 'tar'
    if ext in ('tgz', 'gz'):
        return 'gz'
    return None


def _extract_archive_to_dir(archive_path, target_dir):
    """将压缩文件解压到指定目录（支持 zip/rar/7z/tar/gz）

    ZIP 格式使用 \\\\?\\ 长路径手动逐条解压；
    其他格式调用 extractall，不加 \\\\?\\ 前缀（第三方库内部拼接 / 会导致 WinError 123）。
    """
    fmt = _detect_archive_format(archive_path)
    if fmt is None:
        raise ValueError(f'无法识别压缩格式: {archive_path}')
    ext_shown = os.path.splitext(archive_path)[1].lower().lstrip('.') or '(无)'
    if fmt != ext_shown and not (fmt == 'gz' and ext_shown in ('gz', 'tgz')):
        logger.info('压缩格式与扩展名不符：扩展名=.%s 实际=%s (%s)',
                    ext_shown, fmt, os.path.basename(archive_path))
    os.makedirs(_long_path(target_dir), exist_ok=True)
    if fmt == 'zip':
        lp_target = _long_path(target_dir)
        with zipfile.ZipFile(_long_path(archive_path), 'r') as zf:
            for info in zf.infolist():
                fixed = fix_zip_filename(info.filename)
                if os.name == 'nt':
                    fixed = fixed.replace('/', '\\')

                if info.is_dir():
                    os.makedirs(os.path.join(lp_target, fixed), exist_ok=True)
                else:
                    path = os.path.join(lp_target, fixed)
                    os.makedirs(os.path.dirname(path), exist_ok=True)
                    data = read_zip_entry(zf, info)
                    if data is not None:
                        with open(path, 'wb') as f:
                            f.write(data)
    elif fmt == 'gz':
        import tarfile
        with tarfile.open(_long_path(archive_path), 'r:gz') as tf:
            tf.extractall(target_dir)
    elif fmt == 'tar':
        import tarfile
        with tarfile.open(_long_path(archive_path), 'r:') as tf:
            tf.extractall(target_dir)
    elif fmt == '7z':
        import py7zr
        with py7zr.SevenZipFile(_long_path(archive_path), 'r') as z:
            z.extractall(target_dir)
    elif fmt == 'rar':
        import rarfile
        with rarfile.RarFile(_long_path(archive_path), 'r') as rf:
            rf.extractall(target_dir)
    else:
        raise ValueError(f'不支持的压缩格式: {fmt}')


def _expand_nested_archives(directory, archive_dirs):
    """递归展开目录中的嵌套压缩文件。

    所有内部路径保持干净（无 \\\\?\\ 前缀），仅在 OS 调用时加前缀。
    archive_dirs: dict, 记录 展开后的目录规范路径 -> 原始压缩文件名
    """
    failed = set()  # 记录解压失败的路径，防止死循环
    while True:
        archives = []
        for root, _, files in os.walk(_long_path(directory)):
            root = _strip_lp(root)  # 去掉前缀，保持路径干净
            for fname in files:
                fpath = os.path.join(root, fname)
                if _is_archive_file(fname) and fpath not in failed:
                    archives.append(fpath)
        if not archives:
            break
        for fpath in archives:
            if not os.path.exists(_long_path(fpath)):
                continue
            fname = os.path.basename(fpath)
            parent = os.path.dirname(fpath)
            stem = _safe_dir_name(os.path.splitext(fname)[0])
            sub_dir = os.path.join(parent, stem)
            if os.path.exists(_long_path(sub_dir)):
                sub_dir += '_解压'
            try:
                _extract_archive_to_dir(fpath, sub_dir)
                archive_dirs[os.path.normpath(sub_dir)] = fname
                os.remove(_long_path(fpath))
            except Exception as e:
                logger.warning('嵌套解压失败 %s: %s', fname, e)
                failed.add(fpath)
                # 清理可能残留的部分解压目录
                if os.path.isdir(_long_path(sub_dir)):
                    shutil.rmtree(_long_path(sub_dir), ignore_errors=True)


# ---------------------------------------------------------------------------
# 树形清单生成
# ---------------------------------------------------------------------------

def _build_dir_tree(directory, display_name, archive_dirs):
    """从目录结构构建树形字典。"""
    norm = os.path.normpath(directory)
    ldir = _long_path(directory)
    orig_name = archive_dirs.get(norm)
    node = {
        'name': orig_name or display_name,
        'is_archive': orig_name is not None,
        'children': [],
    }
    try:
        entries = sorted(os.listdir(ldir), key=str.lower)
    except OSError:
        return node
    dirs, files = [], []
    for e in entries:
        full = os.path.join(directory, e)
        if os.path.isdir(_long_path(full)):
            dirs.append(e)
        else:
            files.append(e)
    for d in dirs:
        node['children'].append(
            _build_dir_tree(os.path.join(directory, d), d, archive_dirs))
    for f in files:
        try:
            size = os.path.getsize(_long_path(os.path.join(directory, f)))
        except OSError:
            size = 0
        node['children'].append({'name': f, 'size': size})
    return node


def _render_tree(node, lines, prefix='', is_last=True, is_root=True, depth=0):
    """渲染树形结构为文本行。"""
    name = node['name']
    children = node.get('children', [])
    if is_root:
        lines.append(name)
    else:
        connector = '└── ' if is_last else '├── '
        suffix = ''
        if node.get('is_archive'):
            suffix = '  [压缩包]'
        elif children:
            suffix = '/'
        elif 'size' in node:
            suffix = f'  ({_format_file_size(node["size"])})'
        lines.append(prefix + connector + name + suffix)
    child_prefix = prefix if is_root else (prefix + ('    ' if is_last else '│   '))
    for i, child in enumerate(children):
        # 第一级：目录与目录之间、目录与文件之间插入带 │ 的空行
        if is_root and i > 0:
            prev = children[i - 1]
            if prev.get('children') or child.get('children'):
                lines.append('│')
        _render_tree(child, lines, child_prefix,
                     is_last=(i == len(children) - 1), is_root=False,
                     depth=depth + 1)


# ---------------------------------------------------------------------------
# 扁平化输出
# ---------------------------------------------------------------------------

def _unique_name(existing, name):
    """确保文件名在集合中唯一。"""
    if name not in existing:
        existing.add(name)
        return name
    base, ext = os.path.splitext(name)
    idx = 1
    while True:
        candidate = f'{base}({idx}){ext}'
        if candidate not in existing:
            existing.add(candidate)
            return candidate
        idx += 1


def _flatten_to_dir(src_dir, dst_dir, names_seen):
    """将 src_dir 中所有文件扁平收集到 dst_dir。"""
    os.makedirs(_long_path(dst_dir), exist_ok=True)
    for root, _, files in os.walk(_long_path(src_dir)):
        for fname in files:
            src = os.path.join(root, fname)
            unique = _unique_name(names_seen, fname)
            shutil.copy2(src, os.path.join(_long_path(dst_dir), unique))


def _flatten_to_two_levels(src_dir, dst_dir):
    """保留 src_dir 的前两层目录结构，第二层之后的内容扁平到第二层目录内。

    - 根文件    → dst_dir/文件
    - 根目录 D1 → dst_dir/D1/
        - D1 下文件    → dst_dir/D1/文件
        - D1 下目录 D2 → dst_dir/D1/D2/ （D2 及更深层级的所有文件扁平到此）

    嵌套压缩包已由 _expand_nested_archives 物化为同名（去扩展名）目录，自然计入层级。
    """
    os.makedirs(_long_path(dst_dir), exist_ok=True)
    root_seen = set()
    for entry in sorted(os.listdir(_long_path(src_dir)), key=str.lower):
        src = os.path.join(src_dir, entry)
        if os.path.isfile(_long_path(src)):
            unique = _unique_name(root_seen, entry)
            shutil.copy2(_long_path(src), os.path.join(_long_path(dst_dir), unique))
        elif os.path.isdir(_long_path(src)):
            d1_dst = os.path.join(dst_dir, entry)
            os.makedirs(_long_path(d1_dst), exist_ok=True)
            d1_seen = set()
            for sub in sorted(os.listdir(_long_path(src)), key=str.lower):
                sub_src = os.path.join(src, sub)
                if os.path.isfile(_long_path(sub_src)):
                    unique = _unique_name(d1_seen, sub)
                    shutil.copy2(_long_path(sub_src), os.path.join(_long_path(d1_dst), unique))
                elif os.path.isdir(_long_path(sub_src)):
                    d2_dst = os.path.join(d1_dst, sub)
                    # D2 及以下全部扁平；D2 目录内部与 d1_seen 无关，独立命名空间
                    _flatten_to_dir(sub_src, d2_dst, set())


# ---------------------------------------------------------------------------
# 后台解压主流程
# ---------------------------------------------------------------------------

def _do_extract(app, task_id, archive_path, extract_dir):
    """后台线程解压文件。

    流程：
    1. 解压到临时目录（保留原始结构）
    2. 递归展开嵌套压缩文件（压缩包→同名目录，去掉扩展名）
    3. 生成树形文件清单
    4. 输出到最终目录：保留前两层目录结构，第二层之后的内容扁平到第二层目录
    5. 写入清单
    """
    with app.app_context():
        task = UnzipTask.query.get(task_id)
        if not task:
            return
        try:
            # --- 1. 解压到临时目录 ---
            temp_dir = tempfile.mkdtemp(
                dir=os.path.dirname(extract_dir), prefix='_tmp_')
            try:
                _extract_archive_to_dir(archive_path, temp_dir)

                # --- 2. 递归展开嵌套压缩文件（视同目录） ---
                archive_dirs = {}  # norm_path -> 原始压缩文件名
                _expand_nested_archives(temp_dir, archive_dirs)

                # --- 3. 生成树形文件清单（基于展开后的完整结构） ---
                tree = _build_dir_tree(
                    temp_dir, task.original_filename, archive_dirs)
                manifest_lines = []
                _render_tree(tree, manifest_lines)

                # --- 4. 保留前两层目录结构输出 ---
                _flatten_to_two_levels(temp_dir, extract_dir)

                # --- 5. 写入清单 ---
                manifest_path = os.path.join(extract_dir, '文件清单.txt')
                with open(_long_path(manifest_path), 'w', encoding='utf-8') as f:
                    f.write('\n'.join(manifest_lines))

            finally:
                shutil.rmtree(_long_path(temp_dir), ignore_errors=True)

            task.file_count = _count_files(extract_dir)
            task.status = 'completed'
            task.complete_time = datetime.utcnow()
            db.session.commit()
            logger.info('解压完成: %s, 文件数: %d',
                        task.original_filename, task.file_count)
        except ImportError as e:
            logger.error('解压失败（缺少依赖）: %s', e)
            task.status = 'failed'
            task.error_msg = f'缺少依赖: {e}'
            task.complete_time = datetime.utcnow()
            db.session.commit()
        except Exception as e:
            logger.error('解压失败: %s, 错误: %s', task.original_filename, e)
            task.status = 'failed'
            task.error_msg = str(e)
            task.complete_time = datetime.utcnow()
            db.session.commit()


# ---------------------------------------------------------------------------
# 路由
# ---------------------------------------------------------------------------

@bp.route('/unzip')
@login_required
def unzip_page():
    """解压助手页面"""
    enterprises = []
    if current_user.is_super_admin:
        enterprises = Enterprise.query.filter(Enterprise.status == STATUS_ACTIVE)\
            .order_by(Enterprise.name.asc()).all()
    return render_template('unzip.html', enterprises=enterprises)


@bp.route('/unzip/<int:task_id>')
@login_required
def unzip_detail(task_id):
    """压缩包详情页"""
    task = _get_owned_task(task_id)
    # 幂等：若已有非 error 的 ParseTask（正在解析 / 已解析），页面把 "AI 分析"
    # 按钮换成「跳转分析结果」链接，避免用户重复发起相同任务
    existing_parse = (
        ParseTask.query
        .filter_by(source_unzip_task_id=task.id)
        .filter(ParseTask.status != 'error')
        .order_by(ParseTask.created_at.desc())
        .first()
    )
    return render_template('unzip_detail.html', task=task,
                           archive_size_text=_format_file_size(task.archive_size),
                           onlyoffice_url=PREVIEW_CONFIG['onlyoffice_url'],
                           existing_parse=existing_parse)


def _finalize_unzip_upload(archive_path, original_filename, user_id, enterprise_id):
    """业务终态：建 UnzipTask + 启动后台解压线程。

    archive_path 已经是落定的最终路径，`api_unzip_upload`（单次上传）和
    `api_unzip_upload_complete`（分片上传）共用此函数以保证终态一致。
    """
    archive_name = os.path.basename(archive_path)
    archive_size = os.path.getsize(archive_path)
    timestamp = os.path.splitext(archive_name)[0]
    extract_folder = os.path.join(UNZIP_CONFIG['extract_dir'], timestamp)
    os.makedirs(extract_folder, exist_ok=True)

    task = UnzipTask(
        original_filename=original_filename,
        archive_name=archive_name,
        archive_size=archive_size,
        extract_folder=extract_folder,
        user_id=user_id,
        enterprise_id=enterprise_id,
    )
    db.session.add(task)
    db.session.commit()

    app = current_app._get_current_object()
    t = threading.Thread(
        target=_do_extract, args=(app, task.id, archive_path, extract_folder)
    )
    t.daemon = True
    t.start()
    return task


def _new_archive_path(ext):
    """生成一个新的、文件名不冲突的 archive 路径。

    使用 UTC 时间戳 + 毫秒 + 短 uuid 尾巴，避免多用户并发上传时的命名冲突。
    """
    ts = datetime.utcnow().strftime('%Y%m%d_%H%M%S_%f')[:-3]  # 精确到毫秒
    name = f'{ts}{ext}'
    path = os.path.join(UNZIP_CONFIG['upload_dir'], name)
    if os.path.exists(path):
        import uuid
        path = os.path.join(UNZIP_CONFIG['upload_dir'], f'{ts}_{uuid.uuid4().hex[:6]}{ext}')
    return path


@bp.route('/api/unzip/upload', methods=['POST'])
@login_required
def api_unzip_upload():
    """上传压缩包并后台解压（单次上传，适合小文件）。

    大文件请改用分片上传接口（/api/unzip/upload/init|chunk|complete），
    受 Flask MAX_CONTENT_LENGTH 限制的单次上传对几百 MB 以上文件不可靠。
    """
    try:
        if 'file' not in request.files:
            return jsonify({'error': '没有选择文件'}), 400
        file = request.files['file']
        if file.filename == '':
            return jsonify({'error': '没有选择文件'}), 400
        if not _allowed_unzip_file(file.filename):
            return jsonify({'error': '不支持的文件格式'}), 400

        original_filename = file.filename
        ext = os.path.splitext(original_filename)[1].lower()
        archive_path = _new_archive_path(ext)
        file.save(archive_path)

        task = _finalize_unzip_upload(
            archive_path=archive_path,
            original_filename=original_filename,
            user_id=current_user.id,
            enterprise_id=current_user.enterprise_id,
        )
        return jsonify({'success': True, 'task_id': task.id, 'message': '上传成功，正在解压...'})
    except Exception as e:
        logger.error(f'上传失败: {e}')
        return jsonify({'error': f'上传失败: {str(e)}'}), 500


# ---------------------------------------------------------------------------
# 分片上传接口（大文件用）
# ---------------------------------------------------------------------------
# 客户端流程：
#   1. POST /api/unzip/upload/init       - 传 filename/file_size/total_chunks/file_md5
#   2. POST /api/unzip/upload/chunk * N  - 循环传 upload_id + chunk_index + chunk
#      （支持断点续传：客户端随时用 /status/<upload_id> 查已收分片）
#   3. POST /api/unzip/upload/complete   - 传 upload_id，服务端合并 + 校验 MD5 + 建 task
# 所有接口共用 Session 鉴权（@login_required）。
# 详见 app/services/chunked_upload.py。


@bp.route('/api/unzip/upload/init', methods=['POST'])
@login_required
def api_unzip_upload_init():
    """初始化分片上传会话，返回 upload_id。"""
    data = request.get_json(silent=True) or {}
    filename = (data.get('filename') or '').strip()
    if not filename:
        return jsonify({'error': '缺少 filename'}), 400
    if not _allowed_unzip_file(filename):
        return jsonify({'error': '不支持的文件格式'}), 400
    try:
        file_size = int(data.get('file_size', 0))
        total_chunks = int(data.get('total_chunks', 0))
    except (TypeError, ValueError):
        return jsonify({'error': 'file_size / total_chunks 必须为整数'}), 400
    # file_md5 可选：浏览器端不算 MD5 时传空串
    file_md5 = (data.get('file_md5') or '').strip()

    try:
        upload_id = current_app.chunked_uploader.init_session(
            user_id=current_user.id,
            namespace='unzip',
            filename=filename,
            file_size=file_size,
            total_chunks=total_chunks,
            file_md5=file_md5,
            extra_meta={'enterprise_id': current_user.enterprise_id},
        )
    except ChunkedUploadError as e:
        return jsonify({'error': str(e)}), 400
    return jsonify({'success': True, 'upload_id': upload_id})


@bp.route('/api/unzip/upload/chunk', methods=['POST'])
@login_required
def api_unzip_upload_chunk():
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


@bp.route('/api/unzip/upload/status/<upload_id>')
@login_required
def api_unzip_upload_status(upload_id):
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


@bp.route('/api/unzip/upload/complete', methods=['POST'])
@login_required
def api_unzip_upload_complete():
    """合并所有分片 + 校验 MD5，搬到业务目录，建 UnzipTask，启动解压。"""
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
    ext = os.path.splitext(original_filename)[1].lower()
    archive_path = _new_archive_path(ext)
    try:
        os.replace(str(merged_path), archive_path)
    except Exception as e:
        logger.exception('搬运合并文件失败: %s', e)
        try:
            merged_path.unlink(missing_ok=True)
        except Exception:
            pass
        return jsonify({'error': f'搬运文件失败: {e}'}), 500

    try:
        task = _finalize_unzip_upload(
            archive_path=archive_path,
            original_filename=original_filename,
            user_id=current_user.id,
            enterprise_id=current_user.enterprise_id,
        )
    except Exception as e:
        logger.exception('创建解压任务失败: %s', e)
        try:
            os.remove(archive_path)
        except Exception:
            pass
        return jsonify({'error': f'创建任务失败: {e}'}), 500

    return jsonify({'success': True, 'task_id': task.id, 'message': '上传成功，正在解压...'})


@bp.route('/api/unzip/upload/abort', methods=['POST'])
@login_required
def api_unzip_upload_abort():
    """主动放弃上传（清理分片会话）。幂等。"""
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


@bp.route('/api/unzip/tasks')
@login_required
def api_unzip_tasks():
    """获取解压任务列表（按企业过滤，排除标书下载自动创建的解压任务）"""
    from app.models import BidDownloadTask
    # 排除被 BidDownloadTask 引用的解压任务（标书下载自动创建）
    linked_ids = db.session.query(BidDownloadTask.unzip_task_id).filter(
        BidDownloadTask.unzip_task_id.isnot(None)
    ).subquery()
    query = scope_query(UnzipTask.query, UnzipTask.enterprise_id)
    query = query.filter(~UnzipTask.id.in_(db.session.query(linked_ids.c.unzip_task_id)))
    # super_admin 可按企业筛选
    if current_user.is_super_admin:
        ent_id = request.args.get('enterprise_id', type=int)
        if ent_id:
            query = query.filter(UnzipTask.enterprise_id == ent_id)
    tasks = query.order_by(UnzipTask.upload_time.desc()).limit(100).all()
    items = []
    for t in tasks:
        items.append({
            'id': t.id,
            'original_filename': t.original_filename,
            'archive_size': _format_file_size(t.archive_size),
            'file_count': t.file_count,
            'status': t.status,
            'status_text': {'processing': '进行中', 'completed': '已完成', 'failed': '失败'}.get(t.status, t.status),
            'upload_time': fmt_cn(t.upload_time),
            'complete_time': fmt_cn(t.complete_time),
            'error_msg': t.error_msg or '',
        })
    return jsonify({'tasks': items})


@bp.route('/api/unzip/tasks/<int:task_id>', methods=['DELETE'])
@login_required
def api_unzip_task_delete(task_id):
    """删除解压任务"""
    task = _get_owned_task(task_id)
    # 清除关联的 BidDownloadTask 外键引用
    BidDownloadTask.query.filter_by(unzip_task_id=task_id).update({'unzip_task_id': None})
    if task.archive_name:
        archive_path = os.path.join(UNZIP_CONFIG['upload_dir'], task.archive_name)
        if os.path.exists(archive_path):
            os.remove(archive_path)
    if task.extract_folder and os.path.isdir(task.extract_folder):
        shutil.rmtree(task.extract_folder, ignore_errors=True)
    db.session.delete(task)
    db.session.commit()
    return jsonify({'success': True})


@bp.route('/api/unzip/tasks/<int:task_id>/files')
@login_required
def api_unzip_task_files(task_id):
    """获取解压任务的文件列表（含两级目录）"""
    task = _get_owned_task(task_id)
    if not task.extract_folder or not os.path.isdir(task.extract_folder):
        return jsonify({'files': []})
    files = []
    base = task.extract_folder
    # 一级目录 + 二级目录
    for name in sorted(os.listdir(base)):
        full = os.path.join(base, name)
        if os.path.isdir(full):
            files.append({
                'name': name,
                'path': name.replace('\\', '/'),
                'size': '-',
                'type': 'dir',
                'depth': 1,
            })
            for sub in sorted(os.listdir(full)):
                sub_full = os.path.join(full, sub)
                if os.path.isdir(sub_full):
                    rel = os.path.relpath(sub_full, base).replace('\\', '/')
                    files.append({
                        'name': sub,
                        'path': rel,
                        'size': '-',
                        'type': 'dir',
                        'depth': 2,
                    })
    # 所有文件
    for root, _, filenames in os.walk(base):
        for fname in filenames:
            fpath = os.path.join(root, fname)
            rel = os.path.relpath(fpath, base)
            files.append({
                'name': fname,
                'path': rel.replace('\\', '/'),
                'size': _format_file_size(os.path.getsize(fpath)),
                'type': 'file',
            })
    # 文件清单置顶
    files.sort(key=lambda f: (
        0 if (f.get('type') == 'file' and f['name'] == '文件清单.txt') else
        1 if f.get('type') == 'dir' else
        2,
        f['path'].lower()
    ))
    return jsonify({'files': files})


def _resolve_unzip_file(task_id):
    """解析解压文件路径，返回 (task, full_path)。"""
    task = _get_owned_task(task_id)
    file_path = request.args.get('path', '')
    if not file_path or not task.extract_folder:
        abort(400)
    full_path = os.path.normpath(os.path.join(task.extract_folder, file_path))
    if not full_path.startswith(os.path.normpath(task.extract_folder)):
        abort(403)
    if not os.path.isfile(full_path):
        abort(404)
    return task, full_path


@bp.route('/api/unzip/tasks/<int:task_id>/download')
@login_required
def api_unzip_task_download(task_id):
    """下载解压任务中的单个文件"""
    _, full_path = _resolve_unzip_file(task_id)
    return send_file(full_path, as_attachment=True)


@bp.route('/api/unzip/tasks/<int:task_id>/raw')
def api_unzip_task_raw(task_id):
    """返回解压文件原始内容（无鉴权，供 OnlyOffice 回调取文件）。"""
    _, full_path = _resolve_unzip_file(task_id)
    ext = os.path.splitext(full_path)[1].lower()
    text_exts = {'.txt', '.log', '.md', '.json', '.xml', '.csv', '.ini', '.cfg', '.yml', '.yaml'}
    if ext in text_exts:
        with open(full_path, 'r', encoding='utf-8', errors='replace') as f:
            data = f.read()
        # ?preview=true 时返回美化的 HTML 预览页面，保证换行和缩进正常显示
        if request.args.get('preview'):
            import html as html_mod
            escaped = html_mod.escape(data)
            filename = os.path.basename(full_path)
            page = (
                '<!DOCTYPE html><html><head><meta charset="utf-8">'
                f'<title>{html_mod.escape(filename)}</title>'
'<style>body{margin:0;padding:1.5rem;font-family:Consolas,"Courier New",monospace;'
                'font-size:16px;background:#f8f9fa;color:#333;}'
                'pre{white-space:pre-wrap;word-wrap:break-word;line-height:2;}</style>'
                f'</head><body><pre>{escaped}</pre></body></html>'
            )
            return current_app.response_class(page, mimetype='text/html; charset=utf-8')
        return current_app.response_class(
            data,
            mimetype='text/plain; charset=utf-8',
            headers={'Content-Disposition': 'inline'}
        )
    mime, _ = mimetypes.guess_type(full_path)
    return send_file(full_path, as_attachment=False, mimetype=mime or 'application/octet-stream')


@bp.route('/api/unzip/tasks/<int:task_id>/download_archive')
@login_required
def api_unzip_task_download_archive(task_id):
    """下载原始压缩包"""
    task = _get_owned_task(task_id)
    if not task.archive_name:
        abort(404)
    archive_path = os.path.join(UNZIP_CONFIG['upload_dir'], task.archive_name)
    if not os.path.isfile(archive_path):
        abort(404)
    return send_file(archive_path, as_attachment=True,
                     download_name=task.original_filename)


@bp.route('/api/unzip/tasks/<int:task_id>/download_all')
@login_required
def api_unzip_task_download_all(task_id):
    """打包下载所有解压文件"""
    task = _get_owned_task(task_id)
    if not task.extract_folder or not os.path.isdir(task.extract_folder):
        abort(404)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for root, _, filenames in os.walk(task.extract_folder):
            for fname in filenames:
                fpath = os.path.join(root, fname)
                arcname = os.path.relpath(fpath, task.extract_folder)
                zf.write(fpath, arcname)
    buf.seek(0)
    download_name = compute_extract_zip_name(task.original_filename, task.extract_folder)
    return send_file(buf, as_attachment=True,
                     download_name=download_name,
                     mimetype='application/zip')


@bp.route('/api/unzip/tasks/<int:task_id>/download_selected', methods=['POST'])
@login_required
def api_unzip_task_download_selected(task_id):
    """打包下载勾选的文件"""
    task = _get_owned_task(task_id)
    if not task.extract_folder or not os.path.isdir(task.extract_folder):
        abort(404)
    paths = request.get_json(silent=True) or []
    if not isinstance(paths, list) or not paths:
        abort(400)
    base_norm = os.path.normpath(task.extract_folder)
    buf = io.BytesIO()
    added_arcws = set()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for rel in paths:
            full = os.path.normpath(os.path.join(task.extract_folder, rel))
            if not full.startswith(base_norm):
                continue
            
            def _add(path):
                arcname = os.path.relpath(path, task.extract_folder)
                if arcname not in added_arcws:
                    zf.write(path, arcname)
                    added_arcws.add(arcname)

            if os.path.isfile(full):
                _add(full)
            elif os.path.isdir(full):
                for root, _, filenames in os.walk(full):
                    for fname in filenames:
                        _add(os.path.join(root, fname))
    buf.seek(0)
    base = os.path.splitext(task.original_filename)[0]
    return send_file(buf, as_attachment=True,
                     download_name=f'{base}_批量下载.zip',
                     mimetype='application/zip')


# ---------------------------------------------------------------------------
# OnlyOffice 预览
# ---------------------------------------------------------------------------

_OFFICE_EXT_MAP = {
    '.doc': ('word', 'doc'), '.docx': ('word', 'docx'),
    '.xls': ('cell', 'xls'), '.xlsx': ('cell', 'xlsx'),
    '.ppt': ('slide', 'ppt'), '.pptx': ('slide', 'pptx'),
    '.odt': ('word', 'odt'), '.ods': ('cell', 'ods'), '.odp': ('slide', 'odp'),
    '.csv': ('cell', 'csv'), '.txt': ('word', 'txt'), '.rtf': ('word', 'rtf'),
    '.wps': ('word', 'wps'), '.et': ('cell', 'et'), '.dps': ('slide', 'dps'),
}


def _build_jwt(payload, secret):
    """生成 OnlyOffice 所需的 JWT token (HS256)。"""
    compact = (',', ':')
    header = base64.urlsafe_b64encode(json.dumps(
        {"alg": "HS256", "typ": "JWT"}, separators=compact).encode()).rstrip(b'=')
    body = base64.urlsafe_b64encode(
        json.dumps(payload, separators=compact).encode()).rstrip(b'=')
    signature = base64.urlsafe_b64encode(hmac.new(
        secret.encode(), header + b'.' + body, hashlib.sha256
    ).digest()).rstrip(b'=')
    return (header + b'.' + body + b'.' + signature).decode()


@bp.route('/api/unzip/tasks/<int:task_id>/preview')
@login_required
def api_unzip_task_preview(task_id):
    """OnlyOffice 文档预览页（解压文件）"""
    task = _get_owned_task(task_id)
    file_path = request.args.get('path', '')
    if not file_path or not task.extract_folder:
        abort(400)

    full_path = os.path.normpath(os.path.join(task.extract_folder, file_path))
    if not full_path.startswith(os.path.normpath(task.extract_folder)):
        abort(403)
    if not os.path.isfile(full_path):
        abort(404)

    display_name = os.path.basename(file_path)
    oo_url = PREVIEW_CONFIG['onlyoffice_url']
    if not oo_url:
        abort(501, 'OnlyOffice 未配置')

    ext = os.path.splitext(display_name)[1].lower()
    doc_info = _OFFICE_EXT_MAP.get(ext)
    if not doc_info:
        abort(400, f'不支持的文件类型: {ext}')
    doc_type, file_type = doc_info

    # 优先使用内部地址供 OnlyOffice 回调取文件（同机部署避免绕外网）
    internal_base = PREVIEW_CONFIG.get('internal_url', '').rstrip('/')
    if not internal_base:
        internal_base = request.host_url.rstrip('/')
    file_url = internal_base + url_for(
        'unzip.api_unzip_task_raw', task_id=task_id, path=file_path)

    doc_key = hashlib.md5(f'unzip:{task_id}:{file_path}'.encode()).hexdigest()[:20]

    config = {
        'document': {
            'fileType': file_type,
            'key': doc_key,
            'title': display_name,
            'url': file_url,
            'permissions': {
                'edit': False,
                'download': True,
                'print': True,
                'comment': False,
                'review': False,
            },
        },
        'documentType': doc_type,
        'editorConfig': {
            'mode': 'view',
            'lang': 'zh-CN',
            'user': {
                'id': str(current_user.id) if current_user.is_authenticated else '0',
                'name': current_user.display_name if current_user.is_authenticated else '访客',
            },
        },
        'type': 'desktop',
        'height': '100%',
        'width': '100%',
    }

    jwt_secret = PREVIEW_CONFIG['jwt_secret']
    if jwt_secret:
        token = _build_jwt(config, jwt_secret)
        config['token'] = token

    return render_template('onlyoffice_preview.html',
                           config_json=json.dumps(config),
                           onlyoffice_url=oo_url,
                           display_name=display_name)


@bp.route('/api/unzip/tasks/<int:task_id>/files', methods=['DELETE'])
@login_required
def api_unzip_task_file_delete(task_id):
    """删除解压任务中的单个文件"""
    task = _get_owned_task(task_id)
    file_path = request.args.get('path', '')
    if not file_path or not task.extract_folder:
        abort(400)
    full_path = os.path.normpath(os.path.join(task.extract_folder, file_path))
    if not full_path.startswith(os.path.normpath(task.extract_folder)):
        abort(403)
    if not os.path.isfile(full_path):
        abort(404)
    os.remove(full_path)
    # 更新文件计数
    task.file_count = _count_files(task.extract_folder)
    db.session.commit()
    return jsonify({'success': True, 'file_count': task.file_count})
