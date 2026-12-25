"""后端既有接口契约保护测试 + bidbot UKey 协议闭环 + 门户适配层测试。

核心验证目标：
1. 既有数据库模型字段名零改动；
2. 既有 API 路径、参数、响应 JSON 结构、状态枚举零破坏；
3. 国网 UKey 客户端 (bidbot) 完整协议闭环（单次回调 + 分片续传回调 + 自动递归解压 + 企业租户隔离）；
4. 标讯官网门户适配接口与一键投标工作台交接闭环。
"""

import hashlib
import io
import os
import sys
import time
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _make_nested_tender_zip() -> bytes:
    """构造含一层嵌套子压缩包和中文文件名的模拟国网招标文件 ZIP。"""
    inner_buf = io.BytesIO()
    with zipfile.ZipFile(inner_buf, 'w', zipfile.ZIP_DEFLATED) as inner_zf:
        inner_zf.writestr('第三卷_专用技术规范书.txt', '★1 国密算法合规\n★2 检出率>=99.2%')
        inner_zf.writestr('第四卷_分项报价清单.csv', '序号,名称,数量\n1,保密审查引擎,14\n')
    inner_bytes = inner_buf.getvalue()

    outer_buf = io.BytesIO()
    with zipfile.ZipFile(outer_buf, 'w', zipfile.ZIP_DEFLATED) as outer_zf:
        outer_zf.writestr('00_招标公告及须知.txt', '项目编号 482613 招标主文')
        outer_zf.writestr('专用技术文件包.zip', inner_bytes)
    return outer_buf.getvalue()


@pytest.fixture()
def app_ctx(tmp_path, monkeypatch):
    """为每个测试创建完全隔离的临时 config.toml 与 SQLite 数据库。"""
    db_file = tmp_path / 'test_portal.db'
    cfg_file = tmp_path / 'config.toml'
    cfg_file.write_text(
        f"""
[flask]
secret_key = "test-secret-only"
debug = false

[default_admin]
username = "admin"
name = "测试管理员"
email = "admin@test.local"
password = "TestAdminPassword123"

[database]
uri = "sqlite:///{db_file.as_posix()}"

[scraper]
download_dir = "{(tmp_path / 'downloads').as_posix()}"
base_url = "https://ecp.sgcc.com.cn/ecp2.0/ecpwcmcore/"
page_size = 20
initial_start_date = "2026-01-01"
request_interval = 0.5
allowed_doc_types = ["doci-bid"]
allowed_purchase_types = ["物资"]

[preview]
onlyoffice_url = ""
internal_url = ""
jwt_secret = ""
jwt_header = "Authorization"

[unzip]
upload_dir = "{(tmp_path / 'unzip_uploads').as_posix()}"
extract_dir = "{(tmp_path / 'unzip_extracted').as_posix()}"
max_size_mb = 500
allowed_extensions = ["zip", "rar", "7z", "tar", "gz"]

[parser]
engine = "pymupdf"
upload_dir = "{(tmp_path / 'parse_uploads').as_posix()}"
extract_dir = "{(tmp_path / 'parse_extracted').as_posix()}"
max_size_mb = 500

[bid_download]
upload_dir = "{(tmp_path / 'downloads' / 'bid_books').as_posix()}"
allowed_extensions = ["zip"]

[chunked_upload]
chunks_dir = "{(tmp_path / 'chunked_uploads').as_posix()}"
ttl_hours = 24
cleanup_interval_minutes = 60

[wecom]
enabled = false
webhook_url = ""

[logging]
dir = "{(tmp_path / 'logs').as_posix()}"
level = "WARNING"

[llm]
default = "mock"

[llm.mock]
api_key = ""
base_url = "https://api.openai.com/v1"
model = "gpt-4o-mini"

[[scraper.menu_pages]]
menu_id = "2018032700291334"
name = "招标公告"
""".strip(),
        encoding='utf-8',
    )

    monkeypatch.setenv('BIDVOLT_CONFIG_PATH', str(cfg_file))
    monkeypatch.setenv('BIDVOLT_WORKBENCH_URL', 'http://192.168.10.20:8000')

    # 重新加载 app.config 确保使用隔离路径
    import importlib
    import app.config as app_config_mod
    importlib.reload(app_config_mod)

    from app import create_app, db
    from app.models import Enterprise, ROLE_MEMBER, STATUS_ACTIVE, User
    from scripts.seed_demo_data import seed_demo_data

    # 同步刷新路由模块引用的配置字典
    import app.routes.bid_downloads as bd_mod
    import app.routes.unzip as uz_mod
    import app.routes.portal_api as pa_mod
    bd_mod.BID_DOWNLOAD_CONFIG = app_config_mod.BID_DOWNLOAD_CONFIG
    bd_mod.UNZIP_CONFIG = app_config_mod.UNZIP_CONFIG
    uz_mod.UNZIP_CONFIG = app_config_mod.UNZIP_CONFIG
    pa_mod.PORTAL_CONFIG = app_config_mod.PORTAL_CONFIG

    flask_app = create_app(
        test_config={
            'TESTING': True,
            'PORTAL_PUBLIC_MODE': False,
            'SQLALCHEMY_DATABASE_URI': f'sqlite:///{db_file.as_posix()}',
        }
    )
    seed_demo_data(flask_app)

    # 新增第二家测试企业与成员，用于验证多租户隔离
    with flask_app.app_context():
        ent_b = Enterprise(
            credit_code='91330100MA2ENTB002',
            name='对比测试企业B',
            short_name='企业B',
            status=STATUS_ACTIVE,
        )
        db.session.add(ent_b)
        db.session.flush()
        user_b = User(
            username='user_b',
            name='乙企业员工',
            email='user_b@test.local',
            role=ROLE_MEMBER,
            status=STATUS_ACTIVE,
            enterprise_id=ent_b.id,
        )
        user_b.set_password('Demo@2026')
        db.session.add(user_b)
        db.session.commit()

    yield flask_app


