import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, test } from 'node:test';
import { transformWithEsbuild } from 'vite';

// 兼容 Node 20。直接加载前端实现，不启动 Vite 服务器或复制业务逻辑。
const source = await readFile(new URL('../src/api/ukey.ts', import.meta.url), 'utf8');
const { code } = await transformWithEsbuild(source, 'ukey.ts', { loader: 'ts' });
const api = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

const portal = 'https://www.yijutoubiao.com';
const base = 'http://127.0.0.1:58910';
const origins = [
  portal, 'https://yijutoubiao.com',
  'http://127.0.0.1:5173', 'http://localhost:5173',
  'http://127.0.0.1:8080', 'http://localhost:8080',
];
const status = {
  ok: true, running: true, configured: true, version: '1.1.1',
  enterprise_name: '测试企业', user_name: '测试用户', credit_code_masked: '***',
};

function page(origin, savedBase = null) {
  globalThis.window = {
    location: new URL(origin),
    localStorage: { getItem: key => key === 'bidvolt_portal_bidbot_bridge_url_v1' ? savedBase : null },
    setTimeout, clearTimeout,
  };
}
afterEach(() => { delete globalThis.window; });

function mockBridge(t) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const req = new Request(url, init);
    requests.push(req);
    const path = url.slice(base.length);
    if (path === '/status') return Response.json(status);
    if (path === '/status?contact=1') return Response.json({ ...status, settlement_mobile: ' mock ' });
    if (path.startsWith('/signing/')) return Response.json({ ok: true, state: 'ready', message: '就绪' });
    return Response.json({ ok: true, task: {}, tasks: [], sso_ticket: 'mock', job_id: 'job' });
  });
  return requests;
}

function checkRequest(req, method, path) {
  assert.equal(req.url, base + path);
  assert.equal(req.method, method);
  assert.equal(req.credentials, 'omit');
  assert.equal(req.cache, 'no-store');
  assert.equal(req.redirect, 'error');
  assert.equal(req.headers.get('X-BidVolt-Bridge'), '1');
  const expectedHeaders = ['x-bidvolt-bridge'];
  if (method === 'POST') {
    expectedHeaders.push('content-type');
    if (path === '/extract-local') expectedHeaders.push('x-filename');
    const type = path === '/extract-local' ? 'application/octet-stream' : 'application/json';
    assert.equal(req.headers.get('Content-Type'), type);
  }
  assert.deepEqual([...req.headers.keys()].sort(), expectedHeaders.sort());
}

for (const origin of origins) {
  test(origin + ' 放行签章检测、启动及同一企业的结算手机查询', async t => {
    page(origin, origin === portal ? null : 'http://localhost:58910/');
    const requests = mockBridge(t);
    for (const allowStart of [false, true]) {
      const result = await api.checkSigningClient(allowStart);
      assert.equal(result.state, 'ready');
      checkRequest(requests.shift(), 'GET', '/status');
      const req = requests.shift();
      checkRequest(req, 'POST', allowStart ? '/signing/ensure' : '/signing/check');
      assert.equal(await req.text(), '{}');
    }
    const signal = new AbortController().signal;
    assert.equal(await api.fetchSettlementMobile(status, signal), 'mock');
    assert.equal(await api.fetchSettlementMobile({ ...status, user_name: '其他用户' }, signal), '暂不可用');
    assert.equal(requests.length, 2);
    for (const req of requests) checkRequest(req, 'GET', '/status?contact=1');
  });
}

const task = { project_code: 'test', lot_name: '测试分标', notice_title: '测试项目', packages: ['包1'] };
const routes = [
  ['GET', '/tasks', () => api.fetchLocalDownloadTasks()],
  ['GET', '/tasks/id', () => api.fetchLocalDownloadTask('id')],
  ['POST', '/tasks', () => api.createLocalDownloadTask(task)],
  ['POST', '/open-folder', () => api.openLocalFolder({ open_root: true })],
  ['POST', '/extract-local', () => api.extractLocalArchiveViaBidbot(new File(['test'], '测试.zip'))],
  ['POST', '/open-settings', () => api.openBidbotSettings()],
  ['GET', '/workbench/session', () => api.fetchHelperWorkbenchSession()],
  ['POST', '/workbench/login', () => api.helperWorkbenchLogin({ workbench_url: 'http://localhost:8092', username: 'test', password: 'mock' })],
  ['POST', '/workbench/logout', () => api.helperWorkbenchLogout()],
  ['POST', '/workbench/refresh-origin', () => api.helperRefreshOrigin('http://localhost:8092')],
  ['POST', '/workbench/sso-ticket', () => api.helperRequestSsoTicket()],
  ['POST', '/workbench/send-bid', () => api.helperStartSendBid({ local_task_id: 'id' })],
  ['GET', '/workbench/send-bid/job', () => api.helperGetSendBidJob('job')],
];

test('正式官网的下载、解压、设置和工作台请求符合助手协议', async t => {
  page(portal);
  const requests = mockBridge(t);
  for (const [method, path, invoke] of routes) {
    await invoke();
    assert.equal(requests.length, 1, path);
    const req = requests.shift();
    checkRequest(req, method, path);
    if (path === '/tasks' && method === 'POST') assert.deepEqual(await req.json(), task);
    if (path === '/extract-local') assert.equal(req.headers.get('X-Filename'), encodeURIComponent('测试.zip'));
  }
});

