"""客户端版本更新缓存

管理员发布/撤回版本时调用 refresh_cache()，更新进程内存缓存。
中间件 / API 读取 get_cached_latest()，零 DB 查询。
"""

import logging
import threading

logger = logging.getLogger(__name__)

_lock = threading.Lock()

# 缓存结构：单条全局发布信息
# _cache = { version, mandatory, file_hash, file_size, download_path }
_cache: dict | None = None


def refresh_cache():
    """刷新全局版本缓存。发布/撤回时调用。"""
    from app.models import ClientVersion

    global _cache
    with _lock:
        try:
            latest = ClientVersion.query.filter_by(is_published=True).order_by(ClientVersion.created_at.desc()).first()
            if latest:
                _cache = {
                    'version': latest.version,
                    'mandatory': latest.is_mandatory,
                    'file_hash': latest.file_hash or '',
                    'file_size': latest.file_size or 0,
                    'download_path': latest.file_path or '',
                }
            else:
                _cache = None
            logger.info('更新缓存已刷新 (global): %s', (_cache or {}).get('version') or '-')
        except Exception as e:
            logger.error('刷新更新缓存失败: %s', e)


def refresh_all():
    """启动时加载全局最新已发布版本到缓存。"""
    refresh_cache()


def get_cached_latest() -> dict | None:
    """读取全局缓存，纯内存操作。"""
    with _lock:
        return _cache


def compare_versions(current: str, latest: str) -> bool:
    """比较语义版本，latest > current 时返回 True。"""
    def _parse(v: str):
        parts = v.strip().split('.')
        return tuple(int(p) for p in parts if p.isdigit())
    try:
        return _parse(latest) > _parse(current)
    except Exception:
        return latest > current
