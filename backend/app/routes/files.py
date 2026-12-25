"""文件相关路由（预览、下载、OnlyOffice 集成）"""

import base64
import hashlib
import hmac
import io
import json
import logging
import mimetypes
import os
import zipfile
from urllib.parse import quote

from flask import Blueprint, Response, abort, current_app, jsonify, make_response, render_template, request, send_file, url_for
from flask_login import current_user

from app import db
from app.config import (
    ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL,
    NOTICE_DOWNLOAD_ALL_MAX_MB,
    PREVIEW_CONFIG,
)
from app.models import Notice, NoticeScanCache
from app.utils.embed_extract import (
    extract_embedding,
    is_office_container,
    list_embeddings,
)
from app.utils.zip_helpers import (
    collect_zip_flat,
    extract_from_nested_zip,
    fix_zip_filename,
    list_zip_entries,
    read_zip_entry,
    unique_filename,
)

logger = logging.getLogger(__name__)

bp = Blueprint('files', __name__)


# ---------------------------------------------------------------------------
# 文件清单与缓存工具
# ---------------------------------------------------------------------------

def compute_files_sig(file_path):
    """计算公告目录下顶层文件的签名（name:size:mtime 的 md5）。

    用于判断 NoticeScanCache.files_json 是否过期。目录不存在返回空串。
    """
    if not file_path or not os.path.isdir(file_path):
        return ''
    parts = []
    try:
        for fname in sorted(os.listdir(file_path)):
            fpath = os.path.join(file_path, fname)
            if not os.path.isfile(fpath):
                continue
            st = os.stat(fpath)
            parts.append(f'{fname}:{st.st_size}:{int(st.st_mtime)}')
    except OSError:
        return ''
    return hashlib.md5('|'.join(parts).encode('utf-8')).hexdigest()


def list_notice_files(file_path):
    """扫描公告目录，返回全部最终文件（含内嵌对象）列表。

    与原 api_notice_files 内的扫描逻辑完全一致，单独抽出便于复用/缓存。
    """
    all_files = []
    if not file_path or not os.path.isdir(file_path):
        return all_files

    for fname in sorted(os.listdir(file_path)):
        fpath = os.path.join(file_path, fname)
        if not os.path.isfile(fpath):
            continue
        if fname.lower().endswith('.zip'):
            with open(fpath, 'rb') as f:
                entries = list_zip_entries(f, prefix=f'zip:{fname}')
            all_files.extend(entries)
        else:
            all_files.append({
                'name': fname,
                'path': f'raw:{fname}',
                'size': os.path.getsize(fpath),
            })
            if is_office_container(fname):
                try:
                    with open(fpath, 'rb') as f:
                        embeds = list_embeddings(f.read(), fname)
                    for emb in embeds:
                        all_files.append({
                            'name': emb['name'],
                            'path': f'raw:{fname}>embed:{emb["internal_path"]}',
                            'size': emb['size'],
                        })
                except Exception:
                    pass
    return all_files


def update_files_cache(notice):
    """重算并写入 NoticeScanCache.files_json / files_sig。

    供扫描流程或 API 端的 cache miss 路径调用。出错时静默忽略。
    返回 (files_list, sig)。
    """
    files = list_notice_files(notice.file_path)
    sig = compute_files_sig(notice.file_path)
    try:
        cache = NoticeScanCache.query.filter_by(notice_id=notice.id).first()
        if not cache:
            cache = NoticeScanCache(notice_id=notice.id)
            db.session.add(cache)
        cache.files_json = json.dumps(files, ensure_ascii=False)
        cache.files_sig = sig
        db.session.commit()
    except Exception as e:
        db.session.rollback()
        logger.warning('写入 files 缓存失败 notice_id=%s: %s', notice.id, e)
    return files, sig


# ---------------------------------------------------------------------------
# 公告文件列表 API
# ---------------------------------------------------------------------------

