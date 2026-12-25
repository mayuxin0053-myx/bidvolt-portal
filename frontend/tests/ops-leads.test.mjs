import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { runnerImport } from 'vite';

const load = async file => (await runnerImport(fileURLToPath(new URL('../src/' + file, import.meta.url)))).module;
const { matchesCreditCode, downloadSummary, sendDownload } = await load('api/storage.ts');
const { useDownloadRecords } = await load('lib/useDownloadRecords.ts');
const { WorkbenchLoginForm } = await load('pages/WorkbenchPage.tsx');
const code = '91320100MA1TECT01B';
const helper = {
  enterprise_name: '示例企业', user_name: '示例操作员', credit_code_masked: '9132**********T01B',
  configured: true, reachable: true, settlement_mobile: '13800000000',
};
const task = {
  task_id: 'test-001', status: 'completed', project_code: 'P1', notice_title: '示例项目',
  download_dir: 'C:\\private', output_dir: '/private/files', message: 'C:\\private\\secret',
  error_msg: '解压失败 C:\\private\\secret', workbench_purchased: false, is_workbench_purchased: true,
  lots: [
    { lot_name: '材料', lot_code: 'A', packages: ['包1'] },
    { lot_name: '设备', lot_code: 'B', packages: ['包1', '包2'] },
  ],
  archives: [
    { lot_code: 'A', package_name: '包1', ready: true },
    { lot_code: 'B', package_name: '包1', ready: true },
    { lot_code: 'B', package_name: '包2', ready: true },
  ],
  file_count: 5, total_size: 999,
  files: [
    { name: '投标须知.txt', path: 'C:\\private\\secret', size: 7 },
    { name: '清单.xlsx', size: 23 }, { name: '解压清单.txt', size: 99 },
    { name: 'manifest.txt', size: 50 }, { name: '空白文件.pdf', size: 0 },
  ],
};

async function dom(t, render) {
  const window = new Window({ url: 'https://www.yijutoubiao.com/' });
  const { document } = window;
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  let root;
  t.after(async () => {
    if (root) await act(async () => root.unmount());
    window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  if (render) {
    const { createRoot } = await import('react-dom/client');
    root = createRoot(document.body);
    await act(async () => root.render(render));
  }
  return window;
}

test('购买咨询只提交明示字段，同一份输入失败重试沿用编号，201 和 200 均只展示权威回执', async t => {
  const window = await dom(t);
  const original = globalThis.FormData;
  globalThis.FormData = window.FormData;
  globalThis.Path2D = class {};
  t.after(() => { globalThis.FormData = original; delete globalThis.Path2D; });
  window.BVBoxAssets = { miniFront: '', proFront: '', hotline: '4000000000', supportQr: '' };
  await load('lib/prototypeViewer.js');
  const calls = [];
  const answers = [
    [503, { error: '服务暂不可用' }], [201, { ok: true, receipt_no: 'BV-FAKE' }],
    [200, { ok: true, receipt_no: 'ZX-20261225-0001', message: '<img id="unsafe">' }],
    [201, { ok: true, receipt_no: 'ZX-20261225-0002' }],
  ];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, init, JSON.parse(init.body)]);
    const [status, body] = answers.shift();
    return Response.json(body, { status });
  });
  const fill = (model, plan) => {
    const dialog = window.BVBuyModal.open(model, plan);
    const form = dialog.querySelector('form');
    for (const [key, value] of Object.entries({
      company: '示例企业', contact: '联系人', phone: '13800000000', notes: '  十人  ',
    })) form.querySelector('[name="' + key + '"]').value = value;
    return { dialog, form };
  };
  const submit = async form => {
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));
  };
  const { dialog, form } = fill('pro', 'local');
  for (let i = 0; i < 2; i++) {
    await submit(form);
    assert.equal(form.querySelector('[role="alert"]').hidden, false);
    assert.equal(form.querySelector('[name="phone"]').value, '13800000000');
    assert.equal(form.querySelector('.bvx-result'), null);
  }
  await submit(form);
  assert.equal(form.querySelector('.bvx-result strong').textContent, 'ZX-20261225-0001');
  assert.equal(form.querySelector('#unsafe'), null);
  const id = calls[0][2].request_id;
  assert.ok(id.length >= 4 && id.length <= 80);
  for (const [url, init, body] of calls) {
    assert.equal(url, '/api/portal/purchase-inquiries');
    assert.equal(init.headers['Idempotency-Key'], id);
    assert.equal(init.redirect, 'error');
    assert.deepEqual(body, {
      request_id: id, intended_model: 'pro', flagship_deploy_plan: 'local_model',
      enterprise_name: '示例企业', contact_name: '联系人', contact_phone: '13800000000', scene_note: '十人',
    });
  }
  dialog.close();
  const mini = fill('mini').form;
  await submit(mini);
  assert.equal(calls[3][2].flagship_deploy_plan, null);
  assert.notEqual(calls[3][2].request_id, id);
  assert.equal(mini.querySelector('.bvx-result strong').textContent, 'ZX-20261225-0002');
  assert.equal(window.localStorage.length, 0);
});

