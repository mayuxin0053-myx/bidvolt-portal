"""用户管理路由（多租户版）

权限规则：
- super_admin：可管理所有企业下的所有用户
- enterprise_admin：仅可管理本企业下的 member
- member：无权访问
"""

from flask import Blueprint, render_template, request, redirect, url_for, flash, abort
from flask_login import login_required, current_user

from app import db
from app.models import (
    User, Enterprise,
    ROLE_SUPER_ADMIN, ROLE_ENTERPRISE_ADMIN, ROLE_MEMBER,
    STATUS_ACTIVE, STATUS_DISABLED, STATUS_DELETED,
)
from app.utils.permissions import enterprise_admin_required, can_manage_user

bp = Blueprint('users', __name__)


_VALID_ROLES = (ROLE_SUPER_ADMIN, ROLE_ENTERPRISE_ADMIN, ROLE_MEMBER)
_VALID_STATUS = (STATUS_ACTIVE, STATUS_DISABLED)


def _role_display(role):
    return {
        ROLE_SUPER_ADMIN: '系统管理员',
        ROLE_ENTERPRISE_ADMIN: '企业管理员',
        ROLE_MEMBER: '普通用户',
    }.get(role, role or '')


def _status_display(status):
    return {
        STATUS_ACTIVE: '正常',
        STATUS_DISABLED: '已禁用',
    }.get(status, status or '')


def _selectable_roles():
    """当前登录用户可以分配的角色列表"""
    if current_user.is_super_admin:
        return [ROLE_SUPER_ADMIN, ROLE_ENTERPRISE_ADMIN, ROLE_MEMBER]
    if current_user.is_enterprise_admin:
        return [ROLE_MEMBER]
    return []


def _selectable_enterprises():
    """当前登录用户可以选择的企业列表（仅正常状态）"""
    if current_user.is_super_admin:
        return Enterprise.query.filter(Enterprise.status == STATUS_ACTIVE)\
            .order_by(Enterprise.name.asc()).all()
    if current_user.is_enterprise_admin and current_user.enterprise_id:
        ent = Enterprise.query.get(current_user.enterprise_id)
        return [ent] if ent and ent.status == STATUS_ACTIVE else []
    return []


# ---------------------------------------------------------------------------
# 列表页
# ---------------------------------------------------------------------------

@bp.route('/users')
@login_required
@enterprise_admin_required
def users():
    """用户管理页"""
    page = request.args.get('page', 1, type=int)
    keyword = (request.args.get('keyword') or '').strip()
    role_filter = (request.args.get('role') or '').strip()

    query = User.query.filter(User.status != STATUS_DELETED)
    # 企业管理员只能看本企业
    if current_user.is_enterprise_admin:
        query = query.filter(User.enterprise_id == current_user.enterprise_id)
    # super_admin 可选企业筛选
    ent_filter = None
    if current_user.is_super_admin:
        ent_filter = request.args.get('enterprise_id', type=int)
        if ent_filter:
            query = query.filter(User.enterprise_id == ent_filter)
    # 角色筛选
    if role_filter and role_filter in _VALID_ROLES:
        query = query.filter(User.role == role_filter)
    if keyword:
        like = f'%{keyword}%'
        query = query.filter(
            db.or_(User.username.like(like),
                   User.name.like(like),
                   User.email.like(like))
        )

    pagination = query.order_by(User.created_at.desc()).paginate(
        page=page, per_page=20, error_out=False,
    )
    # 预取企业信息（避免 N+1）
    enterprise_map = {
        e.id: e for e in Enterprise.query.all()
    }

    return render_template(
        'users.html',
        users=pagination.items,
        pagination=pagination,
        keyword=keyword,
        role_filter=role_filter,
        enterprise_map=enterprise_map,
        enterprises=Enterprise.query.filter(Enterprise.status == STATUS_ACTIVE)
                        .order_by(Enterprise.name.asc()).all()
                        if current_user.is_super_admin else [],
        enterprise_filter=ent_filter,
        role_display=_role_display,
        status_display=_status_display,
    )


# ---------------------------------------------------------------------------
# 新增用户
# ---------------------------------------------------------------------------

