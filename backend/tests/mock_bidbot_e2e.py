"""独立联调用 Mock UTCDaemon + Mock bidbot 全链路验证脚本（严禁污染生产代码）。

用途：
1. 在无物理国网 UKey 时，本地启动一个遵循优泰 UTCDaemon GetCertList 协议的 Mock HTTP 服务；
2. 针对真实运行中的前后端服务（可通过 Vite 代理地址测试，覆盖前后端真实联调与代理转发），
   完整跑通：
   - 浏览器探针检测 Mock UTCDaemon (GetCertList)
   - 访客查公告列表 & 详情 & 公开附件
   - 企业账号登录 -> 创建标书下载任务 (pending)
   - Mock bidbot 客户端登录 (/login + X-Client-Type: desktop) -> 领单 (processing) -> 回调上传嵌套标书包
   - 校验服务端自动递归解压完成 & 解压文件树可读
   - 校验一键投标工作台交接 (/api/portal/workbench/handoff) 返回 download_ready=true

用法：
    python backend/tests/mock_bidbot_e2e.py --portal-url http://127.0.0.1:5173
"""

import argparse
import io
import json
import sys
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer

import requests


class _MockUTCDaemonHandler(BaseHTTPRequestHandler):
    """严格对齐 ukey-client/ukey_login.py:358-396 的 GetCertList 协议。"""

    def _send_cors_headers(self):
        origin = self.headers.get('Origin') or '*'
        self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_POST(self):
        length = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(length).decode('utf-8', errors='replace')
        try:
            body = json.loads(raw)
        except json.JSONDecodeError:
            body = {}

        fn = body.get('function', '')
        if fn == 'GetCertList':
            resp = {
                'code': '0',
                'errormsg': '',
                'result': [
                    {
                        'SubjectName': 'CN=云坪电力设备示例有限公司, O=SGCC-MOCK-TEST',
                        'NotBefore': '2026-01-01',
                        'NotAfter': '2028-12-31',
                    }
                ],
            }
        else:
            resp = {'code': '-1', 'errormsg': f'Mock UTCDaemon only supports GetCertList (got {fn})'}

        payload = json.dumps(resp, ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self._send_cors_headers()
        self.send_header('Content-Type', 'application/json; charset=UTF-8')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format, *args):  # noqa: A002
        return