test('下载只传终态和实际成功分包，清单文本、内部字段、路径与购买判断均不外发', async t => {
  for (const value of ['9132***T01B', '91320100MA1TECT01C', '91320100MA1TECT0IB', code.slice(1), '0'.repeat(18)]) {
    assert.equal(matchesCreditCode(value, ''), false);
    assert.equal(downloadSummary(task, helper, value), null);
  }
  assert.equal(matchesCreditCode(code, '9133***T01B'), false);
  for (const status of ['pending', 'running', 'processing', 'unknown']) {
    assert.equal(downloadSummary({ ...task, status }, helper, code), null);
  }
  assert.equal(downloadSummary({ ...task, notice_title: 'D:\\private' }, helper, code), null);
  const full = downloadSummary(task, helper, code);
  assert.deepEqual(full, {
    event_id: 'dl-test-001', enterprise_name: '示例企业', credit_code: code, operator_name: '示例操作员',
    project_name: '示例项目', project_code: 'P1', section_name: '材料、设备',
    downloaded_packages: ['A 材料 · 包1', 'B 设备 · 包1', 'B 设备 · 包2'],
    download_result: 'all_success', failure_reason: null, valid_file_count: 2, total_size_bytes: 30,
  });
  const partial = downloadSummary({
    ...task, status: 'failed', archives: [task.archives[0], { ...task.archives[1], ready: false }],
  }, helper, code);
  assert.equal(partial.download_result, 'partial_success');
  assert.deepEqual(partial.downloaded_packages, ['A 材料 · 包1']);
  assert.equal(partial.failure_reason, '解压失败');
  const missingLot = downloadSummary({ ...task, archives: [task.archives[0]] }, helper, code);
  assert.equal(missingLot.download_result, 'partial_success');
  assert.deepEqual(missingLot.downloaded_packages, ['A 材料 · 包1']);
  assert.equal(downloadSummary({ ...task, notice_id: 7,
    archives: [{ ...task.archives[0], notice_id: '8' }] }, helper, code), null);
  const failed = downloadSummary({
    ...task, status: 'interrupted', archives: [], files: [{ name: '解压清单.txt', size: 9 }],
  }, helper, code);
  assert.equal(failed.download_result, 'failed');
  assert.deepEqual(failed.downloaded_packages, []);
  assert.equal(failed.valid_file_count, 0);
  assert.equal(failed.total_size_bytes, 0);
  assert.doesNotMatch(JSON.stringify([partial, failed]), /private|purchased|13800000000|secret/);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/portal/download-records');
    assert.equal(init.headers['Idempotency-Key'], full.event_id);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(JSON.parse(init.body), full);
    return Response.json({ ok: true }, { status: 201 });
  });
  assert.ok(await sendDownload(full));
});

test('下载保留国网多电压、日期、业务分隔斜杠与分包名称', () => {
  for (const text of [
    '220kV/110kV/35kV变压器采购', '10kV/0.4kV/配电箱', '第1包 /第2包',
    '国网2026/12/25采购', '含商务/技术/报价三部分',
  ]) {
    const summary = downloadSummary({
      ...task, notice_title: text, project_code: text, archives: [],
      lots: [{ lot_code: 'A', lot_name: text, packages: [text] }],
    }, helper, code);
    assert.equal(summary.project_name, text);
    assert.equal(summary.project_code, text);
    assert.equal(summary.section_name, text);
    assert.deepEqual(summary.downloaded_packages, [text]);
  }
});