@bp.route('/users/add', methods=['GET', 'POST'])
@login_required
@enterprise_admin_required
def user_add():
    """添加用户"""
    enterprises = _selectable_enterprises()
    roles = _selectable_roles()

    if request.method == 'POST':
        username = request.form.get('username', '').strip()
        name = request.form.get('name', '').strip()
        email = request.form.get('email', '').strip()
        password = request.form.get('password', '')
        role = request.form.get('role', ROLE_MEMBER).strip()
        status = request.form.get('status', STATUS_ACTIVE).strip()

        # 企业字段：super_admin 可指定；其他角色固定为自己的企业
        if current_user.is_super_admin:
            enterprise_id = request.form.get('enterprise_id', type=int)
        else:
            enterprise_id = current_user.enterprise_id

        error = None
        if not username:
            error = '请输入用户名'
        elif not email:
            error = '请输入邮箱'
        elif not password:
            error = '请输入密码'
        elif role not in roles:
            error = '您无权分配该角色'
        elif status not in _VALID_STATUS:
            error = '状态取值非法'
        elif role == ROLE_SUPER_ADMIN:
            # super_admin 不能归属任何企业
            enterprise_id = None
        elif not enterprise_id:
            error = '非系统管理员必须指定所属企业'
        elif User.query.filter_by(username=username).first():
            error = '用户名已存在'
        elif User.query.filter_by(email=email).first():
            error = '邮箱已被注册'

        # 企业管理员只能在自己企业下添加
        if not error and current_user.is_enterprise_admin:
            if enterprise_id != current_user.enterprise_id:
                error = '无权为其他企业添加用户'

        if error:
            flash(error, 'error')
        else:
            user = User(
                username=username,
                name=name or None,
                email=email,
                role=role,
                status=status,
                enterprise_id=enterprise_id,
            )
            user.set_password(password)
            db.session.add(user)
            db.session.commit()
            flash('用户添加成功', 'success')
            return redirect(url_for('users.users'))

    return render_template(
        'user_form.html',
        title='添加用户',
        user=None,
        enterprises=enterprises,
        roles=roles,
        current_user_is_super_admin=current_user.is_super_admin,
        current_user_is_enterprise_admin=current_user.is_enterprise_admin,
        role_display=_role_display,
    )


# ---------------------------------------------------------------------------
# 编辑用户
# ---------------------------------------------------------------------------

@bp.route('/users/<int:user_id>/edit', methods=['GET', 'POST'])
@login_required
@enterprise_admin_required
def user_edit(user_id):
    """编辑用户"""
    user = User.query.get_or_404(user_id)
    if not can_manage_user(user):
        abort(403)

    enterprises = _selectable_enterprises()
    roles = _selectable_roles()
    # 若当前用户无权改变目标用户角色（例如 enterprise_admin 编辑 member），
    # 保留目标角色在下拉中显示但不可改
    if user.role not in roles:
        roles = roles + [user.role]

    if request.method == 'POST':
        name = request.form.get('name', '').strip()
        email = request.form.get('email', '').strip()
        password = request.form.get('password', '')
        role = request.form.get('role', user.role).strip()
        status = request.form.get('status', user.status or STATUS_ACTIVE).strip()

        if current_user.is_super_admin:
            enterprise_id = request.form.get('enterprise_id', type=int)
        else:
            enterprise_id = user.enterprise_id  # 企业管理员不能跨企业转移

        error = None
        if not email:
            error = '请输入邮箱'
        elif User.query.filter(User.id != user.id, User.email == email).first():
            error = '邮箱已被注册'
        elif status not in _VALID_STATUS:
            error = '状态取值非法'
        elif role not in _VALID_ROLES:
            error = '角色取值非法'
        elif role == ROLE_SUPER_ADMIN and not current_user.is_super_admin:
            error = '仅系统管理员可设置 super_admin'
        elif not current_user.is_super_admin and role != user.role:
            # 非系统管理员不能修改任何用户的角色
            error = '仅系统管理员可修改角色'
        elif role == ROLE_SUPER_ADMIN:
            # super_admin 不能归属任何企业，强制清除
            enterprise_id = None
        elif not enterprise_id:
            error = '非系统管理员必须指定所属企业'

        # 禁止禁用最后一个系统管理员
        if not error and user.role == ROLE_SUPER_ADMIN and status == STATUS_DISABLED:
            active_super_count = User.query.filter(
                User.role == ROLE_SUPER_ADMIN,
                User.status == STATUS_ACTIVE,
            ).count()
            if active_super_count <= 1:
                error = '系统中至少保留一个可用的系统管理员'

        # 禁止自降权 / 自改状态
        if not error and user.id == current_user.id:
            if role != user.role:
                error = '不能修改自己的角色'
            elif status != (user.status or STATUS_ACTIVE):
                error = '不能修改自己的状态'

        if error:
            flash(error, 'error')
        else:
            user.name = name or None
            user.email = email
            user.role = role
            user.status = status
            user.enterprise_id = enterprise_id
            if password:
                user.set_password(password)
            db.session.commit()
            flash('用户信息已更新', 'success')
            return redirect(url_for('users.users'))

    return render_template(
        'user_form.html',
        title='编辑用户',
        user=user,
        enterprises=enterprises,
        roles=roles,
        role_display=_role_display,
        current_user_is_super_admin=current_user.is_super_admin,
        current_user_is_enterprise_admin=current_user.is_enterprise_admin,
    )


