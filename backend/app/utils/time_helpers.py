"""公告业务时间按北京时间入库，审计时间按 UTC 入库。"""

from datetime import datetime, timezone, timedelta

# 中国时区 UTC+8
_CN_TZ = timezone(timedelta(hours=8))


def cn_now():
    """返回当前中国时间"""
    return datetime.now(_CN_TZ)


def cn_now_naive():
    """与 ECP 公告的无时区北京时间比较时使用。"""
    return cn_now().replace(tzinfo=None)


def fmt_cn_local(dt, fmt='%Y-%m-%d %H:%M', default='-'):
    """公告时间直接格式化，只有带时区的值才需要转换为北京时间。"""
    if dt is None:
        return default
    if dt.tzinfo is not None:
        dt = dt.astimezone(_CN_TZ)
    return dt.strftime(fmt)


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