@bp.route('/api/notices/<int:notice_id>/files')
def api_notice_files(notice_id):
    """返回公告关联的所有最终文件列表（递归展开 ZIP）。

    为避免每次访问都重新扫描 ZIP + 解析 Office 内嵌对象，命中缓存时零 IO：
    - 用 file_path 下顶层文件的 name:size:mtime 生成签名；
    - 签名与 NoticeScanCache.files_sig 一致时，直接返回 files_json；
    - 否则现算并回写缓存。
    """
    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    if not notice.file_path or not os.path.isdir(notice.file_path):
        return jsonify({'files': []})

    current_sig = compute_files_sig(notice.file_path)

    cache = NoticeScanCache.query.filter_by(notice_id=notice.id).first()
    if cache and cache.files_sig and cache.files_sig == current_sig and cache.files_json:
        try:
            return jsonify({'files': json.loads(cache.files_json)})
        except (ValueError, TypeError):
            pass  # 缓存损坏则走重算

    all_files, _ = update_files_cache(notice)
    return jsonify({'files': all_files})


# ---------------------------------------------------------------------------
# 文件解析 / 响应辅助
# ---------------------------------------------------------------------------

def _resolve_notice_file(nid, entry_path):
    """解析公告文件路径，返回 (磁盘路径, None) 或 (None, bytes)。

    支持 '>embed:<internal_path>' 后缀，用于提取 Office 文档内嵌对象。
    """
    notice = Notice.query.filter_by(notice_id=nid).first_or_404()
    if not notice.file_path or not os.path.isdir(notice.file_path):
        abort(404)

    # 分离内嵌路径
    embed_internal = None
    embed_marker = '>embed:'
    marker_pos = entry_path.find(embed_marker)
    if marker_pos != -1:
        embed_internal = entry_path[marker_pos + len(embed_marker):]
        entry_path = entry_path[:marker_pos]

    if entry_path.startswith('raw:'):
        fname = entry_path[4:]
        fpath = os.path.join(notice.file_path, fname)
        if not os.path.isfile(fpath):
            abort(404)
        if embed_internal:
            with open(fpath, 'rb') as f:
                parent_data = f.read()
            emb_data = extract_embedding(parent_data, embed_internal)
            if emb_data is None:
                abort(404)
            return None, emb_data
        return fpath, None

    if entry_path.startswith('zip:'):
        rest = entry_path[4:]
        parts = rest.split('>', 1)
        zip_name = parts[0]
        zip_path = os.path.join(notice.file_path, zip_name)
        if not os.path.isfile(zip_path):
            abort(404)
        if len(parts) < 2 or not parts[1]:
            return zip_path, None
        # 若有内嵌路径，拼回完整索引供 extract_from_nested_zip 处理
        index_path = parts[1]
        if embed_internal:
            index_path = f'{index_path}>embed:{embed_internal}'
        data = extract_from_nested_zip(zip_path, index_path)
        if data is None:
            abort(404)
        return None, data

    abort(400)


def _send_file_response(fpath, data, filename, as_attachment=False):
    """根据 _resolve_notice_file 的结果构造 HTTP 响应。"""
    if fpath:
        return send_file(fpath, as_attachment=as_attachment,
                         download_name=filename if as_attachment else None)
    mime, _ = mimetypes.guess_type(filename)
    if not mime:
        mime = 'application/octet-stream'
    disposition = 'attachment' if as_attachment else 'inline'
    encoded_name = quote(filename)
    return Response(data, mimetype=mime,
                    headers={'Content-Disposition': f"{disposition}; filename*=UTF-8''{encoded_name}"})


def _parse_file_args():
    """从请求参数提取并校验 notice_id / path / name。"""
    nid = request.args.get('notice_id', type=int)
    entry_path = request.args.get('path', '')
    display_name = request.args.get('name', 'file')
    if not nid or not entry_path:
        abort(400)
    return nid, entry_path, display_name


# ---------------------------------------------------------------------------
# 文件访问路由
# ---------------------------------------------------------------------------

@bp.route('/notices/file/raw')
def notice_file_raw():
    """返回原始文件内容，用于在线预览。"""
    nid, entry_path, display_name = _parse_file_args()
    fpath, data = _resolve_notice_file(nid, entry_path)
    return _send_file_response(fpath, data, display_name, as_attachment=False)


@bp.route('/notices/file/download')
def notice_file_download():
    """下载单个文件（强制作为附件下载）。"""
    nid, entry_path, display_name = _parse_file_args()
    fpath, data = _resolve_notice_file(nid, entry_path)
    return _send_file_response(fpath, data, display_name, as_attachment=True)


