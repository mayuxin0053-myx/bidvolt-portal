"""客户端版本管理路由

- 管理员：版本列表 / 上传 / 发布 / 撤回 / 删除
- 客户端：检查更新 / 下载安装包
"""

import hashlib
import logging
import os
from urllib.parse import quote

from flask import (
    Blueprint, Response, abort, current_app, flash, jsonify,
    make_response, redirect, render_template, request, send_file, url_for,
)
from flask_login import login_required

from app import db
from app.config import CLIENT_PACKAGES_DIR, NGINX_X_ACCEL_PREFIX, USE_NGINX_X_ACCEL
from app.models import ClientVersion
from app.utils.permissions import super_admin_required
from app.services.update_cache import refresh_cache, compare_versions

logger = logging.getLogger(__name__)

bp = Blueprint('client_versions', __name__)

# 安装包存储目录（可通过 CLIENT_PACKAGES_DIR 指向外挂只读/可写卷）
_basedir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_VERSION_DIR = CLIENT_PACKAGES_DIR or os.path.join(_basedir, 'client_versions')
os.makedirs(_VERSION_DIR, exist_ok=True)


def _get_packages_dir() -> str:
    return (
        str(current_app.config.get('CLIENT_PACKAGES_DIR') or '').strip()
        or _VERSION_DIR
    )


def _resolve_client_package_file(file_path: str) -> tuple[str | None, str | None]:
    """解析客户端安装包路径。

    优先使用记录中的 file_path；若跨平台迁移（如 Windows 路径迁入 Linux 容器）
    导致原路径不可达，则回退检查 CLIENT_PACKAGES_DIR 下的同名文件。
    返回 (resolved_abs_path, rel_posix_under_packages_dir_or_None)。
    """
    if not file_path:
        return None, None

    pkg_dir = os.path.realpath(_get_packages_dir())
    candidates = [file_path]
    # 兼容 Windows 反斜杠路径在 Linux 容器中取 basename
    basename = os.path.basename(file_path.replace('\\', '/'))
    if basename:
        candidates.append(os.path.join(pkg_dir, basename))

    resolved = None
    for cand in candidates:
        if cand and os.path.isfile(cand):
            resolved = os.path.realpath(cand)
            break

    if not resolved:
        return None, None

    rel_posix = None
    try:
        if os.path.commonpath([pkg_dir, resolved]) == pkg_dir:
            rel_posix = os.path.relpath(resolved, pkg_dir).replace('\\', '/')
    except ValueError:
        rel_posix = None

    return resolved, rel_posix


# ─── 管理员页面 ──────────────────────────────────────────────

@bp.route('/client-versions')
@login_required
@super_admin_required
def client_versions():
    """版本管理列表页"""
    versions = ClientVersion.query.order_by(ClientVersion.created_at.desc()).all()
    return render_template('client_versions.html', versions=versions)


@bp.route('/api/admin/client-versions', methods=['POST'])
@login_required
@super_admin_required
def api_version_upload():
    """上传新版本安装包"""
    version = (request.form.get('version') or '').strip()
    release_notes = (request.form.get('release_notes') or '').strip()
    is_mandatory = request.form.get('is_mandatory') == '1'

    if not version:
        return jsonify({'error': '版本号不能为空'}), 400

    # 版本号格式校验
    import re
    if not re.match(r'^\d+\.\d+\.\d+$', version):
        return jsonify({'error': '版本号格式应为 x.y.z'}), 400

    # 检查重复
    if ClientVersion.query.filter_by(version=version).first():
        return jsonify({'error': f'版本 {version} 已存在'}), 400

    # 安装包文件
    if 'file' not in request.files:
        return jsonify({'error': '缺少安装包文件'}), 400
    upload = request.files['file']
    if not upload or not upload.filename:
        return jsonify({'error': '文件名为空'}), 400

    # 保存文件
    ext = os.path.splitext(upload.filename)[1].lower()
    if ext not in ('.exe', '.msi'):
        return jsonify({'error': '仅支持 .exe / .msi 安装包'}), 400

    save_name = f'BidCopilot_Setup_{version}{ext}'
    save_path = os.path.join(_get_packages_dir(), save_name)

    # 计算 SHA-256
    sha256 = hashlib.sha256()
    file_size = 0
    with open(save_path, 'wb') as f:
        while True:
            chunk = upload.stream.read(8192)
            if not chunk:
                break
            f.write(chunk)
            sha256.update(chunk)
            file_size += len(chunk)

    file_hash = sha256.hexdigest()

    record = ClientVersion(
        version=version,
        file_path=save_path,
        file_size=file_size,
        file_hash=file_hash,
        release_notes=release_notes,
        is_mandatory=is_mandatory,
        is_published=False,
    )
    db.session.add(record)
    db.session.commit()
    logger.info('新版本已上传: %s (%d bytes, sha256=%s)', version, file_size, file_hash[:16])

    return jsonify({'success': True, 'id': record.id})


