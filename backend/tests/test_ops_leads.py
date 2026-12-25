"""在回环 HTTPS 服务上验证内部契约。所有证书、凭据和回执均为测试数据。"""

import io
import ipaddress
import json
import ssl
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

RESOLVE = '/api/workbench/resolve-by-account'
PURCHASE = '/api/portal/purchase-inquiries'
DOWNLOAD = '/api/portal/download-records'
INQUIRY = {
    'request_id': 'inq-1000',
    'intended_model': 'pro',
    'flagship_deploy_plan': 'local_model',
    'enterprise_name': '示例企业',
    'contact_name': '测试联系人',
    'contact_phone': '13800000000',
    'scene_note': '10 人',
}
EVENT = {
    'event_id': 'dl-1000',
    'enterprise_name': '示例企业',
    'credit_code': '91320100MA1TECT01B',
    'operator_name': '测试操作员',
    'project_name': '采购测试',
    'project_code': 'T-10',
    'section_name': '示例分标',
    'downloaded_packages': ['第一包', '第二包'],
    'download_result': 'all_success',
    'failure_reason': None,
    'valid_file_count': 3,
    'total_size_bytes': 128,
}
RECEIPT = 'ZX-20261225-0001'
PRIVATE = 'mock-internal-only'
BROWSER = {'Origin': 'https://portal.example', 'Sec-Fetch-Mode': 'cors',
           'Authorization': 'Bearer browser-credential'}


@pytest.fixture(scope='module')
def tls_files(tmp_path_factory):
    folder = tmp_path_factory.mktemp('test-ops')
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'localhost')])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), False)
        .sign(key, hashes.SHA256())
    )
    pem = folder / 'mock-ca.pem'
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    private = folder / 'mock-key.pem'
    private.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                          serialization.NoEncryption()))
    return str(pem), str(private)


@pytest.fixture()
def ops(public_client, tls_files):
    app, client, _ = public_client
    received, responses = [], []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            raw = self.rfile.read(int(self.headers['Content-Length']))
            received.append((self.path, self.headers, json.loads(raw)))
            status, body = responses.pop(0)
            self.send_response(status)
            if status == 302:
                self.send_header('Location', '/wrong-target')
            self.end_headers()
            self.wfile.write(json.dumps(body).encode('utf-8'))

        def do_GET(self):
            received.append((self.path, self.headers, None))
            self.send_error(405)

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(*tls_files)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True)
    thread.start()
    app.config.update(OPS_RESOLVE_BASE_URL=f'https://127.0.0.1:{server.server_port}',
                      OPS_RESOLVE_CA_BUNDLE=tls_files[0], OPS_RESOLVE_TOKEN=PRIVATE,
                      OPS_RESOLVE_TIMEOUT=2.0)
    try:
        yield app, client, received, responses
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def assert_private(response, caplog):
    assert response.headers['Cache-Control'] == 'no-store'
    for value in (PRIVATE, EVENT['credit_code'], INQUIRY['contact_phone'], 'private-error', 'secret-path'):
        assert value not in response.get_data(as_text=True)
        assert value not in caplog.text


def assert_call(call, path, key=None):
    url, headers, body = call
    assert url == '/internal/v1/' + path
    assert headers['Authorization'] == 'Bearer ' + PRIVATE
    assert all(h not in headers for h in ('Origin', 'Sec-Fetch-Mode', 'Cookie', 'Referer'))
    if key:
        assert headers['Idempotency-Key'] == body[key]
    else:
        assert 'Idempotency-Key' not in headers
    return body


def assert_beijing(value):
    stamp = datetime.fromisoformat(value)
    assert value.endswith('+08:00')
    assert abs((stamp - datetime.now(timezone.utc)).total_seconds()) < 60


