"""认证路由"""

from flask import Blueprint, render_template, request, redirect, url_for, flash, jsonify
from flask_login import login_user, logout_user, login_required, current_user

from app import db
from app.models import User, STATUS_ACTIVE

bp = Blueprint('auth', __name__)


@bp.route('/login', methods=['GET', 'POST'])
def login():
    # 桌面客户端通过 form[client_type]=desktop 或 Header X-Client-Type: desktop 标识
    def _is_desktop_request() -> bool:
        return (
            request.form.get('client_type') == 'desktop'
            or request.headers.get('X-Client-Type') == 'desktop'
        )

    if current_user.is_authenticated:
        if _is_desktop_request():
            enterprise = getattr(current_user, 'enterprise', None)
            return jsonify({
                'ok': True,
                'user': {
                    'id': current_user.id,
                    'username': current_user.username,
                    'name': current_user.display_name,
                    'email': current_user.email,
                    'role': current_user.role,
                },
                'enterprise': enterprise.to_dict() if enterprise else None,
            })
        return redirect(url_for('main.index'))

    if request.method == 'POST':
        username = request.form.get('username', '').strip()
        password = request.form.get('password', '')
        user = User.query.filter_by(username=username).first()
        is_desktop = _is_desktop_request()

        if user and user.check_password(password):
            # 桌面客户端禁止系统管理员登录
            if is_desktop and user.is_super_admin:
                return jsonify({'error': '系统管理员帐号不允许从桌面客户端登录'}), 403
            if user.is_super_admin and not is_desktop:
                # 浏览器场景下允许超管登录
                pass

            login_user(user, remember=request.form.get('remember'))

            if is_desktop:
                # 桌面客户端：直接返回 JSON（含企业信息），不走 302 跳转
                enterprise = getattr(user, 'enterprise', None)
                return jsonify({
                    'ok': True,
                    'user': {
                        'id': user.id,
                        'username': user.username,
                        'name': user.display_name,
                        'email': user.email,
                        'role': user.role,
                    },
                    'enterprise': enterprise.to_dict() if enterprise else None,
                })

            next_page = request.args.get('next')
            return redirect(next_page or url_for('main.index'))

        # 登录失败
        if is_desktop:
            return jsonify({'error': '用户名或密码错误'}), 401
        flash('用户名或密码错误', 'error')

    return render_template('login.html')


@bp.route('/logout')
@login_required
def logout():
    logout_user()
    flash('已退出登录', 'success')
    return redirect(url_for('main.index'))


@bp.route('/profile', methods=['GET', 'POST'])
@login_required
def profile():
    """用户修改自己的基本信息与密码"""
    user = current_user
    if request.method == 'POST':
        name = request.form.get('name', '').strip()
        email = request.form.get('email', '').strip()
        password = request.form.get('password', '')

        error = None
        if not email:
            error = '邮箱不能为空'
        elif email != user.email:
            existing = User.query.filter(User.email == email, User.id != user.id).first()
            if existing:
                error = '该邮箱已被其他帐号使用'

        if not error:
            user.name = name or None
            user.email = email
            if password:
                user.set_password(password)
            db.session.commit()
            flash('个人信息已保存', 'success')
            return redirect(url_for('auth.profile'))
        flash(error, 'error')

    return render_template('profile.html', user=user)