def _wait_unzip_complete(client, unzip_task_id, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f'/api/portal/unzip-tasks/{unzip_task_id}')
        assert r.status_code == 200
        task = r.get_json()['task']
        if task['status'] in ('completed', 'failed'):
            return task
        time.sleep(0.1)
    raise AssertionError(f'UnzipTask #{unzip_task_id} did not finish within {timeout}s')


def test_original_model_columns_preserved(app_ctx):
    """校验核心模型既有字段名 100% 原样保留。"""
    from app.models import (
        BidDownloadTask,
        BidRequirement,
        ClientVersion,
        Enterprise,
        Notice,
        NoticeLot,
        NoticeLotPackage,
        NoticeScanCache,
        UnzipTask,
        User,
    )

    assert {
        'id', 'notice_id', 'project_code', 'project_name', 'notice_type',
        'notice_type_name', 'doc_type', 'purchase_type', 'project_intro',
        'bid_org', 'bid_agent', 'publish_org_name', 'publish_time',
        'bid_doc_sell_start', 'bid_doc_sell_end', 'open_bid_time',
        'open_bid_addr', 'contact', 'tel', 'email', 'file_path', 'pay_mode_name',
    }.issubset(Notice.__table__.columns.keys())

    assert {
        'id', 'notice_id', 'lot_id', 'project_code', 'project_name',
        'lot_code', 'lot_name', 'package_name', 'notice_type_name',
        'status', 'request_time', 'callback_time', 'complete_time',
        'zip_filename', 'zip_path', 'zip_size', 'error_msg',
        'user_id', 'enterprise_id', 'unzip_task_id',
    }.issubset(BidDownloadTask.__table__.columns.keys())

    assert {
        'id', 'original_filename', 'archive_name', 'archive_size',
        'file_count', 'status', 'extract_folder', 'upload_time',
        'complete_time', 'error_msg', 'user_id', 'enterprise_id',
    }.issubset(UnzipTask.__table__.columns.keys())

    assert {'id', 'credit_code', 'name', 'short_name', 'status'}.issubset(
        Enterprise.__table__.columns.keys()
    )
    assert {'id', 'username', 'email', 'enterprise_id', 'role', 'status'}.issubset(
        User.__table__.columns.keys()
    )
    assert {'id', 'notice_id', 'lot_code', 'lot_name', 'package_count', 'bidder_type'}.issubset(
        NoticeLot.__table__.columns.keys()
    )
    assert {'id', 'lot_id', 'package_name', 'sub_package_code', 'delivery_start', 'delivery_end'}.issubset(
        NoticeLotPackage.__table__.columns.keys()
    )
    assert {'id', 'notice_id', 'scan_status', 'agent_policy', 'general_qual_type'}.issubset(
        NoticeScanCache.__table__.columns.keys()
    )
    assert {'id', 'notice_id', 'lot_code', 'contract_package', 'bidder_type', 'qualification_requirement'}.issubset(
        BidRequirement.__table__.columns.keys()
    )
    assert {'id', 'version', 'file_path', 'file_size', 'file_hash', 'is_mandatory', 'is_published'}.issubset(
        ClientVersion.__table__.columns.keys()
    )


