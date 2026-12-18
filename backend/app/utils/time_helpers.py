"""时间格式化工具：UTC → 本地时间（中国 UTC+8）"""

from datetime import datetime, timezone, timedelta

# 中国时区 UTC+8
_CN_TZ = timezone(timedelta(hours=8))


def cn_now():
    """返回当前中国时间"""
    return datetime.now(_CN_TZ)


def utc_to_cn(dt):
    """将 UTC datetime 转为中国时间，None 返回 None"""
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(_CN_TZ)


def fmt_cn(dt, fmt='%Y-%m-%d %H:%M', default='-'):
    """UTC datetime → 中国时间格式化字符串，None 返回 default"""
    if dt is None:
        return default
    return utc_to_cn(dt).strftime(fmt)
