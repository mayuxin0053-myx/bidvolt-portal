"""通用分片上传服务。

同时给 "解压助手 (/api/unzip/upload)" 和 "下载回调 (/api/bid-download/tasks/callback)"
共用的分片上传基础设施。

文件系统布局::

    {chunks_dir}/
        {upload_id}/              # 每个上传会话一个目录，upload_id = uuid4.hex (32 位)
            session.json          # 会话元数据（初始化后只读）
            chunk_000000          # 分片文件（0 填充 6 位索引）
            chunk_000001
            ...
        {upload_id}_merged        # 合并后的文件（complete 后由调用方搬到业务目录）

并发设计要点（gunicorn 多 worker 环境下安全）：
- 分片写入无锁：每个分片对应一个独立文件，POSIX/Windows 文件系统保证单文件写入原子性。
- `received` 列表通过扫目录动态获取，**不写回** session.json，避免跨进程竞写。
- 保存分片时先写临时文件再 os.replace，保证读取方永远看到完整分片。
- 清理线程幂等：用 shutil.rmtree(ignore_errors=True) 容忍并发清理冲突。

安全约束：
- user_id 绑定：init 时记录，后续 chunk/status/complete/abort 均校验同一 user。
- namespace 字段：业务标识（如 'unzip' / 'bid_download'），调用方可据此再校验。
- upload_id 格式限制：仅接受 32 位 hex，禁止客户端传入自定义 ID（防路径注入）。
- file_md5 /complete 时强校验，不匹配立即清理合并产物并报错。
"""

import hashlib
import json
import logging
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional


logger = logging.getLogger(__name__)


_UPLOAD_ID_PATTERN = re.compile(r'^[a-f0-9]{32}$')
_CHUNK_PATTERN = re.compile(r'^chunk_(\d{6})$')
_SESSION_FILE = 'session.json'
_MERGED_SUFFIX = '_merged'
_MERGED_STALE_SECONDS = 3600  # 合并产物 1 小时未被业务搬走视为孤立


class ChunkedUploadError(Exception):
    """分片上传业务错误：参数非法、分片不完整、MD5 不匹配等。"""


class ChunkedUploadNotFound(ChunkedUploadError):
    """上传会话不存在或已过期 → HTTP 404。"""


class ChunkedUploadForbidden(ChunkedUploadError):
    """当前用户无权访问此上传会话 → HTTP 403。"""