def test_tls_aliases_and_resolve(ops, tls_files, caplog):
    app, client, calls, answers = ops
    base = app.config.pop('OPS_RESOLVE_BASE_URL')
    app.config.update(OPS_RESOLVE_URL=base + '/internal/v1/workstations/resolve-by-account/',
                      OPS_INTERNAL_TOKEN=app.config.pop('OPS_RESOLVE_TOKEN'))
    app.config.pop('OPS_RESOLVE_CA_BUNDLE')
    body = {'username': 'alice'}
    # 未注入 CA 时必须在 TLS 握手阶段失败，绝不下发 HTTP。
    assert client.post(RESOLVE, json=body).status_code == 503
    assert client.post(PURCHASE, json=INQUIRY).status_code == 503
    assert not calls
    app.config['OPS_RESOLVE_CA_BUNDLE'] = tls_files[0]
    stations = [{'name': '测试工作站', 'workbench_url': 'http://box.test'}]
    answers.extend([(409, {'code': 'ACCOUNT_AMBIGUOUS', 'companies': ['private-error']}),
                    (200, {'workstations': stations}),
                    (404, {'code': 'WORKSTATION_UNAVAILABLE', 'message': 'private-error'}),
                    (302, {})])
    for status, payload in [(409, body), (200, dict(body, company_name='企业全称')), (404, body), (503, body)]:
        resp = client.post(RESOLVE, json=payload, headers=BROWSER)
        assert resp.status_code == status
        assert_private(resp, caplog)
        if status == 200:
            assert resp.json == {'workstations': stations}
        if status == 404:
            assert resp.json['code'] == 'WORKSTATION_UNAVAILABLE'
        if status == 409:
            assert resp.json['code'] == 'ACCOUNT_AMBIGUOUS'
            assert 'companies' not in resp.json
        assert assert_call(calls[-1], 'workstations/resolve-by-account') == payload
    assert len(calls) == 4


def test_purchase_first_replay_and_models(ops, caplog):
    app, client, calls, answers = ops
    app.config['OPS_RECORDS_API_BASE'] = app.config.pop('OPS_RESOLVE_BASE_URL') + '/internal/v1/'
    models = [('pro', 'local_model', '旗舰版', '本地模型版'), ('旗舰版', 'api', '旗舰版', '官方接口版'),
              ('mini', None, '标准版', None), ('标准版', None, '标准版', None),
              ('both', None, '暂不确定（请顾问推荐）', None), ('暂不确定', None, '暂不确定（请顾问推荐）', None),
              ('暂不确定（请顾问推荐）', None, '暂不确定（请顾问推荐）', None)]
    for index, (model, plan, expected_model, expected_plan) in enumerate(models):
        body = dict(INQUIRY, request_id=f'inq-100{index}', intended_model=model, flagship_deploy_plan=plan)
        for status in (201, 200):
            answers.append((status, {'receipt_no': RECEIPT, 'message': INQUIRY['contact_phone'], 'rows': [EVENT]}))
            headers = {**BROWSER, 'Idempotency-Key': body['request_id']}
            resp = client.post(PURCHASE, json=body, headers=headers)
            assert resp.status_code == status
            assert resp.json['receipt_no'] == RECEIPT and resp.json['ok']
            assert set(resp.json) == {'receipt_no', 'ok', 'message'}
            assert_private(resp, caplog)
            forwarded = assert_call(calls[-1], 'leads/purchase-inquiries', 'request_id')
            assert_beijing(forwarded.pop('submitted_at'))
            assert forwarded == dict(body, intended_model=expected_model, flagship_deploy_plan=expected_plan)


def test_download_first_replay_and_results(ops, caplog):
    _, client, calls, answers = ops
    for result in ('all_success', 'partial_success', 'failed'):
        body = dict(EVENT, event_id='dl-' + result, download_result=result,
                    failure_reason='测试失败', downloaded_packages=[] if result == 'failed' else ['包一'],
                    valid_file_count=0 if result == 'failed' else 2, total_size_bytes=0 if result == 'failed' else 20)
        for status in (201, 200):
            answers.append((status, {'rows': [INQUIRY], 'credit_code': body['credit_code']}))
            resp = client.post(DOWNLOAD, json=body, headers=BROWSER)
            assert resp.status_code == status
            assert resp.json == {'ok': True}
            assert_private(resp, caplog)
            forwarded = assert_call(calls[-1], 'leads/ukey-downloads', 'event_id')
            assert_beijing(forwarded.pop('downloaded_at'))
            assert forwarded == dict(body, failure_reason=None if result == 'all_success' else '测试失败')


def test_business_slashes_and_pasted_notes(ops):
    _, client, calls, answers = ops
    texts = ('220kV/110kV/35kV变压器采购', '10kV/0.4kV/配电箱', '第1包 /第2包',
             '国网2026/12/25采购', '含商务/技术/报价三部分')
    for index, text in enumerate(texts):
        answers.extend([(201, {}), (201, {'receipt_no': RECEIPT})])
        event = dict(EVENT, event_id=f'dl-slash-{index}', project_name=text, section_name=text,
                     downloaded_packages=[text], download_result='partial_success', failure_reason=text)
        assert client.post(DOWNLOAD, json=event).status_code == 201
        forwarded = assert_call(calls[-1], 'leads/ukey-downloads', 'event_id')
        assert {key: forwarded[key] for key in event} == event
        inquiry = dict(INQUIRY, request_id=f'inq-slash-{index}', scene_note=f'  10\t人 \r\n\t{text}  ')
        assert client.post(PURCHASE, json=inquiry).status_code == 201
        assert calls[-1][2]['scene_note'] == f'10 人 {text}'


