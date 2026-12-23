#!/usr/bin/env python3
"""幂等注册/更新官网 client_version 安装包元数据。

适用场景：
1. 首次部署 3090 或云端 Linux 后，把外挂卷中的 BidCopilot_Setup_1.1.1.exe 注册到数据库；
2. 后续热更新时，只需把新包放入外挂目录 client_packages/ 并执行本脚本，
   无需重建 Docker 镜像。

用法示例（容器内）：
    docker compose exec -T portal-backend python /app/deploy_scripts/seed_client_version.py \
        --version 1.1.1 \
        --file /data/client_packages/BidCopilot_Setup_1.1.1.exe \
        --release-notes "弈举投标助手 v1.1.1 正式版"
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys

DEFAULT_VERSION = '1.1.1'
DEFAULT_FILENAME = f"BidCopilot_Setup_{DEFAULT_VERSION}.exe"
VERSION_RE = re.compile(r'^\d+\.\d+\.\d+$')


def _ensure_backend_on_path() -> None:
    """兼容容器路径（/app/backend）与本地仓库路径（<repo>/backend）。"""
    candidates = []
    env_backend = os.environ.get('PORTAL_BACKEND_DIR')
    if env_backend:
        candidates.append(Path(env_backend))
    script_dir = Path(__file__).resolve().parent
    candidates.extend([
        Path('/app/backend'),
        script_dir.parent.parent.parent / 'backend',
        Path.cwd() / 'backend',
        Path.cwd(),
    ])
    for cand in candidates:
        if (cand / 'app' / '__init__.py').is_file():
            p = str(cand)
            if p not in sys.path:
                sys.path.insert(0, p)
            return


def compute_file_sha256(file_path: Path) -> tuple[int, str]:
    sha256 = hashlib.sha256()
    size = 0
    with file_path.open('rb') as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            sha256.update(chunk)
            size += len(chunk)
    return size, sha256.hexdigest()


def seed_client_version(
    *,
    version: str,
    file_path: str | Path,
    expected_sha256: str = '',
    release_notes: str = '',
    is_mandatory: bool = False,
    publish: bool = True,
    revoke_others: bool = False,
    flask_app=None,
) -> dict:
    """幂等写入或更新 ClientVersion 记录，返回执行摘要字典。"""
    version = version.strip()
    if not VERSION_RE.match(version):
        raise ValueError(f'版本号格式非法（需为 x.y.z）: {version!r}')

    pkg_path = Path(file_path).resolve()
    if not pkg_path.is_file():
        raise FileNotFoundError(f'安装包文件不存在: {pkg_path}')

    file_size, actual_sha256 = compute_file_sha256(pkg_path)
    expected = (expected_sha256 or os.environ.get('CLIENT_PACKAGE_SHA256', '')).strip().lower()
    if not expected:
        for sidecar in (Path(f'{pkg_path}.sha256'), pkg_path.with_suffix('.sha256')):
            if sidecar.is_file():
                with sidecar.open(encoding='utf-8-sig') as stream:
                    fields = stream.readline().split()
                if not fields or not re.fullmatch(r'[0-9a-fA-F]{64}', fields[0]):
                    raise ValueError(f'无效的 SHA-256 文件: {sidecar}')
                expected = fields[0].lower()
                break
    if expected and actual_sha256.lower() != expected:
        raise ValueError(
            f'安装包 SHA-256 校验失败: expected={expected}, actual={actual_sha256}'
        )

    _ensure_backend_on_path()
    from app import create_app, db
    from app.models import ClientVersion
    from app.services.update_cache import refresh_cache

    app = flask_app or create_app()
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)

    with app.app_context():
        record = ClientVersion.query.filter_by(version=version).first()
        action = 'updated'
        changed = False

        if record is None:
            action = 'created'
            changed = True
            record = ClientVersion(
                version=version,
                file_path=str(pkg_path),
                file_size=file_size,
                file_hash=actual_sha256,
                release_notes=release_notes,
                is_mandatory=bool(is_mandatory),
                is_published=bool(publish),
                published_at=now_utc if publish else None,
            )
            db.session.add(record)
        else:
            desired_path = str(pkg_path)
            if record.file_path != desired_path:
                record.file_path = desired_path
                changed = True
            if (record.file_size or 0) != file_size:
                record.file_size = file_size
                changed = True
            if (record.file_hash or '').lower() != actual_sha256:
                record.file_hash = actual_sha256
                changed = True
            if release_notes and (record.release_notes or '') != release_notes:
                record.release_notes = release_notes
                changed = True
            if bool(record.is_mandatory) != bool(is_mandatory):
                record.is_mandatory = bool(is_mandatory)
                changed = True
            if bool(record.is_published) != bool(publish):
                record.is_published = bool(publish)
                record.published_at = now_utc if publish else None
                changed = True
            elif publish and record.published_at is None:
                record.published_at = now_utc
                changed = True

            if not changed:
                action = 'unchanged'

        revoked_versions: list[str] = []
        if revoke_others and publish:
            others = ClientVersion.query.filter(
                ClientVersion.version != version,
                ClientVersion.is_published.is_(True),
            ).all()
            for other in others:
                other.is_published = False
                other.published_at = None
                revoked_versions.append(other.version)
                changed = True

        if changed:
            db.session.commit()
            refresh_cache()

        return {
            'ok': True,
            'action': action,
            'id': record.id,
            'version': record.version,
            'file_path': record.file_path,
            'file_size': record.file_size,
            'file_hash': record.file_hash,
            'is_mandatory': bool(record.is_mandatory),
            'is_published': bool(record.is_published),
            'revoked_others': revoked_versions,
        }


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_dir = os.environ.get('CLIENT_PACKAGES_DIR', '/data/client_packages')
    parser = argparse.ArgumentParser(description='幂等注册/更新 BidCopilot 客户端安装包版本元数据')
    parser.add_argument('--version', default=DEFAULT_VERSION, help=f'版本号（默认 {DEFAULT_VERSION}）')
    parser.add_argument(
        '--file',
        default=None,
        help=f'外挂卷中的安装包路径（默认 {DEFAULT_FILENAME}）',
    )
    parser.add_argument(
        '--expected-sha256',
        default='',
        help='可选：期望的 SHA-256 校验和（不匹配则中止）',
    )
    parser.add_argument(
        '--release-notes',
        default='弈举投标助手正式版（外挂热更新通道发布）',
        help='版本更新说明',
    )
    parser.add_argument(
        '--mandatory',
        action='store_true',
        help='是否标记为强制更新',
    )
    parser.add_argument(
        '--draft',
        action='store_true',
        help='仅入库草稿，不发布（默认直接发布）',
    )
    parser.add_argument(
        '--revoke-others',
        action='store_true',
        help='发布当前版本时同时撤回其他已发布旧版本',
    )
    args = parser.parse_args(argv)
    if not args.file:
        args.file = os.path.join(default_dir, f'BidCopilot_Setup_{args.version}.exe')
    return args


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        summary = seed_client_version(
            version=args.version,
            file_path=args.file,
            expected_sha256=args.expected_sha256,
            release_notes=args.release_notes,
            is_mandatory=args.mandatory,
            publish=not args.draft,
            revoke_others=args.revoke_others,
        )
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1

    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