@bp.route('/api/admin/client-versions/<int:version_id>/publish', methods=['POST'])
@login_required
@super_admin_required
def api_version_publish(version_id):
    """发布版本"""
    v = ClientVersion.query.get_or_404(version_id)
    if v.is_published:
        return jsonify({'error': '该版本已发布'}), 400
    if not v.file_path or not os.path.isfile(v.file_path):
        return jsonify({'error': '安装包文件不存在，无法发布'}), 400

    v.is_published = True
    from datetime import datetime
    v.published_at = datetime.utcnow()
    db.session.commit()

    refresh_cache()
    logger.info('版本 %s 已发布', v.version)
    return jsonify({'success': True})


@bp.route('/api/admin/client-versions/<int:version_id>/revoke', methods=['POST'])
@login_required
@super_admin_required
def api_version_revoke(version_id):
    """撤回版本"""
    v = ClientVersion.query.get_or_404(version_id)
    if not v.is_published:
        return jsonify({'error': '该版本未发布'}), 400

    v.is_published = False
    v.published_at = None
    db.session.commit()

    refresh_cache()
    logger.info('版本 %s 已撤回', v.version)
    return jsonify({'success': True})


@bp.route('/api/admin/client-versions/<int:version_id>', methods=['PUT'])
@login_required
@super_admin_required
def api_version_update(version_id):
    """编辑版本条目（版本号/强制更新/更新说明）。"""
    v = ClientVersion.query.get_or_404(version_id)
    payload = request.get_json(silent=True) or {}

    version = str(payload.get('version') or '').strip()
    release_notes = str(payload.get('release_notes') or '').strip()
    mandatory_raw = payload.get('is_mandatory', False)
    if isinstance(mandatory_raw, bool):
        is_mandatory = mandatory_raw
    else:
        is_mandatory = str(mandatory_raw).strip().lower() in {'1', 'true', 'yes', 'on'}

    if not version:
        return jsonify({'error': '版本号不能为空'}), 400

    import re
    if not re.match(r'^\d+\.\d+\.\d+$', version):
        return jsonify({'error': '版本号格式应为 x.y.z'}), 400

    duplicated = ClientVersion.query.filter(
        ClientVersion.version == version,
        ClientVersion.id != v.id,
    ).first()
    if duplicated:
        return jsonify({'error': f'版本 {version} 已存在'}), 400

    old_version = v.version
    if version != old_version and v.file_path and os.path.isfile(v.file_path):
        ext = os.path.splitext(v.file_path)[1].lower()
        if ext in ('.exe', '.msi'):
            new_file_path = os.path.join(_get_packages_dir(), f'BidCopilot_Setup_{version}{ext}')
            if os.path.abspath(new_file_path) != os.path.abspath(v.file_path):
                if os.path.exists(new_file_path):
                    return jsonify({'error': f'安装包文件已存在: {os.path.basename(new_file_path)}'}), 400
                try:
                    os.rename(v.file_path, new_file_path)
                    v.file_path = new_file_path
                except Exception as e:
                    logger.exception('重命名安装包失败: %s', e)
                    return jsonify({'error': f'重命名安装包失败: {e}'}), 500

    v.version = version
    v.is_mandatory = is_mandatory
    v.release_notes = release_notes
    db.session.commit()

    if v.is_published:
        refresh_cache()

    logger.info('版本已编辑: id=%s %s -> %s (mandatory=%s)', v.id, old_version, v.version, v.is_mandatory)
    return jsonify({'success': True})