test('项目、分标与联合下载的原始包名拦截本机路径', () => {
  for (const path of [
    'C:\\Users\\alice\\a.zip', 'D:/downloads/bid', '/Users/alice/Downloads/a.zip',
    '/home/pc001/data', 'file:///C:/a', '\\\\server\\share', '保存至/tmp/file',
    '路径：/Program Files/app', '日志 /Volumes/disk/a', ' /custom/directory/file',
  ]) {
    const lots = [{ ...task.lots[0], lot_name: path }, task.lots[1]];
    const archives = [{ ...task.archives[0], package_name: path }, ...task.archives.slice(1)];
    for (const fields of [{ notice_title: path }, { lots }, { archives }]) {
      assert.equal(downloadSummary({ ...task, ...fields }, helper, code), null, path);
    }
  }
});

async function flush(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
  }
}

async function waitFor(check, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
      });
      check();
      return;
    } catch {
      // 等待 crypto.subtle.digest 宏任务与 React 副作用稳定
    }
  }
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  check();
}

for (const loggedIn of [false, true]) {
  test('下载登记不追补历史任务，身份变化、并发刷新与失败重试不重复写入，匹配官网登录态 ' + loggedIn, async t => {
    let records, changeTasks, changeHelper;
    const calls = [];
    const creator = { ...helper, enterprise_name: ' 示例企业  ' };
    const prior = { ...task, task_id: 'history' };
    const waiting = { ...task, status: 'pending' };
    let finish;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url === '/api/portal/session') return Response.json({
        authenticated: true, enterprise: {
          name: loggedIn ? '示例企业 ' : '其他企业', status: 'active', credit_code: ' ' + code.toLowerCase() + ' ',
        },
      });
      calls.push([url, init.headers['Idempotency-Key'], JSON.parse(init.body)]);
      if (calls.length === 1) await new Promise(resolve => { finish = resolve; });
      return Response.json({ ok: calls.length > 1 }, { status: calls.length === 1 ? 503 : 200 });
    });
    function Probe() {
      const [tasks, setTasks] = React.useState([waiting, prior]);
      const [current, setCurrent] = React.useState(creator);
      changeTasks = setTasks;
      changeHelper = setCurrent;
      records = useDownloadRecords(true, current, tasks);
      return null;
    }
    const window = await dom(t, React.createElement(Probe));
    await act(async () => records.track(waiting, creator));
    await act(async () => changeHelper({ ...creator, user_name: '另一操作人' }));
    await act(async () => changeTasks([task, prior]));
    await flush();
    assert.equal(calls.length, 0);
    await act(async () => changeHelper(creator));
    if (!loggedIn) {
      await waitFor(() => assert.ok(records.needsCode));
      assert.equal(records.confirm('9132*****T01B'), false);
      assert.equal(calls.length, 0);
      await act(async () => records.confirm(code));
    }
    await waitFor(() => assert.equal(calls.length, 1));
    await act(async () => changeTasks([{ ...task, message: '刷新' }]));
    await flush();
    assert.equal(calls.length, 1);
    await act(async () => finish());
    await waitFor(() => assert.ok(records.hasError));
    await act(async () => changeTasks([task]));
    await flush();
    assert.equal(calls.length, 1);
    await act(async () => records.retry());
    await act(async () => changeTasks([task, prior]));
    await waitFor(() => {
      assert.equal(calls.length, 2);
      assert.equal(records.hasError, false);
    });
    assert.deepEqual(calls[0], calls[1]);
    assert.equal(calls[0][1], 'dl-test-001');
    assert.equal(calls[0][2].enterprise_name, '示例企业');
    assert.equal(calls[0][2].credit_code, code);
    assert.equal(window.localStorage.length, 0);
    assert.equal(window.sessionStorage.length, 0);
  });
}

test('查址 409 原地补填唯一企业全称，404 提示离线，不发送密码', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return calls.length === 1
      ? Response.json({ code: 'ACCOUNT_AMBIGUOUS' }, { status: 409 })
      : Response.json({ code: 'WORKSTATION_UNAVAILABLE' }, { status: 404 });
  });
  const window = await dom(t, React.createElement(WorkbenchLoginForm, { onLoginSuccess() {} }));
  const fill = async (name, value) => {
    const input = document.querySelector('[name="' + name + '"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  const submit = () => act(async () => document.querySelector('button[type="submit"]').click());
  await fill('account', ' alice ');
  await fill('password', 'test-only-password');
  await submit();
  assert.equal(document.querySelectorAll('[name="company_name"]').length, 1);
  assert.equal(document.querySelector('[name="company_name"]').getAttribute('autocomplete'), 'off');
  assert.equal(document.querySelector('datalist'), null);
  await fill('company_name', ' 示例企业 ');
  await submit();
  assert.match(document.querySelector('[role="alert"]').textContent, /工作站是否在线/);
  const path = '/api/workbench/resolve-by-account';
  assert.deepEqual(calls, [[path, { username: 'alice' }], [path, { username: 'alice', company_name: '示例企业' }]]);
});