# ---------------------------------------------------------------------------
# 停用 / 启用 / 删除用户
# ---------------------------------------------------------------------------

@bp.route('/users/<int:user_id>/disable', methods=['POST'])
@login_required
@enterprise_admin_required
def user_disable(user_id):
    """停用用户"""
    user = User.query.get_or_404(user_id)
    if user.id == current_user.id:
        flash('不能停用当前登录用户', 'error')
    elif not can_manage_user(user):
        flash('无权操作该用户', 'error')
    elif (user.status or STATUS_ACTIVE) == STATUS_DISABLED:
        flash('该用户已停用，无需重复操作', 'error')
    elif user.status == STATUS_DELETED:
        flash('该用户已删除', 'error')
    elif user.role == ROLE_SUPER_ADMIN:
        active_super_count = User.query.filter(
            User.role == ROLE_SUPER_ADMIN,
            User.status == STATUS_ACTIVE,
        ).count()
        if active_super_count <= 1:
            flash('系统中至少保留一个可用的系统管理员，无法停用', 'error')
        else:
            user.status = STATUS_DISABLED
            db.session.commit()
            flash('用户已停用', 'success')
    else:
        user.status = STATUS_DISABLED
        db.session.commit()
        flash('用户已停用', 'success')
    return redirect(url_for('users.users'))


@bp.route('/users/<int:user_id>/enable', methods=['POST'])
@login_required
@enterprise_admin_required
def user_enable(user_id):
    """启用用户"""
    user = User.query.get_or_404(user_id)
    if not can_manage_user(user):
        flash('无权操作该用户', 'error')
    elif (user.status or STATUS_ACTIVE) == STATUS_ACTIVE:
        flash('该用户已是正常状态', 'error')
    else:
        user.status = STATUS_ACTIVE
        db.session.commit()
        flash('用户已启用', 'success')
    return redirect(url_for('users.users'))


@bp.route('/users/<int:user_id>/delete', methods=['POST'])
@login_required
@enterprise_admin_required
def user_delete(user_id):
    """软删除用户（仅已停用的用户可删除，加 DEL-{id}: 前缀释放用户名）"""
    user = User.query.get_or_404(user_id)
    if not can_manage_user(user):
        flash('无权删除该用户', 'error')
    elif (user.status or STATUS_ACTIVE) == STATUS_ACTIVE:
        flash('请先停用用户后再删除', 'error')
    elif user.role == ROLE_SUPER_ADMIN:
        flash('系统管理员帐号不允许删除', 'error')
    elif user.status == STATUS_DELETED:
        flash('该用户已删除', 'error')
    else:
        user.status = STATUS_DELETED
        user.username = f'DEL-{user.id}:{user.username}'
        user.email = f'DEL-{user.id}:{user.email}'
        db.session.commit()
        flash('用户已删除，用户名和邮箱已释放', 'success')
    return redirect(url_for('users.users'))