def test_reject_local_paths_before_forwarding(ops):
    _, client, calls, _ = ops
    paths = (r'C:\Users\alice\a.zip', 'D:/downloads/bid', '/Users/alice/Downloads/a.zip',
             '/home/pc001/data', 'file:///C:/a', r'\\server\share', '保存至/tmp/file',
             '路径：/Program Files/app', '日志 /Volumes/disk/a', ' /custom/directory/file')
    for path in paths:
        assert client.post(PURCHASE, json=dict(INQUIRY, scene_note=path)).status_code == 400
        for fields in ({'project_name': path}, {'downloaded_packages': [path]},
                       {'download_result': 'failed', 'failure_reason': path}):
            assert client.post(DOWNLOAD, json={**EVENT, **fields}).status_code == 400
    event = dict(EVENT, download_result='failed', failure_reason='读取失败：/custom/storage/a.zip')
    assert client.post(DOWNLOAD, json=event).status_code == 400
    assert calls == []


def test_chunked_body_limit_and_short_reads(ops):
    _, client, calls, answers = ops

    class ShortReads(io.BytesIO):
        def read(self, size=-1):
            assert 0 < size <= 65537 - self.tell()
            return super().read(min(size, 1024))

    def post_chunked(path, raw):
        # WSGI 交付解码后的分块数据，无 Content-Length，且一次 read 可能仅返回部分字节。
        return client.post(path, content_type='application/json', headers={'Transfer-Encoding': 'chunked'},
                           environ_overrides={'wsgi.input_terminated': True, 'wsgi.input': ShortReads(raw),
                                              'CONTENT_LENGTH': ''})

    for path, payload in ((PURCHASE, INQUIRY), (DOWNLOAD, EVENT)):
        encoded = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        boundary = encoded.ljust(65536, b' ')
        answers.append((201, {'receipt_no': RECEIPT}))
        assert post_chunked(path, boundary).status_code == 201
        assert client.post(path, data=b'', content_type='application/json').status_code == 400
        for raw in (b'', b'{', boundary + b' ', boundary * 2):
            assert post_chunked(path, raw).status_code == 400
    assert len(calls) == 2


def test_explicit_empty_settings_override_startup_defaults(public_client, monkeypatch):
    from app.services.ops_client import PORTAL_CONFIG, _setting

    app, client, _ = public_client
    monkeypatch.setitem(PORTAL_CONFIG, 'ops_resolve_token', 'mock-startup-token')
    monkeypatch.setitem(PORTAL_CONFIG, 'ops_resolve_ca_bundle', '/mock/ca.pem')
    monkeypatch.setenv('OPS_RESOLVE_TOKEN', '')
    monkeypatch.setenv('OPS_INTERNAL_TOKEN', 'mock-alias-token')
    monkeypatch.setenv('OPS_RESOLVE_CA_BUNDLE', '/mock/env.pem')
    app.config.update(OPS_RESOLVE_BASE_URL='https://test.invalid')
    with app.app_context():
        assert _setting('OPS_RESOLVE_TOKEN', 'OPS_INTERNAL_TOKEN') == 'mock-alias-token'
        app.config.update(OPS_RESOLVE_TOKEN='', OPS_RESOLVE_CA_BUNDLE='  ')
        assert _setting('OPS_RESOLVE_TOKEN', 'OPS_INTERNAL_TOKEN') == ''
        assert _setting('OPS_RESOLVE_CA_BUNDLE') == ''
    with patch('urllib.request.build_opener') as opener:
        assert client.get('/api/portal/config').json['download_recording_enabled'] is False
        assert client.post(PURCHASE, json=INQUIRY).status_code == 503
        opener.assert_not_called()


def test_transient_and_persistent_failure(ops, caplog):
    _, client, calls, answers = ops
    for path, body in [(DOWNLOAD, EVENT), (PURCHASE, INQUIRY)]:
        for last in (200, 502):
            answers.extend([(503, {'message': 'private-error'}), (last, {'receipt_no': RECEIPT})])
            resp = client.post(path, json=body)
            assert resp.status_code == (200 if last == 200 else 503)
            assert_private(resp, caplog)
            assert calls[-2][1]['Idempotency-Key'] == calls[-1][1]['Idempotency-Key']
            assert calls[-2][2] == calls[-1][2]
            if last == 502:
                assert 'receipt_no' not in resp.json and resp.json['ok'] is False
    for status, result in [(201, {}), (200, {'receipt_no': 'BV-FAKE'}),
                           (200, {'ok': False, 'receipt_no': RECEIPT}), (401, {'message': PRIVATE}),
                           (302, {}), (403, {}), (409, {}), (429, {})]:
        answers.append((status, result))
        before = len(calls)
        resp = client.post(PURCHASE, json=INQUIRY)
        assert resp.status_code == (status if status in (409, 429) else 503)
        assert len(calls) == before + 1
        assert 'receipt_no' not in resp.json
        assert_private(resp, caplog)