test('同一标签页刷新后按企业和操作人恢复待登记任务，不保存客户资料', async t => {
  let records, remount;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/api/portal/session') return Response.json({ authenticated: false });
    requests.push(JSON.parse(init.body));
    return Response.json({ ok: true }, { status: 201 });
  });
  function Probe({ current }) {
    records = useDownloadRecords(true, current, [task]);
    return null;
  }
  function Page() {
    const [current, set] = React.useState(helper);
    remount = set;
    return React.createElement(Probe, { key: current.user_name, current });
  }
  const window = await dom(t, React.createElement(Page));
  const storage = window.sessionStorage;
  await act(async () => records.track(task, helper));
  await waitFor(() => {
    assert.ok(records.needsCode);
    assert.equal(storage.length, 1);
  });
  assert.match(storage.key(0), /^bv\.pendingDownloads\.[0-9a-f]{64}$/);
  assert.equal(storage.getItem(storage.key(0)), '["test-001"]');
  await act(async () => remount({ ...helper, user_name: '另一位操作员' }));
  await flush();
  assert.ok(!records.needsCode);
  await act(async () => remount(helper));
  await waitFor(() => assert.ok(records.needsCode));
  await act(async () => records.confirm(code));
  await waitFor(() => {
    assert.equal(requests.length, 1);
    assert.equal(storage.length, 0);
  });
  assert.equal(requests[0].event_id, 'dl-test-001');
});

test('v1.1.3 匿名访客下载终态无感自动带出完整信用代码上报 1 次，防重放且不落浏览器存储', async t => {
  let records, changeTasks;
  const helperV113 = {
    ...helper,
    running: true,
    version: '1.1.3',
    credit_code_masked: '913201********T01B',
    capabilities: { multi_lot_download: true, multi_lot_send_bid: true, send_bid_dedupe_hint: true, portal_credit_code: true },
  };
  const bridgeCalls = [];
  const reportCalls = [];
  let sessionCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith('/portal/credit-code')) {
      const headers = new Headers(init.headers);
      bridgeCalls.push({ url: target, bridge: headers.get('X-BidVolt-Bridge'), cache: init.cache, credentials: init.credentials });
      return Response.json({
        ok: true,
        configured: true,
        enterprise_name: helperV113.enterprise_name,
        user_name: helperV113.user_name,
        credit_code_masked: helperV113.credit_code_masked,
        credit_code: code,
      });
    }
    if (target === '/api/portal/session') {
      sessionCalls += 1;
      return Response.json({ authenticated: false, user: null, enterprise: null });
    }
    if (target === '/api/portal/download-records') {
      reportCalls.push({ key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) });
      return Response.json({ ok: true }, { status: 201 });
    }
    throw new Error('unexpected fetch: ' + target);
  });

  const runningTask = { ...task, status: 'running' };
  function Probe() {
    const [tasks, setTasks] = React.useState([runningTask]);
    changeTasks = setTasks;
    records = useDownloadRecords(true, helperV113, tasks);
    return null;
  }
  const window = await dom(t, React.createElement(Probe));
  await act(async () => records.track(runningTask, helperV113));
  await flush();
  assert.equal(bridgeCalls.length, 0);
  assert.equal(reportCalls.length, 0);

  // 下载到达终态 → 自动调用 /portal/credit-code 并自动上报 1 次，无需登录官网、不弹手填
  await act(async () => changeTasks([task]));
  await waitFor(() => {
    assert.equal(bridgeCalls.length, 1);
    assert.equal(reportCalls.length, 1);
    assert.equal(window.sessionStorage.length, 0);
  });
  assert.deepEqual(bridgeCalls[0], {
    url: 'http://127.0.0.1:58910/portal/credit-code',
    bridge: '1',
    cache: 'no-store',
    credentials: 'omit',
  });
  assert.equal(sessionCalls, 0);
  assert.equal(reportCalls[0].key, 'dl-test-001');
  assert.equal(reportCalls[0].body.credit_code, code);
  assert.equal(reportCalls[0].body.enterprise_name, helperV113.enterprise_name);
  assert.equal(records.needsCode, false);
  assert.equal(records.hasError, false);

  // 后续任务刷新不会重放上报
  await act(async () => changeTasks([{ ...task, message: '轮询刷新' }]));
  await flush();
  assert.equal(reportCalls.length, 1);

  // 严禁写入 localStorage / sessionStorage
  assert.equal(window.localStorage.length, 0);
  assert.equal(window.sessionStorage.length, 0);
});