class ChunkedUploader:
    """通用分片上传管理器。

    典型用法（业务路由侧）::

        uploader = current_app.chunked_uploader
        upload_id = uploader.init_session(
            user_id=current_user.id,
            namespace='unzip',
            filename=data['filename'],
            file_size=data['file_size'],
            total_chunks=data['total_chunks'],
            file_md5=data['file_md5'],
        )
        # 客户端传完所有 chunk 后
        merged_path, session = uploader.complete(upload_id, current_user.id)
        # 业务终态：把 merged_path 搬到业务目录、建 task、触发后续逻辑
    """

    def __init__(self, chunks_dir: str, ttl_hours: int = 24):
        self.chunks_dir = Path(chunks_dir)
        self.ttl_seconds = max(int(ttl_hours), 1) * 3600
        self.chunks_dir.mkdir(parents=True, exist_ok=True)

    # -- Public API -----------------------------------------------------------

    def init_session(
        self,
        *,
        user_id: int,
        namespace: str,
        filename: str,
        file_size: int,
        total_chunks: int,
        file_md5: str,
        extra_meta: Optional[dict[str, Any]] = None,
    ) -> str:
        """初始化分片上传会话，返回 upload_id。

        参数校验失败抛 ChunkedUploadError。
        """
        if not isinstance(filename, str) or not filename.strip():
            raise ChunkedUploadError('filename 不合法')
        if not isinstance(file_size, int) or file_size <= 0:
            raise ChunkedUploadError('file_size 必须为正整数')
        if not isinstance(total_chunks, int) or total_chunks <= 0:
            raise ChunkedUploadError('total_chunks 必须为正整数')
        # file_md5 可选：传入时必须为 32 位 hex，服务端 complete 时强校验；
        # 未传（空字符串）则跳过 MD5 校验（适合浏览器端无法方便算 MD5 的场景）。
        if file_md5 and (not isinstance(file_md5, str)
                         or not re.match(r'^[a-fA-F0-9]{32}$', file_md5)):
            raise ChunkedUploadError('file_md5 必须为 32 位十六进制字符串或空字符串')
        if not isinstance(namespace, str) or not namespace:
            raise ChunkedUploadError('namespace 不合法')

        upload_id = uuid.uuid4().hex
        session_dir = self.chunks_dir / upload_id
        session_dir.mkdir(parents=True, exist_ok=False)

        session = {
            'upload_id': upload_id,
            'user_id': user_id,
            'namespace': namespace,
            'filename': filename,
            'file_size': file_size,
            'total_chunks': total_chunks,
            'file_md5': (file_md5 or '').lower(),
            'extra_meta': extra_meta or {},
            'created_at': time.time(),
        }
        _write_json_atomic(session_dir / _SESSION_FILE, session)
        logger.info(
            '[ChunkedUpload] init %s/%s filename=%r size=%s chunks=%s user=%s',
            namespace, upload_id, filename, file_size, total_chunks, user_id,
        )
        return upload_id

    def save_chunk(
        self,
        *,
        upload_id: str,
        chunk_index: int,
        chunk_storage,  # werkzeug FileStorage
        user_id: int,
    ) -> list[int]:
        """保存单个分片，返回目录里当前已收的 chunk_index 排序列表。

        幂等：重传同一个 chunk_index 会覆盖原文件（内容一致则无影响）。
        """
        session = self._load_and_check_session(upload_id, user_id)
        total = session['total_chunks']
        if not isinstance(chunk_index, int) or not (0 <= chunk_index < total):
            raise ChunkedUploadError(f'chunk_index 越界: {chunk_index}/{total}')

        session_dir = self.chunks_dir / upload_id
        chunk_path = session_dir / f'chunk_{chunk_index:06d}'
        # 先写临时文件再原子替换，避免读取方读到半成品
        tmp_path = session_dir / f'.tmp_chunk_{chunk_index:06d}_{uuid.uuid4().hex}'
        try:
            chunk_storage.save(str(tmp_path))
            os.replace(tmp_path, chunk_path)
        except Exception:
            # 出错时清理临时文件，不影响其他分片
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass
            raise
        return self._list_received(session_dir)

    def get_status(self, upload_id: str, user_id: int) -> dict[str, Any]:
        """查询会话状态，用于客户端断点续传。"""
        session = self._load_and_check_session(upload_id, user_id)
        session_dir = self.chunks_dir / upload_id
        return {
            'upload_id': upload_id,
            'namespace': session['namespace'],
            'filename': session['filename'],
            'file_size': session['file_size'],
            'total_chunks': session['total_chunks'],
            'file_md5': session['file_md5'],
            'received': self._list_received(session_dir),
            'created_at': session['created_at'],
        }

    def complete(
        self,
        upload_id: str,
        user_id: int,
    ) -> tuple[Path, dict[str, Any]]:
        """合并所有分片 + 校验 MD5，返回 (合并文件路径, session 元数据)。

        业务终态由调用方处理：
        1. 把 merged_path 搬到业务目录（os.replace）
        2. 创建业务 task / 更新 DB
        3. 返回响应给客户端

        失败行为：
        - 分片不完整 → 抛 ChunkedUploadError，不删除会话（允许客户端补传后重试）
        - MD5 不匹配 → 删除 merged_path，抛 ChunkedUploadError，不删除会话
        - 其他异常 → 删除 merged_path 和临时文件，抛出
        - 成功 → 删除整个 session_dir（只保留 merged_path 给调用方）
        """
        session = self._load_and_check_session(upload_id, user_id)
        total = session['total_chunks']
        session_dir = self.chunks_dir / upload_id
        received = self._list_received(session_dir)
        if len(received) != total:
            missing = sorted(set(range(total)) - set(received))
            raise ChunkedUploadError(
                f'分片不完整 {len(received)}/{total}，缺失前 10: {missing[:10]}'
            )

        merged_path = self.chunks_dir / f'{upload_id}{_MERGED_SUFFIX}'
        expected_md5 = session.get('file_md5') or ''
        do_md5 = bool(expected_md5)
        md5 = hashlib.md5() if do_md5 else None

        try:
            with open(merged_path, 'wb') as out:
                for i in range(total):
                    chunk_path = session_dir / f'chunk_{i:06d}'
                    if not chunk_path.exists():
                        raise ChunkedUploadError(f'合并时发现分片 {i} 丢失')
                    with open(chunk_path, 'rb') as cf:
                        while True:
                            buf = cf.read(1024 * 1024)
                            if not buf:
                                break
                            out.write(buf)
                            if do_md5:
                                md5.update(buf)

            if do_md5:
                actual_md5 = md5.hexdigest()
                if actual_md5 != expected_md5:
                    merged_path.unlink(missing_ok=True)
                    raise ChunkedUploadError(
                        f'MD5 校验失败: expected={expected_md5}, actual={actual_md5}'
                    )

            merged_size = merged_path.stat().st_size
            if merged_size != session['file_size']:
                merged_path.unlink(missing_ok=True)
                raise ChunkedUploadError(
                    f'合并后大小不匹配: expected={session["file_size"]}, actual={merged_size}'
                )
        except ChunkedUploadError:
            raise
        except Exception as e:
            try:
                merged_path.unlink(missing_ok=True)
            except Exception:
                pass
            raise ChunkedUploadError(f'合并分片失败: {e}') from e

        # 全部校验通过，清理分片目录（保留 merged_path 给调用方）
        shutil.rmtree(session_dir, ignore_errors=True)
        logger.info(
            '[ChunkedUpload] complete %s/%s merged=%s size=%s',
            session['namespace'], upload_id, merged_path, merged_path.stat().st_size,
        )
        return merged_path, session

    def abort(self, upload_id: str, user_id: int) -> None:
        """主动放弃上传。幂等，不存在时静默返回。"""
        try:
            self._load_and_check_session(upload_id, user_id)
        except ChunkedUploadNotFound:
            return
        session_dir = self.chunks_dir / upload_id
        shutil.rmtree(session_dir, ignore_errors=True)
        logger.info('[ChunkedUpload] abort %s', upload_id)

    def cleanup_expired(self) -> int:
        """清理过期会话和孤立的合并产物。返回清理数量。

        规则：
        - 会话目录：session.json 的 created_at 超过 ttl_hours 则删除；
          若 session.json 缺失，用目录 mtime 兜底判断。
        - 合并产物 {upload_id}_merged：mtime 超过 1 小时仍存在即视为
          "调用方忘记搬走"，删除。
        """
        now = time.time()
        cleaned = 0
        if not self.chunks_dir.exists():
            return 0

        for entry in self.chunks_dir.iterdir():
            try:
                if entry.is_dir() and _UPLOAD_ID_PATTERN.match(entry.name):
                    session_file = entry / _SESSION_FILE
                    if session_file.exists():
                        try:
                            sess = json.loads(session_file.read_text(encoding='utf-8'))
                            created_at = float(sess.get('created_at', 0))
                        except Exception:
                            created_at = entry.stat().st_mtime
                    else:
                        created_at = entry.stat().st_mtime
                    if now - created_at > self.ttl_seconds:
                        shutil.rmtree(entry, ignore_errors=True)
                        cleaned += 1
                        logger.info('[ChunkedUpload] cleaned expired session: %s', entry.name)
                elif entry.is_file() and entry.name.endswith(_MERGED_SUFFIX):
                    if now - entry.stat().st_mtime > _MERGED_STALE_SECONDS:
                        entry.unlink(missing_ok=True)
                        cleaned += 1
                        logger.info('[ChunkedUpload] cleaned stale merged: %s', entry.name)
            except Exception as e:
                logger.warning('[ChunkedUpload] cleanup error for %s: %s', entry, e)
        return cleaned

    # -- Internals ------------------------------------------------------------

    def _load_and_check_session(self, upload_id: str, user_id: int) -> dict[str, Any]:
        if not isinstance(upload_id, str) or not _UPLOAD_ID_PATTERN.match(upload_id):
            raise ChunkedUploadError('upload_id 格式不合法')
        session_file = self.chunks_dir / upload_id / _SESSION_FILE
        if not session_file.exists():
            raise ChunkedUploadNotFound(f'上传会话不存在或已过期: {upload_id}')
        try:
            session = json.loads(session_file.read_text(encoding='utf-8'))
        except Exception as e:
            raise ChunkedUploadNotFound(f'会话文件损坏: {e}') from e
        if session.get('user_id') != user_id:
            raise ChunkedUploadForbidden('无权访问此上传会话')
        return session

    def _list_received(self, session_dir: Path) -> list[int]:
        received: list[int] = []
        try:
            for entry in session_dir.iterdir():
                m = _CHUNK_PATTERN.match(entry.name)
                if m:
                    received.append(int(m.group(1)))
        except FileNotFoundError:
            pass
        return sorted(received)


def _write_json_atomic(path: Path, data: dict[str, Any]) -> None:
    """原子写 JSON：先写临时文件再 os.replace，防止读取方看到半成品。"""
    tmp = path.parent / f'.tmp_{path.name}_{uuid.uuid4().hex}'
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False)
        os.replace(tmp, path)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        raise


def start_cleanup_thread(
    uploader: ChunkedUploader,
    interval_minutes: int = 60,
) -> threading.Thread:
    """启动后台清理线程，每 interval_minutes 分钟扫一次过期会话。

    多 worker 环境下每个 worker 会各启一个线程，并发清理通过
    shutil.rmtree(ignore_errors=True) 幂等处理。
    """
    interval = max(int(interval_minutes), 1) * 60

    def _run() -> None:
        # 启动时先等一下再跑，避免进程启动瞬间扎堆
        time.sleep(min(interval, 30))
        while True:
            try:
                n = uploader.cleanup_expired()
                if n > 0:
                    logger.info('[ChunkedUpload] cleanup round removed %d items', n)
            except Exception as e:
                logger.warning('[ChunkedUpload] cleanup round error: %s', e)
            time.sleep(interval)

    t = threading.Thread(target=_run, daemon=True, name='ChunkedUploadCleanup')
    t.start()
    return t