test('陌生来源和非环回地址均在请求前拒绝，且提示区分来源与助手地址', async t => {
  const requests = mockBridge(t);
  for (const [origin, address] of [
    ['https://evil.example'], ['http://47.100.182.3:18088'], ['http://www.yijutoubiao.com'],
    ['https://www.yijutoubiao.com.evil.example'], ['https://www.yijutoubiao.com:8443'],
    ['http://localhost:4173'], ['file:///'],
    [portal, 'http://192.168.1.2:58910'], [portal, 'http://localhost.evil.example:58910'],
    [portal, 'http://127.0.0.1:58910@evil.example:58910'], [portal, 'http://localhost:58910/path'],
    [portal, 'https://localhost:58910'], [portal, 'http://localhost'],
  ]) {
    page(origin, address);
    const result = await api.checkSigningClient(true);
    assert.equal(result.state, 'blocked');
    assert.match(result.message, origin === portal ? /助手地址/ : /正式官网/);
    assert.equal(await api.fetchSettlementMobile(status, new AbortController().signal), '暂不可用');
    await api.fetchBidbotStatus();
    for (const [, , invoke] of routes) await invoke().catch(error => assert.equal(error.code, 'BRIDGE_BLOCKED'));
    assert.equal(requests.length, 0, address ?? origin);
  }
});

test('受信页面仍区分助手离线、版本过旧和未插入电子钥匙', async t => {
  page(portal);
  const send = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ok: true, state: 'missingKey', message: '未读取到电子钥匙' }));
  const check = helper => api.checkSigningClient(false, async () => helper);
  assert.equal((await check(api.createOfflineBidbotStatus())).state, 'pending');
  assert.equal((await check({ ...status, reachable: true, version: '1.0.6' })).state, 'unsupported');
  assert.equal(send.mock.callCount(), 0);
  assert.equal((await check({ ...status, reachable: true })).state, 'missingKey');
  assert.equal(send.mock.callCount(), 1);
});

test('刷新助手状态时桥接地址发生变化，不再发出签章请求', async t => {
  page(portal);
  const requests = mockBridge(t);
  const result = await api.checkSigningClient(false, async () => {
    page(portal, 'http://localhost:58911');
    return { ...status, reachable: true };
  });
  assert.equal(result.state, 'unknown');
  assert.match(result.message, /地址.*变化/);
  assert.equal(requests.length, 0);
});

// 仅在本机助手已配置并插入测试钥匙时显式运行。只做预检、状态读取和只读签章检查。
// PowerShell: $env:BIDVOLT_TEST_LOCAL_BRIDGE='1'; npm test
if (process.env.BIDVOLT_TEST_LOCAL_BRIDGE === '1') {
  test('真实助手接受官网全部路由的 CORS/PNA 预检，拒绝越权来源', async () => {
    async function preflight(origin, method, path, expected = 204) {
      const headers = ['x-bidvolt-bridge'];
      if (method === 'POST') headers.push('content-type');
      if (path === '/extract-local') headers.push('x-filename');
      const res = await fetch(base + path, {
        method: 'OPTIONS', redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': method,
          'Access-Control-Request-Headers': headers.join(','),
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      assert.equal(res.status, expected, origin + ' ' + method + ' ' + path);
      if (expected === 403) {
        assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
        assert.equal(res.headers.get('Access-Control-Allow-Private-Network'), null);
        await res.body?.cancel();
        return;
      }
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(res.headers.get('Access-Control-Allow-Private-Network'), 'true');
      assert.ok(res.headers.get('Access-Control-Allow-Methods').split(/,\s*/).includes(method));
      const allowed = res.headers.get('Access-Control-Allow-Headers').toLowerCase().split(/,\s*/);
      for (const header of headers) assert.ok(allowed.includes(header), header);
    }
    for (const origin of origins) await preflight(origin, 'POST', '/signing/check');
    await preflight(portal, 'POST', '/signing/ensure');
    await preflight(portal, 'GET', '/status');
    await preflight(portal, 'GET', '/status?contact=1');
    for (const [method, path] of routes) await preflight(portal, method, path);
    await preflight('https://evil.example', 'POST', '/signing/check', 403);
    await preflight('http://47.100.182.3:18088', 'POST', '/signing/check', 403);
    await preflight(portal, 'POST', '/workbench/session/sync', 403);
  });

  test('模拟正式官网 Origin，向真实助手读取状态、签章、结算手机、任务列表和会话', async t => {
    page(portal);
    const send = globalThis.fetch;
    const calls = [];
    const expected = ['GET /status', 'POST /signing/check', 'GET /status?contact=1', 'GET /tasks', 'GET /workbench/session'];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const req = new Request(url, init);
      const call = req.method + ' ' + req.url.slice(base.length);
      assert.equal(new URL(req.url).origin, base);
      assert.equal(call, expected[calls.length]);
      req.headers.set('Origin', portal); // Node 不会像浏览器一样自动添加 Origin。
      const res = await send(req, { redirect: 'error' });
      assert.equal(res.status, 200, call);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), portal);
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      calls.push(call);
      return res;
    });
    const result = await api.checkSigningClient(false);
    assert.equal(result.state, 'ready');
    t.diagnostic('助手 v' + result.helper.version + '，签章 ' + result.state);
    const mobile = await api.fetchSettlementMobile(result.helper, AbortSignal.timeout(3000));
    assert.ok(!['暂不可用', '请升级投标助手'].includes(mobile));
    assert.ok((await api.fetchLocalDownloadTasks()).ok);
    assert.ok(await api.fetchHelperWorkbenchSession());
    assert.deepEqual(calls, expected);
    t.diagnostic(calls.join('、') + ' 均返回 200');
  });
}