for (const [label, badPayload] of [
  ['校验位错误', { ok: true, configured: true, enterprise_name: helper.enterprise_name, user_name: helper.user_name, credit_code_masked: '913201********T01B', credit_code: '91320100MA1TECT01C' }],
  ['掩码不匹配', { ok: true, configured: true, enterprise_name: helper.enterprise_name, user_name: helper.user_name, credit_code_masked: '913301********T01B', credit_code: code }],
  ['跨企业身份', { ok: true, configured: true, enterprise_name: '另一家企业', user_name: helper.user_name, credit_code_masked: '913201********T01B', credit_code: code }],
  ['助手返回空值', { ok: true, configured: true, enterprise_name: helper.enterprise_name, user_name: helper.user_name, credit_code_masked: '913201********T01B', credit_code: null }],
]) {
  test('v1.1.3 助手返回异常信用代码时拒绝自动上报：' + label, async t => {
    const helperV113 = {
      ...helper,
      running: true,
      version: '1.1.3',
      credit_code_masked: '913201********T01B',
      capabilities: { portal_credit_code: true },
    };
    let records;
    const reports = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (String(url).endsWith('/portal/credit-code')) return Response.json(badPayload);
      if (url === '/api/portal/session') return Response.json({ authenticated: false });
      reports.push(url);
      return Response.json({ ok: true }, { status: 201 });
    });
    function Probe() {
      records = useDownloadRecords(true, helperV113, [task]);
      return null;
    }
    const window = await dom(t, React.createElement(Probe));
    await act(async () => records.track(task, helperV113));
    await waitFor(() => assert.equal(records.needsCode, true));
    assert.equal(reports.length, 0);
    assert.equal(window.localStorage.length, 0);
    assert.doesNotMatch(JSON.stringify(Object.values(window.sessionStorage)), new RegExp(code));
  });
}

test('旧版 v1.1.2 助手优雅降级走原手动补填，不请求信用代码桥接且不阻塞业务', async t => {
  let records;
  const helperV112 = {
    ...helper,
    running: true,
    version: '1.1.2',
    credit_code_masked: '913201********T01B',
    capabilities: { multi_lot_download: true, multi_lot_send_bid: true, send_bid_dedupe_hint: true },
  };
  const urls = [];
  const reports = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    urls.push(String(url));
    if (url === '/api/portal/session') return Response.json({ authenticated: false });
    if (url === '/api/portal/download-records') {
      reports.push(JSON.parse(init.body));
      return Response.json({ ok: true }, { status: 201 });
    }
    throw new Error('unexpected fetch: ' + url);
  });
  function Probe() {
    records = useDownloadRecords(true, helperV112, [task]);
    return null;
  }
  const window = await dom(t, React.createElement(Probe));
  await act(async () => records.track(task, helperV112));
  await waitFor(() => assert.equal(records.needsCode, true));
  assert.ok(!urls.some(u => u.includes('/portal/credit-code')));
  assert.ok(urls.includes('/api/portal/session'));
  assert.equal(reports.length, 0);

  await act(async () => records.confirm(code));
  await waitFor(() => {
    assert.equal(reports.length, 1);
    assert.equal(records.needsCode, false);
  });
  assert.equal(reports[0].credit_code, code);
  assert.equal(window.localStorage.length, 0);
  assert.equal(window.sessionStorage.length, 0);
});

