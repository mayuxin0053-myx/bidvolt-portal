"""角色权限装饰器与数据过滤工具

提供三种装饰器：
    @super_admin_required        仅系统管理员可访问
    @enterprise_admin_required   系统管理员或企业管理员可访问
    @login_required              （由 flask-login 提供，普通登录即可）

以及数据过滤 helper `scope_query(query, column)`，按当前登录用户角色
对 query 施加租户隔离过滤。
"""

from functools import wraps

from flask import abort, jsonify, request
from flask_login import current_user

from app.models import ROLE_SUPER_ADMIN, ROLE_ENTERPRISE_ADMIN


def _is_api_request():
    """判断当前请求是否为 API（JSON 响应）。"""
    path = request.path or ''
    if path.startswith('/api/'):
        return True
    accept = request.headers.get('Accept', '')
    return 'application/json' in accept


def _deny(msg, code):
    """根据请求类型返回 JSON 错误或 abort。"""
    if _is_api_request():
        return jsonify({'error': msg}), code
    abort(code)


def super_admin_required(func):
    """仅允许系统管理员访问（role=super_admin）"""
    @wraps(func)
    def wrapper(*args, **kwargs):
        if not current_user.is_authenticated:
            return _deny('请先登录', 401)
        if not current_user.is_super_admin:
            return _deny('仅系统管理员可访问', 403)
        return func(*args, **kwargs)
    return wrapper


def enterprise_admin_required(func):
    """允许系统管理员或企业管理员访问"""
    @wraps(func)
    def wrapper(*args, **kwargs):
        if not current_user.is_authenticated:
            return _deny('请先登录', 401)
        if current_user.role not in (ROLE_SUPER_ADMIN, ROLE_ENTERPRISE_ADMIN):
            return _deny('权限不足', 403)
        return func(*args, **kwargs)
    return wrapper


def scope_query(query, enterprise_column):
    """按当前用户角色对 query 施加租户过滤。

    - super_admin：不过滤，返回全部数据
    - 其他角色：仅返回 enterprise_id 等于当前用户 enterprise_id 的数据

    用法示例：
        q = UnzipTask.query
        q = scope_query(q, UnzipTask.enterprise_id)

    Args:
        query: SQLAlchemy Query 对象
        enterprise_column: 模型上的 enterprise_id 列（如 UnzipTask.enterprise_id）

    Returns:
        过滤后的 Query 对象
    """
    if not current_user.is_authenticated:
        # 未登录直接返回空结果
        return query.filter(enterprise_column == -1)
    if current_user.is_super_admin:
        return query
    eid = current_user.enterprise_id
    if eid is None:
        # 未分配企业的非 super_admin 用户，看不到任何业务数据
        return query.filter(enterprise_column == -1)
    return query.filter(enterprise_column == eid)


def can_manage_user(target_user):
    """判断当前登录用户是否可以管理（编辑/删除）target_user。

    规则：
    - super_admin：可管理所有用户
    - enterprise_admin：可管理同企业的所有用户（含自己和其他管理员），不能跨企业、不能管理 super_admin
    - member：不能管理任何用户
    """
    if not current_user.is_authenticated:
        return False
    if current_user.is_super_admin:
        return True
    if current_user.is_enterprise_admin:
        if not current_user.enterprise_id:
            return False
        if target_user.enterprise_id != current_user.enterprise_id:
            return False
        # 企业管理员可管理本企业所有用户，但不能管理 super_admin
        return target_user.role != ROLE_SUPER_ADMIN
    return False