@bp.route('/api/admin/client-versions/<int:version_id>', methods=['DELETE'])
@login_required
@super_admin_required
def api_version_delete(version_id):
    """删除版本"""
    v = ClientVersion.query.get_or_404(version_id)
    if v.is_published:
        return jsonify({'error': '请先撤回再删除'}), 400

    # 删除安装包文件
    if v.file_path and os.path.isfile(v.file_path):
        try:
            os.remove(v.file_path)
        except Exception:
            pass

    db.session.delete(v)
    db.session.commit()
    logger.info('版本 %s 已删除', v.version)
    return jsonify({'success': True})


@bp.route('/api/admin/client-versions')
@login_required
@super_admin_required
def api_version_list():
    """版本列表 API"""
    versions = ClientVersion.query.order_by(ClientVersion.created_at.desc()).all()
    return jsonify({'versions': [v.to_dict() for v in versions]})


# ─── 客户端 API ──────────────────────────────────────────────

@bp.route('/api/client/check-update')
def api_check_update():
    """客户端检查更新

    Query params:
      current_version: 当前客户端版本号
    """
    current_version = (request.args.get('current_version') or '').strip()
    if not current_version:
        resp = make_response(jsonify({'available': False}), 200)
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    # 直查 DB 获取最新已发布版本（解决多进程缓存不一致问题）
    v = ClientVersion.query.filter_by(is_published=True).order_by(ClientVersion.created_at.desc()).first()
    if not v:
        resp = make_response(jsonify({'available': False}), 200)
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    latest_version = v.version
    if not compare_versions(current_version, latest_version):
        resp = make_response(jsonify({'available': False}), 200)
        resp.headers['Cache-Control'] = 'no-store'
        return resp

    resp = make_response(jsonify({
        'available': True,
        'file_available': bool(_resolve_client_package_file(v.file_path or '')[0]),
        'version': latest_version,
        'mandatory': v.is_mandatory or False,
        'file_size': v.file_size or 0,
        'file_hash': v.file_hash or '',
        'release_notes': v.release_notes or '',
        'download_url': url_for('client_versions.api_download_version', version=latest_version, _external=False),
    }), 200)
    resp.headers['Cache-Control'] = 'no-store'
    return resp


@bp.route('/api/client/download/<version>')
def api_download_version(version):
    """下载指定版本安装包。

    当 USE_NGINX_X_ACCEL=1 且文件位于 CLIENT_PACKAGES_DIR 下时，
    返回 X-Accel-Redirect 交由 Nginx 零拷贝直出，不占用 Gunicorn 工作线程；
    默认关闭（本地直跑 8080 保持原 send_file 行为不变）。
    """
    v = ClientVersion.query.filter_by(version=version, is_published=True).first()
    if not v:
        abort(404)

    resolved_path, rel_posix = _resolve_client_package_file(v.file_path or '')
    if not resolved_path:
        abort(404)

    # 历史记录保留原物理路径，浏览器始终收到与发布版本匹配的建议文件名。
    extension = os.path.splitext(resolved_path)[1].lower()
    download_name = f'BidCopilot_Setup_{v.version}{extension}'
    use_x_accel = bool(current_app.config.get('USE_NGINX_X_ACCEL', USE_NGINX_X_ACCEL))
    if use_x_accel and rel_posix:
        prefix = str(
            current_app.config.get('NGINX_X_ACCEL_PREFIX') or NGINX_X_ACCEL_PREFIX
        ).rstrip('/')
        encoded_rel = quote(rel_posix, safe='/')
        encoded_name = quote(download_name)
        resp = Response(b'', status=200, mimetype='application/octet-stream')
        resp.headers['X-Accel-Redirect'] = f'{prefix}/{encoded_rel}'
        resp.headers['Content-Disposition'] = (
            f'attachment; filename="{download_name}"; filename*=UTF-8\'\'{encoded_name}'
        )
        resp.headers['Cache-Control'] = 'no-store'
        resp.headers['X-Content-Type-Options'] = 'nosniff'
        if v.file_hash:
            resp.headers['ETag'] = f'"{v.file_hash}"'
        return resp

    if use_x_accel and not rel_posix:
        logger.warning(
            'USE_NGINX_X_ACCEL 已启用，但安装包 %s 不在 CLIENT_PACKAGES_DIR (%s) 下，回退 send_file',
            resolved_path,
            _get_packages_dir(),
        )

    return send_file(resolved_path, as_attachment=True, download_name=download_name)