def test_legacy_notices_and_public_files_contract(app_ctx):
    """验证既有 /api/notices 及公开附件/分标接口契约零破坏。"""
    client = app_ctx.test_client()

    # 未登录访问既有 /api/notices 返回 401 JSON
    r_unauth = client.get('/api/notices')
    assert r_unauth.status_code == 401
    assert 'error' in r_unauth.get_json()

    # 访客可公开查看官网公告列表、详情、附件、分标、资质要求
    r_portal = client.get('/api/portal/notices?keyword=482613')
    assert r_portal.status_code == 200
    pdata = r_portal.get_json()
    assert pdata['total'] == 1
    assert pdata['items'][0]['notice_id'] == 2026482613
    assert pdata['items'][0]['project_code'] == '482613'

    r_files = client.get('/api/notices/2026482613/files')
    assert r_files.status_code == 200
    files = r_files.get_json()['files']
    assert len(files) >= 1
    assert {'name', 'path', 'size'}.issubset(files[0].keys())

    # 公开单文件预览与打包下载
    f0 = files[0]
    r_raw = client.get(f"/notices/file/raw?notice_id=2026482613&path={f0['path']}&name={f0['name']}")
    assert r_raw.status_code == 200
    r_all = client.get('/api/notices/2026482613/files/download_all')
    assert r_all.status_code == 200
    assert r_all.mimetype == 'application/zip'

    r_lots = client.get('/api/notices/2026482613/lots')
    assert r_lots.status_code == 200
    assert r_lots.get_json()['count'] == 1

    # 登录后验证原 /api/notices 字段原封不动（精准 8 个字段）
    r_login = client.post('/api/portal/login', json={'username': 'zhanggong', 'password': 'Demo@2026'})
    assert r_login.status_code == 200
    assert r_login.get_json()['ok'] is True

    r_legacy = client.get('/api/notices')
    assert r_legacy.status_code == 200
    legacy_data = r_legacy.get_json()
    assert {'items', 'has_next', 'page', 'total'} == set(legacy_data.keys())
    assert len(legacy_data['items']) >= 1
    assert set(legacy_data['items'][0].keys()) == {
        'notice_id',
        'notice_type_name',
        'project_name',
        'publish_org_name',
        'purchase_type',
        'ended',
        'publish_time',
        'bid_doc_sell_end',
    }


@pytest.fixture()
def notice_client(app_ctx, monkeypatch):
    """北京 18:00，UTC 10:00，刚过 17:00 获取截止时间一小时。"""
    from app import db
    from app.models import Notice
    from app.utils import time_helpers

    now = datetime(2026, 12, 25, 18)
    cn = timezone(timedelta(hours=8))
    monkeypatch.setattr(time_helpers, 'cn_now', lambda: now.replace(tzinfo=cn))
    assert time_helpers.cn_now_naive() == now
    assert time_helpers.fmt_cn_local(now.replace(tzinfo=timezone.utc)) == '2026-12-26 02:00'
    assert time_helpers.fmt_cn_local(None, default='待定') == '待定'

    with app_ctx.app_context():
        # 让临时库中原有的演示数据不依赖测试当天的日期。
        Notice.query.update({'bid_doc_sell_end': None, 'open_bid_time': None})
        for nid, day, hour, kind, purchase in [
            (872702, 16, 17, '招标公告', '物资'),
            (872703, 17, 16, '采购公告', '服务'),
            (872704, 11, 18, '招标公告', '物资'),
            (872705, 13, 19, '招标公告', '服务'),
            (872706, 13, 20, '采购公告', '物资'),
            (872707, 10, None, '招标公告', '物资'),
        ]:
            db.session.add(Notice(
                notice_id=nid, project_name=f'时区测试工程 {day}', doc_type='doci-bid',
                notice_type_name=kind, purchase_type=purchase,
                publish_time=datetime(2026, 12, day),
                bid_doc_sell_start=datetime(2026, 12, day, 16, 35),
                bid_doc_sell_end=now.replace(hour=hour) if hour else None,
                open_bid_time=datetime(2027, 1, 6, 9),
                created_at=datetime(2026, 12, 16, 15, 15),
                updated_at=datetime(2026, 12, 25, 20, 30),
            ))
        db.session.commit()
    return app_ctx.test_client()


