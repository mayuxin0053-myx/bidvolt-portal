"""企业管理路由（仅 super_admin 可访问）"""

import re

from flask import Blueprint, flash, jsonify, redirect, render_template, request, url_for
from flask_login import login_required

from app import db
from app.models import (
    Enterprise, User,
    ROLE_SUPER_ADMIN, ROLE_ENTERPRISE_ADMIN, ROLE_MEMBER,
    STATUS_ACTIVE, STATUS_DISABLED, STATUS_DELETED,
)
from app.utils.permissions import super_admin_required

bp = Blueprint('enterprises', __name__)


# 统一社会信用代码：18位数字+大写字母
_CREDIT_CODE_PATTERN = re.compile(r'^[0-9A-Z]{18}$')


def _validate_credit_code(code):
    """统一社会信用代码格式校验（18 位数字和大写字母）。

    DEFAULT_ENTERPRISE 作为系统占位符直接通过。
    """
    code = (code or '').strip().upper()
    if not code:
        return False, '信用代码不能为空'
    if code == 'DEFAULT_ENTERPRISE':
        return True, code
    if not _CREDIT_CODE_PATTERN.match(code):
        return False, '统一社会信用代码需为 18 位数字或大写字母'
    return True, code


# ---------------------------------------------------------------------------
# 页面路由
# ---------------------------------------------------------------------------

@bp.route('/enterprises')
@login_required
@super_admin_required
def enterprises():
    """企业列表页"""
    page = request.args.get('page', 1, type=int)
    keyword = (request.args.get('keyword') or '').strip()
    enterprise_total_count = Enterprise.query.filter(Enterprise.status != STATUS_DELETED).count()
    active_enterprise_count = Enterprise.query.filter(Enterprise.status == STATUS_ACTIVE).count()
    query = Enterprise.query.filter(Enterprise.status != STATUS_DELETED)
    if keyword:
        like = f'%{keyword}%'
        query = query.filter(
            db.or_(
                Enterprise.credit_code.like(like),
                Enterprise.name.like(like),
                Enterprise.short_name.like(like),
                Enterprise.contact.like(like),
            )
        )
    pagination = query.order_by(Enterprise.created_at.desc()).paginate(
        page=page, per_page=20, error_out=False,
    )
    # 为每个企业预取用户统计和管理员
    items = []
    for ent in pagination.items:
        admins = User.query.filter_by(
            enterprise_id=ent.id, role=ROLE_ENTERPRISE_ADMIN,
        ).all()
        user_count = User.query.filter_by(enterprise_id=ent.id).count()
        items.append({
            'enterprise': ent,
            'admins': admins,
            'user_count': user_count,
        })
    return render_template(
        'enterprises.html',
        items=items,
        pagination=pagination,
        keyword=keyword,
        enterprise_total_count=enterprise_total_count,
        active_enterprise_count=active_enterprise_count,
    )


@bp.route('/enterprises/add', methods=['GET', 'POST'])
@login_required
@super_admin_required
def enterprise_add():
    """新增企业"""
    if request.method == 'POST':
        return _save_enterprise(None)
    return render_template(
        'enterprise_form.html',
        **_enterprise_form_context('新增企业', None),
    )


@bp.route('/enterprises/<int:enterprise_id>/edit', methods=['GET', 'POST'])
@login_required
@super_admin_required
def enterprise_edit(enterprise_id):
    """编辑企业"""
    ent = Enterprise.query.get_or_404(enterprise_id)
    if request.method == 'POST':
        return _save_enterprise(ent)
    return render_template(
        'enterprise_form.html',
        **_enterprise_form_context('编辑企业', ent),
    )


def _enterprise_form_context(title, enterprise):
    admin_count = 0
    user_count = 0
    active_user_count = 0
    disabled_user_count = 0
    if enterprise:
        admin_count = User.query.filter_by(
            enterprise_id=enterprise.id,
            role=ROLE_ENTERPRISE_ADMIN,
        ).count()
        user_count = User.query.filter_by(enterprise_id=enterprise.id).count()
        active_user_count = User.query.filter_by(
            enterprise_id=enterprise.id,
            status=STATUS_ACTIVE,
        ).count()
        disabled_user_count = User.query.filter_by(
            enterprise_id=enterprise.id,
            status=STATUS_DISABLED,
        ).count()
    return {
        'title': title,
        'enterprise': enterprise,
        'admin_count': admin_count,
        'user_count': user_count,
        'active_user_count': active_user_count,
        'disabled_user_count': disabled_user_count,
        'is_default_enterprise': bool(
            enterprise and enterprise.credit_code == 'DEFAULT_ENTERPRISE'
        ),
    }