test('v1.1.3 跨企业切换严格隔离，绝不将 A 企业下载记录误归属给 B 企业', async t => {
  let records, changeHelper, changeTasks;
  const enterpriseA = {
    ...helper,
    running: true,
    version: '1.1.3',
    enterprise_name: '甲企业有限公司',
    credit_code_masked: '913201********T01B',
    capabilities: { portal_credit_code: true },
  };
  const enterpriseB = {
    ...helper,
    running: true,
    version: '1.1.3',
    enterprise_name: '乙企业有限公司',
    credit_code_masked: '911100********529M',
    capabilities: { portal_credit_code: true },
  };
  const reports = [];
  let bridgeHits = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/portal/credit-code')) {
      bridgeHits += 1;
      return Response.json({
        ok: true,
        configured: true,
        enterprise_name: enterpriseA.enterprise_name,
        user_name: enterpriseA.user_name,
        credit_code_masked: enterpriseA.credit_code_masked,
        credit_code: code,
      });
    }
    if (url === '/api/portal/download-records') {
      reports.push(JSON.parse(init.body));
      return Response.json({ ok: true }, { status: 201 });
    }
    return Response.json({ authenticated: false });
  });
  const runningTask = { ...task, status: 'running' };
  function Probe() {
    const [current, setCurrent] = React.useState(enterpriseA);
    const [tasks, setTasks] = React.useState([runningTask]);
    changeHelper = setCurrent;
    changeTasks = setTasks;
    records = useDownloadRecords(true, current, tasks);
    return null;
  }
  const window = await dom(t, React.createElement(Probe));
  await act(async () => records.track(runningTask, enterpriseA));
  // 切换至乙企业后任务才完成：严禁借乙企业身份上报甲企业任务
  await act(async () => changeHelper(enterpriseB));
  await act(async () => changeTasks([task]));
  await flush();
  assert.equal(bridgeHits, 0);
  assert.equal(reports.length, 0);

  // 切回甲企业后才自动上报甲企业记录
  await act(async () => changeHelper(enterpriseA));
  await waitFor(() => {
    assert.equal(bridgeHits, 1);
    assert.equal(reports.length, 1);
    assert.equal(window.sessionStorage.length, 0);
  });
  assert.equal(reports[0].enterprise_name, '甲企业有限公司');
  assert.equal(reports[0].credit_code, code);
  assert.equal(window.localStorage.length, 0);
  assert.equal(window.sessionStorage.length, 0);
});

test('v1.1.3 首次拉取信用代码瞬时超时或网络异常后，自动退避重试成功并完成无感上报', async t => {
  let records, changeTasks;
  const helperV113 = {
    ...helper,
    running: true,
    version: '1.1.3',
    credit_code_masked: '913201********T01B',
    capabilities: { portal_credit_code: true },
  };
  let bridgeAttempts = 0;
  const reports = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/portal/credit-code')) {
      bridgeAttempts += 1;
      if (bridgeAttempts === 1) throw new DOMException('timeout', 'AbortError');
      if (bridgeAttempts === 2) throw new TypeError('Failed to fetch');
      return Response.json({
        ok: true,
        configured: true,
        enterprise_name: helperV113.enterprise_name,
        user_name: helperV113.user_name,
        credit_code_masked: helperV113.credit_code_masked,
        credit_code: code,
      });
    }
    if (url === '/api/portal/session') return Response.json({ authenticated: false });
    if (url === '/api/portal/download-records') {
      reports.push(JSON.parse(init.body));
      return Response.json({ ok: true }, { status: 201 });
    }
    throw new Error('unexpected fetch: ' + url);
  });
  const runningTask = { ...task, status: 'running' };
  function Probe() {
    const [tasks, setTasks] = React.useState([runningTask]);
    changeTasks = setTasks;
    records = useDownloadRecords(true, helperV113, tasks, { helperRetryDelaysMs: [20, 40] });
    return null;
  }
  const window = await dom(t, React.createElement(Probe));
  await act(async () => records.track(runningTask, helperV113));
  await act(async () => changeTasks([task]));
  await waitFor(() => {
    assert.equal(bridgeAttempts, 3);
    assert.equal(reports.length, 1);
    assert.equal(records.needsCode, false);
  });
  assert.equal(reports[0].credit_code, code);
  assert.equal(window.localStorage.length, 0);
  assert.equal(window.sessionStorage.length, 0);
});