def test_beijing_notice_times_and_utc_audit_times(notice_client):
    summary = notice_client.get('/api/portal/notices?keyword=872702').get_json()['items'][0]
    detail = notice_client.get('/api/portal/notices/872702').get_json()['notice']
    for notice in (summary, detail):
        assert notice['ended'] is True
        assert notice['publish_time'] == '2026-12-16 00:00'
        assert notice['bid_doc_sell_start'] == '2026-12-16 16:35'
        assert notice['bid_doc_sell_end'] == '2026-12-25 17:00'
        assert notice['open_bid_time'] == '2027-01-06 09:00'
    assert detail['created_at'] == '2026-12-16 23:15'
    assert detail['updated_at'] == '2026-12-26 04:30'
    assert notice_client.get('/api/portal/stats').get_json()['active_notice_count'] == 3


def test_ongoing_first_pagination_and_filters(notice_client):
    def listing(**params):
        return notice_client.get('/api/portal/notices', query_string={
            'keyword': '时区测试工程', **params,
        }).get_json()

    def ids(result):
        return [n['notice_id'] for n in result['items']]

    first = listing(per_page=2)
    assert (first['total'], first['total_pages'], first['has_next']) == (6, 3, True)
    assert ids(first) == [872706, 872705]
    assert ids(listing(page=2, per_page=2)) == [872704, 872703]
    last = listing(page=3, per_page=2)
    assert ids(last) == [872702, 872707]
    assert not last['has_next']
    # 截止时刻相等仍在进行中；缺失截止时间不进入任一状态筛选。
    ongoing = listing(status='ongoing')
    assert ids(ongoing) == [872706, 872705, 872704]
    assert all(not n['ended'] for n in ongoing['items'])
    assert ids(listing(status='ended')) == [872703, 872702]
    assert ids(listing(notice_type='招标公告', purchase_type='物资', status='ongoing')) == [872704]
    assert ids(listing(keyword='87270', purchase_type='服务')) == [872705, 872703]


def test_legacy_notice_and_download_deadlines(notice_client):
    login = notice_client.post('/api/portal/login', json={'username': 'zhanggong', 'password': 'Demo@2026'})
    assert login.status_code == 200
    ended = notice_client.get('/api/notices?keyword=872702&status=ended').get_json()['items']
    assert len(ended) == 1 and ended[0]['ended'] is True
    assert ended[0]['bid_doc_sell_end'] == '2026-12-25'
    assert not notice_client.get('/api/notices?keyword=872702&status=ongoing').get_json()['items']
    info = notice_client.get('/api/notices/872702/lot-info').get_json()
    assert not info['can_bid_dl'] and '已截止' in info['bid_dl_reason']
    for suffix in ('', '/batch'):
        result = notice_client.post('/api/notices/872702/bid-download-tasks' + suffix, json={})
        assert result.status_code == 400 and '已截止' in result.get_json()['error']
    assert '采购 1 · 招标 2' in notice_client.get('/').get_data(as_text=True)