@bp.route('/api/notices/<int:notice_id>/files/download_all')
def api_notice_files_download_all(notice_id):
    """打包下载公告的所有文件。

    自动解压子压缩文件，去掉子目录只保留一级，文件名冲突自动重命名。
    公网部署时可通过 ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL=0 关闭实时内存打包，
    并通过 NOTICE_DOWNLOAD_ALL_MAX_MB（默认 50 MB）兜底防止高并发 OOM。
    """
    allow_download_all = bool(
        current_app.config.get(
            'ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL',
            ALLOW_PUBLIC_NOTICE_DOWNLOAD_ALL,
        )
    )
    if not allow_download_all:
        resp = make_response(jsonify({
            'code': 'PUBLIC_DOWNLOAD_ALL_DISABLED',
            'message': '公网官网已关闭公告附件全量打包下载，请查看单文件列表或前往企业工作台操作',
        }), 410)
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    notice = Notice.query.filter_by(notice_id=notice_id).first_or_404()
    if not notice.file_path or not os.path.isdir(notice.file_path):
        abort(404)

    max_mb = int(
        current_app.config.get('NOTICE_DOWNLOAD_ALL_MAX_MB', NOTICE_DOWNLOAD_ALL_MAX_MB) or 50
    )
    max_bytes = max(1, max_mb) * 1024 * 1024

    collected = []
    names_seen = set()

    for fname in sorted(os.listdir(notice.file_path)):
        fpath = os.path.join(notice.file_path, fname)
        if not os.path.isfile(fpath):
            continue
        if fname.lower().endswith('.zip'):
            collect_zip_flat(fpath, collected, names_seen)
        else:
            unique = unique_filename(names_seen, fname)
            with open(fpath, 'rb') as f:
                raw_data = f.read()
            collected.append((unique, raw_data))
            # 收集 Office/WPS 文档中的内嵌对象
            if is_office_container(fname):
                try:
                    for emb in list_embeddings(raw_data, fname):
                        emb_data = extract_embedding(raw_data, emb['internal_path'])
                        if emb_data:
                            emb_unique = unique_filename(names_seen, emb['name'])
                            collected.append((emb_unique, emb_data))
                except Exception:
                    pass

        total_bytes = sum(len(item_bytes) for _, item_bytes in collected)
        if total_bytes > max_bytes:
            resp = make_response(jsonify({
                'code': 'NOTICE_ARCHIVE_TOO_LARGE',
                'message': f'公告附件总大小超过单次打包上限（{max_mb} MB），请改用单文件下载',
            }), 413)
            resp.headers['Cache-Control'] = 'no-store'
            return resp

    if not collected:
        abort(404, '没有可下载的文件')

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf_out:
        for name, data in collected:
            zf_out.writestr(name, data)
    buf.seek(0)

    zip_name = (notice.project_name or notice.project_code or str(notice_id)) + '.zip'
    encoded_name = quote(zip_name)
    return Response(buf.getvalue(),
                    mimetype='application/zip',
                    headers={'Content-Disposition': f"attachment; filename*=UTF-8''{encoded_name}"})


# ---------------------------------------------------------------------------
# OnlyOffice 集成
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


@bp.route('/notices/file/preview')
def notice_file_preview():
    """OnlyOffice 文档预览页。"""
    nid = request.args.get('notice_id', type=int)
    entry_path = request.args.get('path', '')
    display_name = request.args.get('name', '')
    if not nid or not entry_path or not display_name:
        abort(400)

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
        'files.notice_file_raw', notice_id=nid, path=entry_path, name=display_name)

    # 将 internal_url 纳入 key，确保 URL 变更后旧缓存自动失效
    doc_key = hashlib.md5(
        f'{internal_base}:{nid}:{entry_path}'.encode()).hexdigest()[:20]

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
    token = ''
    if jwt_secret:
        token = _build_jwt(config, jwt_secret)
        config['token'] = token

    return render_template('onlyoffice_preview.html',
                           config_json=json.dumps(config),
                           onlyoffice_url=oo_url,
                           display_name=display_name)