test('v1.1.3 助手短暂断开后重连可自动恢复探测并上报，且不永久锁死后续新任务', async t => {
  let records, changeHelper, changeTasks;
  const online = {
    ...helper,
    running: true,
    version: '1.1.3',
    credit_code_masked: '913201********T01B',
    capabilities: { portal_credit_code: true },
  };
  const offline = { ...online, reachable: false, running: false };
  let helperHealthy = false;
  let bridgeAttempts = 0;
  const reports = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/portal/credit-code')) {
      bridgeAttempts += 1;
      if (!helperHealthy) return Response.json({ ok: false }, { status: 503 });
      return Response.json({
        ok: true,
        configured: true,
        enterprise_name: online.enterprise_name,
        user_name: online.user_name,
        credit_code_masked: online.credit_code_masked,
        credit_code: code,
      });
    }
    if (url === '/api/portal/session') return Response.json({ authenticated: false });
    if (url === '/api/portal/download-records') {
      reports.push(JSON.parse(init.body));
      return Response.json({ ok: true }, { status: 201 });
    }
    throw new Error('unexpected fetch: ' + url);
  });
  function Probe() {
    const [current, setCurrent] = React.useState(online);
    const [tasks, setTasks] = React.useState([task]);
    changeHelper = setCurrent;
    changeTasks = setTasks;
    records = useDownloadRecords(true, current, tasks, { helperRetryDelaysMs: [15, 25] });
    return null;
  }
  const window = await dom(t, React.createElement(Probe));
  await act(async () => records.track(task, online));
  // 初始 + 2 次退避重试共 3 次均 503 后停止无限重试，退回手动兜底
  await waitFor(() => {
    assert.equal(bridgeAttempts, 3);
    assert.equal(records.needsCode, true);
  });
  await flush(4);
  assert.equal(bridgeAttempts, 3);
  assert.equal(reports.length, 0);

  // 助手短暂离线后恢复重连 → 自动重新探测并完成上报
  await act(async () => changeHelper(offline));
  await flush();
  helperHealthy = true;
  await act(async () => changeHelper({ ...online }));
  await waitFor(() => {
    assert.equal(bridgeAttempts, 4);
    assert.equal(reports.length, 1);
    assert.equal(records.needsCode, false);
  });
  assert.equal(reports[0].event_id, 'dl-test-001');

  // 后续新任务复用已就绪内存信用代码直接上报
  const nextTask = { ...task, task_id: 'test-002' };
  await act(async () => records.track(nextTask, online));
  await act(async () => changeTasks([task, nextTask]));
  await waitFor(() => assert.equal(reports.length, 2));
  assert.equal(reports[1].event_id, 'dl-test-002');
  assert.equal(window.localStorage.length, 0);
  assert.equal(window.sessionStorage.length, 0);
});

test('v1.1.3 确定性返回 credit_code: null 时不会在同状态下无限轮询轰炸助手', async t => {
  let records, changeHelper, changeTasks;
  const helperV113 = {
    ...helper,
    running: true,
    version: '1.1.3',
    credit_code_masked: '913201********T01B',
    capabilities: { portal_credit_code: true },
  };
  let bridgeHits = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).endsWith('/portal/credit-code')) {
      bridgeHits += 1;
      return Response.json({
        ok: true,
        configured: true,
        enterprise_name: helperV113.enterprise_name,
        user_name: helperV113.user_name,
        credit_code_masked: helperV113.credit_code_masked,
        credit_code: null,
      });
    }
    if (url === '/api/portal/session') return Response.json({ authenticated: false });
    throw new Error('unexpected fetch: ' + url);
  });
  function Probe() {
    const [current, setCurrent] = React.useState(helperV113);
    const [tasks, setTasks] = React.useState([task]);
    changeHelper = setCurrent;
    changeTasks = setTasks;
    records = useDownloadRecords(true, current, tasks, { helperRetryDelaysMs: [15, 25] });
    return null;
  }
  await dom(t, React.createElement(Probe));
  await act(async () => records.track(task, helperV113));
  await waitFor(() => {
    assert.equal(bridgeHits, 1);
    assert.equal(records.needsCode, true);
  });
  // 模拟多次轮询刷新 tasks 与 helper 对象引用：不重复请求助手
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      changeTasks([{ ...task, message: '刷新-' + i }]);
      changeHelper({ ...helperV113 });
    });
    await flush(2);
  }
  assert.equal(bridgeHits, 1);
  assert.equal(records.needsCode, true);
});