def test_ukey_bidbot_download_unzip_and_handoff_full_loop(app_ctx):
    """验证完整业务闭环：创建下载任务 -> bidbot 领单 -> 单次/分片回传 -> 自动递归解压 -> 一键投标交接 + 多租户隔离。"""
    web_client = app_ctx.test_client()
    bot_client = app_ctx.test_client()
    other_ent_client = app_ctx.test_client()

    # 1. 网页端登录企业账号
    assert web_client.post(
        '/api/portal/login',
        json={'username': 'zhanggong', 'password': 'Demo@2026'},
    ).status_code == 200

    # 2. 桌面客户端禁止 super_admin 登录（既有安全契约）
    r_admin_bot = bot_client.post(
        '/login',
        data={'username': 'admin', 'password': 'TestAdminPassword123', 'client_type': 'desktop'},
        headers={'X-Client-Type': 'desktop'},
    )
    assert r_admin_bot.status_code == 403

    # 3. 桌面客户端 (bidbot) 使用企业账号通过原 POST /login 获取 Session JSON
    r_bot_login = bot_client.post(
        '/login',
        data={'username': 'zhanggong', 'password': 'Demo@2026'},
        headers={'X-Client-Type': 'desktop'},
    )
    assert r_bot_login.status_code == 200
    bot_payload = r_bot_login.get_json()
    assert bot_payload['ok'] is True
    assert bot_payload['enterprise']['credit_code'] == '91320100MA1YUNPING'

    # 4. 获取分标信息（原 /lot-info）并校验已截止公告不可下单
    r_lot_info = web_client.get('/api/notices/2026482613/lot-info')
    assert r_lot_info.status_code == 200
    lot_info = r_lot_info.get_json()
    assert lot_info['can_bid_dl'] is True
    lot0 = lot_info['lots'][0]

    r_expired = web_client.post(
        '/api/notices/2026101004/bid-download-tasks',
        json={'lot_code': 'SGCC-AH-2025-88-01', 'lot_name': '10kV柱上变压器', 'package_name': '包1'},
    )
    assert r_expired.status_code == 400

    # 5. 创建下载任务（原 POST /api/notices/<notice_id>/bid-download-tasks）
    r_create = web_client.post(
        '/api/notices/2026482613/bid-download-tasks',
        json={
            'lot_id': lot0['id'],
            'lot_code': lot0['lot_code'],
            'lot_name': lot0['lot_name'],
            'package_name': '包16',
        },
    )
    assert r_create.status_code == 200
    created = r_create.get_json()
    assert created['success'] is True
    task_id = created['task_id']
    assert created['task']['status'] == 'pending'
    assert created['task']['project_code'] == '482613'

    # 5.1 网页端查询列表只读，不改变 pending 状态
    r_web_list = web_client.get('/api/bid-download/tasks?status=pending')
    assert r_web_list.status_code == 200
    assert r_web_list.get_json()['tasks'][0]['status'] == 'pending'

    # 6. bidbot 轮询 pending 任务，后端自动置为 processing
    r_bot_poll = bot_client.get(
        '/api/bid-download/tasks?status=pending&limit=20',
        headers={'X-Client-Type': 'desktop'},
    )
    assert r_bot_poll.status_code == 200
    polled = r_bot_poll.get_json()['tasks']
    assert len(polled) == 1
    assert polled[0]['id'] == task_id
    assert polled[0]['status'] == 'processing'

    # 7. bidbot 单次回调上传嵌套招标 ZIP（触发自动解压 UnzipTask）
    zip_bytes = _make_nested_tender_zip()
    r_cb = bot_client.post(
        '/api/bid-download/tasks/callback',
        data={
            'task_id': str(task_id),
            'status': 'completed',
            'package_count': '1',
            'message': '已下载 1/1 个分包',
            'file': (io.BytesIO(zip_bytes), '482613_安全软件_包16.zip'),
        },
        content_type='multipart/form-data',
        headers={'X-Client-Type': 'desktop'},
    )
    assert r_cb.status_code == 200
    cb_data = r_cb.get_json()
    assert cb_data['success'] is True
    unzip_task_id = cb_data['unzip_task_id']
    assert unzip_task_id is not None

    # 8. 等待后台线程递归解压完成，校验解压文件清单包含嵌套子包内文件
    unzip_done = _wait_unzip_complete(web_client, unzip_task_id)
    assert unzip_done['status'] == 'completed'
    assert unzip_done['file_count'] >= 4  # 3 个业务文件 + 文件清单.txt

    r_uz_files = web_client.get(f'/api/unzip/tasks/{unzip_task_id}/files')
    assert r_uz_files.status_code == 200
    names = {f['name'] for f in r_uz_files.get_json()['files']}
    assert '文件清单.txt' in names
    assert '00_招标公告及须知.txt' in names
    assert '第三卷_专用技术规范书.txt' in names

    # 9. 下载原 ZIP 与解压后 ZIP
    assert web_client.get(f'/api/bid-download/tasks/{task_id}/file').status_code == 200
    assert web_client.get(f'/api/bid-download/tasks/{task_id}/extracted').status_code == 200

    # 10. 验证一键投标工作台交接契约（download_ready=True，带真实 task_id / unzip_task_id）
    r_handoff = web_client.post(
        '/api/portal/workbench/handoff',
        json={
            'notice_id': 2026482613,
            'lot_id': lot0['id'],
            'package_name': '包16',
            'bid_download_task_id': task_id,
            'unzip_task_id': unzip_task_id,
            'workbench_url': 'http://192.168.10.20:8000',
        },
    )
    assert r_handoff.status_code == 200
    hdata = r_handoff.get_json()
    assert hdata['ok'] is True
    assert hdata['handoff']['download_ready'] is True
    assert hdata['handoff']['bid_download_task_id'] == task_id
    assert hdata['handoff']['unzip_task_id'] == unzip_task_id
    assert hdata['handoff']['extracted_file_count'] >= 4
    assert 'project_code=482613' in hdata['handoff']['handoff_url']
    assert hdata['handoff']['target_workbench_url'] == 'http://192.168.10.20:8000'

    # 11. 验证多租户企业隔离（企业 B 不可见、不可下载企业 A 的任务）
    assert other_ent_client.post(
        '/api/portal/login',
        json={'username': 'user_b', 'password': 'Demo@2026'},
    ).status_code == 200
    assert other_ent_client.get('/api/bid-download/tasks').get_json()['total'] == 0
    assert other_ent_client.get(f'/api/bid-download/tasks/{task_id}/file').status_code == 403
    assert other_ent_client.get(f'/api/unzip/tasks/{unzip_task_id}/files').status_code == 403