def _save_enterprise(ent):
    """保存企业（新增或编辑）"""
    credit_code = request.form.get('credit_code', '').strip().upper()
    name = request.form.get('name', '').strip()
    short_name = request.form.get('short_name', '').strip()
    contact = request.form.get('contact', '').strip()
    phone = request.form.get('phone', '').strip()
    email = request.form.get('email', '').strip()
    address = request.form.get('address', '').strip()
    status = request.form.get('status', STATUS_ACTIVE).strip()
    remark = request.form.get('remark', '').strip()

    error = None
    ok, code_or_msg = _validate_credit_code(credit_code)
    if not ok:
        error = code_or_msg
    elif not name:
        error = '请输入企业名称'
    elif status not in (STATUS_ACTIVE, STATUS_DISABLED):
        error = '状态取值非法'
    else:
        credit_code = code_or_msg
        # 唯一性校验
        exists = Enterprise.query.filter(Enterprise.credit_code == credit_code)
        if ent:
            exists = exists.filter(Enterprise.id != ent.id)
        if exists.first():
            error = '该统一社会信用代码已存在'

    if error:
        flash(error, 'error')
        return render_template(
            'enterprise_form.html',
            **_enterprise_form_context('编辑企业' if ent else '新增企业', ent),
        )

    if ent is None:
        ent = Enterprise(credit_code=credit_code)
        db.session.add(ent)
    else:
        ent.credit_code = credit_code
    ent.name = name
    ent.short_name = short_name or None
    ent.contact = contact or None
    ent.phone = phone or None
    ent.email = email or None
    ent.address = address or None
    ent.status = status
    ent.remark = remark or None
    db.session.commit()
    flash('企业已保存', 'success')
    return redirect(url_for('enterprises.enterprises'))


@bp.route('/enterprises/<int:enterprise_id>/disable', methods=['POST'])
@login_required
@super_admin_required
def enterprise_disable(enterprise_id):
    """停用企业（仅最后一个正常企业不可停用）"""
    ent = Enterprise.query.get_or_404(enterprise_id)
    if Enterprise.query.filter(Enterprise.status == STATUS_ACTIVE).count() <= 1 and ent.status == STATUS_ACTIVE:
        flash('系统至少需要保留一个正常状态的企业，无法停用', 'error')
        return redirect(url_for('enterprises.enterprises'))
    if ent.status == STATUS_DISABLED:
        flash('该企业已停用，无需重复操作', 'error')
        return redirect(url_for('enterprises.enterprises'))
    ent.status = STATUS_DISABLED
    # 停用该企业下所有帐号
    affected = User.query.filter(
        User.enterprise_id == ent.id,
        User.status == STATUS_ACTIVE,
    ).update({User.status: STATUS_DISABLED}, synchronize_session='fetch')
    db.session.commit()
    msg = '企业已停用'
    if affected:
        msg += f'，其下 {affected} 个帐号已一并停用'
    flash(msg, 'success')
    return redirect(url_for('enterprises.enterprises'))


@bp.route('/enterprises/<int:enterprise_id>/enable', methods=['POST'])
@login_required
@super_admin_required
def enterprise_enable(enterprise_id):
    """启用企业"""
    ent = Enterprise.query.get_or_404(enterprise_id)
    if ent.status == STATUS_ACTIVE:
        flash('该企业已是正常状态', 'error')
        return redirect(url_for('enterprises.enterprises'))
    ent.status = STATUS_ACTIVE
    db.session.commit()
    flash('企业已启用', 'success')
    return redirect(url_for('enterprises.enterprises'))


