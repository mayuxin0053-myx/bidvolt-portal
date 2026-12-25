"""注册所有蓝图"""


def register_blueprints(app):
    from app.routes.main import bp as main_bp
    from app.routes.auth import bp as auth_bp
    from app.routes.users import bp as users_bp
    from app.routes.enterprises import bp as enterprises_bp
    from app.routes.notices import bp as notices_bp
    from app.routes.files import bp as files_bp
    from app.routes.unzip import bp as unzip_bp
    from app.routes.bid_downloads import bp as bid_downloads_bp
    from app.routes.analysis import bp as analysis_bp
    from app.routes.client_versions import bp as client_versions_bp
    from app.routes.parse_tasks import bp as parse_tasks_bp
    from app.routes.portal_api import bp as portal_api_bp
    from app.routes.workbench_resolve import bp as workbench_resolve_bp
    from app.routes.portal_leads import bp as portal_leads_bp

    app.register_blueprint(main_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(users_bp)
    app.register_blueprint(enterprises_bp)
    app.register_blueprint(notices_bp)
    app.register_blueprint(files_bp)
    app.register_blueprint(unzip_bp)
    app.register_blueprint(bid_downloads_bp)
    app.register_blueprint(analysis_bp)
    app.register_blueprint(client_versions_bp)
    app.register_blueprint(parse_tasks_bp)
    app.register_blueprint(portal_api_bp)
    app.register_blueprint(workbench_resolve_bp)
    app.register_blueprint(portal_leads_bp)