def test_chunked_callback_and_local_unzip_upload(app_ctx):
    """验证大文件分片回调上传（init -> chunk -> status -> complete）与本地压缩包上传解压。"""
    client = app_ctx.test_client()
    assert client.post(
        '/api/portal/login',
        json={'username': 'zhanggong', 'password': 'Demo@2026'},
    ).status_code == 200

    # 1. 创建任务并走分片回调协议
    r_create = client.post(
        '/api/notices/2026101001/bid-download-tasks',
        json={'lot_code': 'SGCC-JS-2026-18-01', 'lot_name': '配电自动化终端', 'package_name': '包01'},
    )
    assert r_create.status_code == 200
    task_id = r_create.get_json()['task_id']

    zip_bytes = _make_nested_tender_zip()
    mid = len(zip_bytes) // 2
    chunks = [zip_bytes[:mid], zip_bytes[mid:]]
    file_md5 = hashlib.md5(zip_bytes).hexdigest()

    r_init = client.post(
        '/api/bid-download/tasks/callback/init',
        json={
            'task_id': task_id,
            'filename': 'SGCC-JS-2026-18_包01.zip',
            'file_size': len(zip_bytes),
            'total_chunks': len(chunks),
            'file_md5': file_md5,
        },
    )
    assert r_init.status_code == 200
    upload_id = r_init.get_json()['upload_id']

    for idx, ch in enumerate(chunks):
        r_ch = client.post(
            '/api/bid-download/tasks/callback/chunk',
            data={
                'upload_id': upload_id,
                'chunk_index': str(idx),
                'chunk': (io.BytesIO(ch), f'chunk_{idx}'),
            },
            content_type='multipart/form-data',
        )
        assert r_ch.status_code == 200

    r_st = client.get(f'/api/bid-download/tasks/callback/status/{upload_id}')
    assert r_st.status_code == 200
    assert sorted(r_st.get_json()['received']) == [0, 1]

    r_done = client.post(
        '/api/bid-download/tasks/callback/complete',
        json={'upload_id': upload_id, 'status': 'completed', 'package_count': 1},
    )
    assert r_done.status_code == 200
    uz_id = r_done.get_json()['unzip_task_id']
    done_info = _wait_unzip_complete(client, uz_id)
    assert done_info['status'] == 'completed'

    # 2. 本地直接上传压缩包到解压助手
    r_up = client.post(
        '/api/unzip/upload',
        data={'file': (io.BytesIO(zip_bytes), '本地测试标书包.zip')},
        content_type='multipart/form-data',
    )
    assert r_up.status_code == 200
    local_uz_id = r_up.get_json()['task_id']
    local_done = _wait_unzip_complete(client, local_uz_id)
    assert local_done['status'] == 'completed'
    assert client.get(f'/api/unzip/tasks/{local_uz_id}/download_all').status_code == 200
    assert client.delete(f'/api/unzip/tasks/{local_uz_id}').status_code == 200