@bp.route('/enterprises/<int:enterprise_id>/delete', methods=['POST'])
@login_required
@super_admin_required
def enterprise_delete(enterprise_id):
    """软删除企业（仅已停用且无关联用户的企业可删除，加 DEL-{id}: 前缀释放信用代码）"""
    ent = Enterprise.query.get_or_404(enterprise_id)
    if ent.status == STATUS_ACTIVE:
        flash('请先停用企业后再删除', 'error')
        return redirect(url_for('enterprises.enterprises'))
    if ent.status == STATUS_DELETED:
        flash('该企业已删除', 'error')
        return redirect(url_for('enterprises.enterprises'))
    user_count = User.query.filter_by(enterprise_id=ent.id).count()
    if user_count > 0:
        flash(f'该企业下仍有 {user_count} 个帐号，请先迁移或删除后再操作', 'error')
        return redirect(url_for('enterprises.enterprises'))
    ent.status = STATUS_DELETED
    ent.credit_code = f'DEL-{ent.id}:{ent.credit_code}'
    db.session.commit()
    flash('企业已删除，信用代码已释放', 'success')
    return redirect(url_for('enterprises.enterprises'))


# ---------------------------------------------------------------------------
# 企业管理员管理
# ---------------------------------------------------------------------------

@bp.route('/enterprises/<int:enterprise_id>/set-admin', methods=['POST'])
@login_required
@super_admin_required
def enterprise_set_admin(enterprise_id):
    """将本企业某 member 升级为 enterprise_admin"""
    ent = Enterprise.query.get_or_404(enterprise_id)
    user_id = request.form.get('user_id', type=int)
    if not user_id:
        flash('请选择用户', 'error')
        return redirect(url_for('enterprises.enterprises'))
    user = User.query.get_or_404(user_id)
    if user.enterprise_id != ent.id:
        flash('该用户不属于当前企业', 'error')
        return redirect(url_for('enterprises.enterprises'))
    if user.role == ROLE_SUPER_ADMIN:
        flash('不能修改系统管理员的角色', 'error')
        return redirect(url_for('enterprises.enterprises'))
    user.role = ROLE_ENTERPRISE_ADMIN
    db.session.commit()
    flash(f'已将 {user.username} 设为企业管理员', 'success')
    return redirect(url_for('enterprises.enterprises'))


@bp.route('/enterprises/<int:enterprise_id>/revoke-admin', methods=['POST'])
@login_required
@super_admin_required
def enterprise_revoke_admin(enterprise_id):
    """撤销本企业的 enterprise_admin，降为 member"""
    ent = Enterprise.query.get_or_404(enterprise_id)
    user_id = request.form.get('user_id', type=int)
    user = User.query.get_or_404(user_id)
    if user.enterprise_id != ent.id:
        flash('该用户不属于当前企业', 'error')
        return redirect(url_for('enterprises.enterprises'))
    if user.role != ROLE_ENTERPRISE_ADMIN:
        flash('该用户不是企业管理员', 'error')
        return redirect(url_for('enterprises.enterprises'))
    user.role = ROLE_MEMBER
    db.session.commit()
    flash(f'已撤销 {user.username} 的企业管理员身份', 'success')
    return redirect(url_for('enterprises.enterprises'))


# ---------------------------------------------------------------------------
# JSON API（供前端下拉选择使用）
# ---------------------------------------------------------------------------

@bp.route('/api/enterprises')
@login_required
@super_admin_required
def api_enterprises():
    """企业下拉列表 API（仅 super_admin）"""
    ents = Enterprise.query.order_by(Enterprise.name.asc()).all()
    return jsonify({'enterprises': [e.to_dict() for e in ents]})


@bp.route('/api/enterprises', methods=['POST'])
@login_required
@super_admin_required
def api_enterprise_create():
    """快速添加企业 API（供用户表单内联调用）"""
    data = request.get_json(silent=True) or {}
    credit_code = (data.get('credit_code') or '').strip().upper()
    name = (data.get('name') or '').strip()
    short_name = (data.get('short_name') or '').strip()

    ok, code_or_msg = _validate_credit_code(credit_code)
    if not ok:
        return jsonify({'error': code_or_msg}), 400
    if not name:
        return jsonify({'error': '请输入企业名称'}), 400
    credit_code = code_or_msg
    if Enterprise.query.filter_by(credit_code=credit_code).first():
        return jsonify({'error': '该统一社会信用代码已存在'}), 400

    ent = Enterprise(
        credit_code=credit_code,
        name=name,
        short_name=short_name or None,
        status=STATUS_ACTIVE,
    )
    db.session.add(ent)
    db.session.commit()
    return jsonify({'id': ent.id, 'name': ent.name, 'credit_code': ent.credit_code})