def test_timeout_retry_and_no_configuration(public_client, caplog):
    app, client, _ = public_client
    with patch('urllib.request.build_opener') as opener:
        for config in ({}, {'OPS_RESOLVE_TOKEN': PRIVATE}, {'OPS_RESOLVE_BASE_URL': 'https://test.invalid'},
                       {'OPS_RESOLVE_BASE_URL': 'http://test.invalid', 'OPS_RESOLVE_TOKEN': PRIVATE}):
            app.config.update(OPS_RESOLVE_TOKEN='', OPS_RESOLVE_BASE_URL='')
            app.config.update(config)
            assert client.get('/api/portal/config').json['download_recording_enabled'] is False
            for path, body in ((PURCHASE, INQUIRY), (DOWNLOAD, EVENT), (RESOLVE, {'username': 'test'})):
                resp = client.post(path, json=body)
                assert resp.status_code == 503
                assert_private(resp, caplog)
        opener.assert_not_called()
        app.config.update(OPS_RESOLVE_TOKEN=PRIVATE, OPS_RESOLVE_BASE_URL='https://test.invalid',
                          OPS_RESOLVE_TIMEOUT=3.25)
        config = client.get('/api/portal/config')
        assert config.json['download_recording_enabled'] is True
        assert PRIVATE not in config.text and 'test.invalid' not in config.text
        send = opener.return_value.open
        send.side_effect = TimeoutError('private-error')
        for path, payload, count in ((PURCHASE, INQUIRY, 2), (DOWNLOAD, EVENT, 2), (RESOLVE, {'username': 't'}, 1)):
            send.reset_mock()
            resp = client.post(path, json=payload)
            assert resp.status_code == 503
            assert send.call_count == count
            assert all(c.kwargs['timeout'] == 3.25 for c in send.call_args_list)
            assert send.call_args_list[0].args[0].data == send.call_args_list[-1].args[0].data
            assert_private(resp, caplog)


def test_strict_fields_and_no_public_lists(ops, caplog):
    _, client, calls, _ = ops
    for path in (PURCHASE, DOWNLOAD, '/api/storage/purchase-inquiries', '/api/storage/download-records'):
        for method in ('GET', 'DELETE'):
            for suffix in ('', '/1'):
                resp = client.open(path + suffix, method=method)
                assert resp.status_code in (404, 405)
                assert INQUIRY['contact_phone'] not in resp.text and EVENT['credit_code'] not in resp.text
    bad_inquiries = [
        {'credit_code': EVENT['credit_code']}, {'source_page': 'home'}, {'submitted_at': 'now'},
        {'request_id': 'abc'}, {'request_id': 'a' * 81}, {'request_id': 'abc\nprivate-error'},
        {'intended_model': 'other'}, {'intended_model': 'mini'}, {'flagship_deploy_plan': None},
        {'flagship_deploy_plan': 'bad'}, {'contact_phone': 'xxx'}, {'contact_name': ' '},
    ]
    bad_downloads = [
        {'is_workbench_purchased': False}, {'workbench_purchased': None}, {'downloaded_at': 'now'},
        {'files': []}, {'output_dir': 'secret-path'}, {'downloaded_packages': ['D:\\secret-path']},
        {'section_name': '/secret-path'}, {'download_result': 'running'}, {'total_size_bytes': -1},
        {'valid_file_count': True}, {'valid_file_count': 2.2}, {'downloaded_packages': [{}]},
        {'download_result': 'failed', 'failure_reason': '错误 /tmp/secret-path'},
        *[{'credit_code': c} for c in ('', '9' * 17, 'X' * 19, '91320100MA1TECT01C', '91320100MA1TECT0IB',
                                       '91320100MA1TECT01b', '9132**********T01B', '0' * 18)],
    ]
    for path, payload, invalid in ((PURCHASE, INQUIRY, bad_inquiries), (DOWNLOAD, EVENT, bad_downloads)):
        for fields in invalid:
            resp = client.post(path, json={**payload, **fields})
            assert resp.status_code == 400, fields
            assert_private(resp, caplog)
        assert client.post(path, json=payload, headers={'Idempotency-Key': 'diff'}).status_code == 400
        assert client.post(path, json=[payload]).status_code == 400
        assert client.post(path, json={'x': 'x' * 65536}).status_code == 400
    assert calls == []