def _build_mock_tender_zip() -> bytes:
    inner = io.BytesIO()
    with zipfile.ZipFile(inner, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('第三卷_技术规范书.txt', '模拟技术规范书正文（含★强制参数）')
    outer = io.BytesIO()
    with zipfile.ZipFile(outer, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('00_招标主文.txt', '模拟国网招标主文')
        zf.writestr('技术规范子包.zip', inner.getvalue())
    return outer.getvalue()


def run_e2e(portal_url: str, username: str, password: str, ukey_port: int) -> None:
    base = portal_url.rstrip('/')

    # 1. 启动临时 Mock UTCDaemon 服务
    server = HTTPServer(('127.0.0.1', ukey_port), _MockUTCDaemonHandler)
    actual_port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    ukey_url = f'http://127.0.0.1:{actual_port}/UTCDaemon/'

    try:
        # 1.1 验证 Mock UTCDaemon 协议响应
        r_uk = requests.post(
            ukey_url,
            json={'function': 'GetCertList', 'value': {'proID': 'mock'}, 'token': '0123456789abcdef'},
            timeout=5,
        )
        r_uk.raise_for_status()
        uk_json = r_uk.json()
        assert uk_json['code'] == '0' and len(uk_json['result']) == 1
        print(f'[1/6] Mock UTCDaemon GetCertList OK -> {uk_json["result"][0]["SubjectName"]}')

        # 2. 验证前端静态页面与后端代理可达（零 404/500）
        r_home = requests.get(f'{base}/', timeout=5)
        assert r_home.status_code == 200, f'Home status {r_home.status_code}'
        r_cfg = requests.get(f'{base}/api/portal/config', timeout=5)
        assert r_cfg.status_code == 200, f'Config status {r_cfg.status_code}'
        r_list = requests.get(f'{base}/api/portal/notices?keyword=482613', timeout=5)
        assert r_list.status_code == 200
        notices = r_list.json()['items']
        assert len(notices) >= 1
        notice = notices[0]
        nid = notice['notice_id']
        print(f'[2/6] Portal page + proxy API OK -> notice_id={nid}, project_code={notice["project_code"]}')

        # 3. 浏览器会话登录并创建标书下载任务
        web = requests.Session()
        r_login = web.post(
            f'{base}/api/portal/login',
            json={'username': username, 'password': password},
            timeout=5,
        )
        assert r_login.status_code == 200 and r_login.json()['ok'] is True
        lot_info = web.get(f'{base}/api/notices/{nid}/lot-info', timeout=5).json()
        lot0 = lot_info['lots'][0]
        r_create = web.post(
            f'{base}/api/notices/{nid}/bid-download-tasks',
            json={
                'lot_id': lot0['id'],
                'lot_code': lot0['lot_code'],
                'lot_name': lot0['lot_name'],
                'package_name': '包16',
            },
            timeout=5,
        )
        assert r_create.status_code == 200
        task_id = r_create.json()['task_id']
        print(f'[3/6] Created BidDownloadTask #{task_id} (status=pending)')

        # 4. Mock bidbot 客户端按真实协议登录 + 领单 + 回调上传
        bot = requests.Session()
        bot.headers['X-Client-Type'] = 'desktop'
        r_bot_login = bot.post(
            f'{base}/login',
            data={'username': username, 'password': password},
            allow_redirects=False,
            timeout=5,
        )
        assert r_bot_login.status_code == 200 and r_bot_login.json()['ok'] is True

        r_poll = bot.get(f'{base}/api/bid-download/tasks?status=pending&limit=20', timeout=5)
        assert r_poll.status_code == 200
        tasks = r_poll.json()['tasks']
        assert any(t['id'] == task_id and t['status'] == 'processing' for t in tasks)

        r_cb = bot.post(
            f'{base}/api/bid-download/tasks/callback',
            data={'task_id': str(task_id), 'status': 'completed', 'package_count': '1', 'message': 'Mock E2E 上传成功'},
            files={'file': ('482613_e2e_mock.zip', _build_mock_tender_zip(), 'application/zip')},
            timeout=10,
        )
        assert r_cb.status_code == 200
        unzip_task_id = r_cb.json()['unzip_task_id']
        print(f'[4/6] Mock bidbot claimed #{task_id} & uploaded ZIP -> unzip_task_id={unzip_task_id}')

        # 5. 等待服务端递归解压完成并验证文件清单
        deadline = time.time() + 10
        uz_status = None
        while time.time() < deadline:
            r_uz = web.get(f'{base}/api/portal/unzip-tasks/{unzip_task_id}', timeout=5)
            assert r_uz.status_code == 200
            uz_status = r_uz.json()['task']
            if uz_status['status'] in ('completed', 'failed'):
                break
            time.sleep(0.2)
        assert uz_status and uz_status['status'] == 'completed', f'Unexpected unzip status: {uz_status}'
        files = web.get(f'{base}/api/unzip/tasks/{unzip_task_id}/files', timeout=5).json()['files']
        file_names = [f['name'] for f in files if f['type'] == 'file']
        assert '第三卷_技术规范书.txt' in file_names
        print(f'[5/6] Auto-extract completed -> {len(file_names)} files: {file_names}')

        # 6. 验证一键投标交接接口 + 清理本次测试创建的任务保持示范库干净
        r_ho = web.post(
            f'{base}/api/portal/workbench/handoff',
            json={
                'notice_id': nid,
                'lot_id': lot0['id'],
                'package_name': '包16',
                'bid_download_task_id': task_id,
                'unzip_task_id': unzip_task_id,
                'workbench_url': 'http://192.168.10.20:8000',
            },
            timeout=5,
        )
        assert r_ho.status_code == 200
        ho = r_ho.json()['handoff']
        assert ho['download_ready'] is True
        assert ho['bid_download_task_id'] == task_id
        assert ho['unzip_task_id'] == unzip_task_id
        print(f'[6/6] One-click bid handoff OK -> {ho["handoff_url"]}')

        # 清理 E2E 测试任务
        r_del = web.delete(f'{base}/api/bid-download/tasks/{task_id}', timeout=5)
        assert r_del.status_code == 200
        print('ALL LIVE FULL-STACK E2E CHECKS PASSED!')
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--portal-url', default='http://127.0.0.1:5173')
    parser.add_argument('--username', default='zhanggong')
    parser.add_argument('--password', default='Demo@2026')
    parser.add_argument('--ukey-port', type=int, default=0)
    args = parser.parse_args()
    try:
        run_e2e(args.portal_url, args.username, args.password, args.ukey_port)
    except Exception as exc:
        print(f'E2E FAILED: {exc}', file=sys.stderr)
        sys.exit(1)
