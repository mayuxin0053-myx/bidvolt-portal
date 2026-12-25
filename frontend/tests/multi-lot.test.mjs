import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { runnerImport } from 'vite';

// runnerImport 不初始化 CSS 构建缓存。仅在 DOM 测试中替换样式、图片资源，生产构建另行验证。
const load = async path => (await runnerImport(fileURLToPath(new URL('../src/' + path, import.meta.url)), {
  plugins: [{
    name: 'dom-test-assets', enforce: 'pre',
    resolveId(id) { if (/\.(css|svg)$/.test(id)) return '\0test-asset'; },
    load(id) { if (id === '\0test-asset') return 'export default "data:image/svg+xml,%3Csvg/%3E"'; },
  }],
})).module;
const { App } = await load('App.tsx');
const { matchDownloads, noticeLots, supportsMultiLot, NO_LOTS, UPGRADE_DOWNLOAD, UPGRADE_BID } = await load('lib/lotSelection.ts');
const { createLocalDownloadTask } = await load('api/ukey.ts');
const { fallbackInstaller } = await load('lib/clientInstaller.ts');
const raw = [1, 2, 3, 2].map((count, i) => ({
  id: i + 1, lot_code: 'D' + (i + 1), lot_name: '材料' + (i + 1), package_count: count,
  packages: Array.from({ length: count }, (_, j) => ({
    id: i * 10 + j, package_name: '包' + (j + 1), project_units: [],
  })),
}));
const lots = noticeLots(raw);
const notice = { notice_id: 199, project_code: '872702', project_name: '示例设备采购公告', ended: false };

function ready(task_id, selected) {
  return {
    task_id, notice_id: 199, project_code: '872702', notice_title: notice.project_name,
    ...(selected.length > 1 ? { lots: selected } : selected[0]),
    status: 'completed', file_count: 16, total_size_text: '1 MB', files: [],
    archives: selected.flatMap(l => l.packages.map(p => ({
      archive_id: task_id + l.lot_code + p, archive_name: p + '.zip',
      lot_code: l.lot_code, lot_name: l.lot_name, notice_id: '199', ready: true,
    }))),
  };
}
const singles = lots.map(lot => ready(lot.lot_code, [lot]));
const joint = ready('all', lots);
const session = { authenticated: true, user: { username: 'tester' }, workbench_url: 'http://192.168.1.2:8000' };

// 挂载真正的 App，拦截所有 fetch，不启动或访问本机在线服务。
async function mount(t, options = {}) {
  const { route = 'notices', rows = raw, tasks = [], version = '1.1.2', start = {}, summary = {} } = options;
  const window = new Window({ url: 'http://localhost:5173/#' + route });
  const { document } = window;
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const calls = [];
  const appStatus = { ok: true, running: true, configured: true, local_ready: true, version, ...options.helper };
  const item = { ...notice, lot_count: rows.length, first_lot: rows[0] || null, ...summary };
  const response = {
    '/api/portal/config': options.config || {}, '/api/portal/stats': {}, '/api/portal/notices': { items: [item], total: 1 },
    '/api/portal/notices/199': { notice }, '/api/notices/199/files': { files: [] },
    '/api/notices/199/requirements': { requirements: [] }, '/api/notices/199/lots': { lots: rows },
    '/status': appStatus, '/tasks': { ok: true, tasks }, '/workbench/session': session,
    '/signing/check': { ok: true, state: 'ready', message: '' },
    '/signing/ensure': { ok: true, state: 'ready', message: '' },
    '/workbench/send-bid': { job_id: 'job', status: 'queued', reused: false, ...start },
    '/workbench/send-bid/job': { job_id: 'job', status: start.status || 'uploading', progress: 47,
      project_name: '示例项目', project_id: 'project', workbench_url: session.workbench_url },
  };
  let failLots = options.failLots;
  let failedSends = options.failedSends || 0;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const path = new URL(url, window.location.href).pathname;
    const body = init.body && JSON.parse(init.body);
    calls.push({ path, body });
    if (path === '/workbench/send-bid' && failedSends > 0) {
      failedSends--;
      return Response.json({ code: 'WORKBENCH_UNREACHABLE' }, { status: 504 });
    }
    if (path.endsWith('/lots') && failLots) {
      failLots = false;
      return Response.json({}, { status: 503 });
    }
    if (path === '/tasks' && body) return Response.json({ ok: true, task: { ...body, task_id: 'new' } });
    return Response.json(response[path] || {});
  });
  await act(async () => root.render(createElement(App)));
  const get = selector => document.querySelector(selector);
  const click = async selector => {
    const el = get(selector);
    assert.ok(el, '找不到 ' + selector);
    await act(async () => el.click());
  };
  return { window, get, click, calls, appStatus, response,
    list: path => calls.filter(c => c.path === path),
    posted: path => calls.filter(c => c.path === path && c.body).map(c => c.body),
  };
}

test('精确匹配先联合后单条，拒绝遗漏、超集、错公告、未完成、过期、只有首标或重复分标', () => {
  const query = { ...notice, lots: [...lots].reverse() };
  const pick = candidates => matchDownloads(candidates, query);
  assert.deepEqual(pick([...singles, joint]).sources, [joint]);
  assert.deepEqual(pick(singles).sources, [...singles].reverse());
  assert.deepEqual(pick([singles[0]]).sources, []);
  assert.equal(pick([singles[0]]).missing, 3);
  assert.equal(pick([{ ...joint, archives: joint.archives.map((a, i) => ({ ...a, ready: i !== 4 })) }]).missing, 1);
  assert.equal(pick([{ ...joint, archives: joint.archives.slice(1) }]).missing, 1);
  for (const bad of [
    { ...joint, notice_id: 200 }, { ...joint, status: 'running' },
    { ...joint, archives: joint.archives.slice(1) },
    { ...joint, archives: joint.archives.map((a, i) => ({ ...a, ready: i !== 4 })) },
    ready('dup', [lots[0], lots[0], lots[2], lots[3]]),
  ]) assert.equal(pick([bad]).sources.length, 0);
  assert.deepEqual(matchDownloads([joint], { ...notice, lots: lots.slice(0, 2) }).sources, []);
  assert.deepEqual(matchDownloads([joint], { ...notice, ...lots[0] }).sources, []);
  assert.equal(pick([singles[0], ...singles.slice(1, 3), { ...singles[3], notice_id: 200 }]).missing, 1);
});

test('助手按运行版本及能力判断，兜底为 1.1.3，拒绝早期版本和明确关闭的能力', () => {
  assert.equal(fallbackInstaller.filename, 'BidCopilot_Setup_1.1.3.exe');
  const supports = (version, flag) => supportsMultiLot({
    running: true, reachable: true, version, capabilities: { multi_lot_download: flag },
  }, 'multi_lot_download');
  assert.equal(supports('1.1.1', true), false);
  assert.equal(supports('1.1.2'), true);
  assert.equal(supports('1.1.10'), true);
  assert.equal(supports('2.0.0', false), false);
  assert.equal(supports('1.1.2-rc1'), false);
  assert.equal(supports('', true), true);
});

for (const [route, selector] of [
  ['home', '[data-bvh="nav"][data-value="download_extract"]'],
  ['notices', '.bvp-tools-jump'],
  ['support', '[data-action="downloads"]'],
]) {
  test(route + ' 下载记录入口名称与文件夹导航一致，仍打开 download_extract', async t => {
    const { get, click } = await mount(t, { route });
    const nav = get('.yiju-downloads');
    assert.equal(nav.textContent.trim(), '已下载招标文件');
    assert.equal(nav.getAttribute('aria-label'), '已下载招标文件');
    assert.equal(nav.getAttribute('href'), '#download_extract');
    assert.equal(get(selector).textContent.trim(), '已下载招标文件');
    await click(selector);
    assert.ok(get('#bv260-dl-extract-page'));
  });
}

for (const count of [0, 1, 4]) {
  test('详情页底部复用已加载分标清单，实际分标数 ' + count, async t => {
    const { click, get, list, posted } = await mount(t, {
      route: 'notice_detail/199', rows: count === 1 ? [raw[2]] : raw.slice(0, count),
    });
    await click('#btn-ecp-pkg-dl');
    assert.equal(list('/api/notices/199/lots').length, 1);
    assert.equal(Boolean(get('.lot-select-dialog')), count > 1);
    assert.equal(Boolean(get('.download-precheck')), count === 1);
    if (!count) assert.equal(get('.bvp-portal-toast').textContent, NO_LOTS);
    if (count === 1) {
      assert.match(get('.download-precheck').textContent, /材料3/);
      await click('#bv261-submit-btn');
      assert.equal(posted('/tasks')[0].lot_code, 'D3');
      assert.equal(posted('/tasks')[0].lot_id, 3);
      assert.equal(posted('/tasks')[0].expected_package_count, 3);
    }
    if (count > 1) {
      await click('.lot-select-overlay');
      await click('.bv-pkg-dl-btn');
      assert.ok(!get('.lot-select-dialog'));
      assert.match(get('.download-precheck').textContent, /材料1/);
    }
  });
}

test('公告单分标多包直接进入两项确认，旧助手只收到单标协议', async t => {
  const { click, get, list, posted } = await mount(t, { rows: [raw[2]], version: '1.1.1' });
  assert.equal(get('.bv260-btn--dl').textContent.trim(), '下载并解压');
  await click('.bv260-btn--dl');
  assert.equal(list('/api/notices/199/lots').length, 0);
  assert.equal(list('/signing/check').length, 1);
  assert.match(get('.download-precheck').textContent, /下载招标文件并自动解压/);
  assert.equal(document.querySelectorAll('.download-check').length, 2);
  await click('#bv261-submit-btn');
  assert.equal(posted('/tasks')[0].lot_name, '材料3');
  assert.equal(posted('/tasks')[0].expected_package_count, 3);
  assert.equal(posted('/tasks')[0].lots, undefined);
  assert.equal(posted('/tasks')[0].lot_id, undefined);
});

test('首页多选默认全选，支持全不选、反选、Esc、关闭，单选退回旧版助手', async t => {
  const { click, get, posted, window } = await mount(t, { route: 'home', version: '1.1.1' });
  await click('[data-bvh="download"]');
  assert.match(get('.lot-select-dialog').textContent, /已选 4 \/ 4 个分标，共 8 个包/);
  assert.equal(document.querySelectorAll('.lot-select-item input:checked').length, 4);
  await act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })));
  assert.ok(!get('.lot-select-dialog'));
  await click('[data-bvh="download"]');
  await click('.lot-select-dialog header button');
  assert.ok(!get('.lot-select-dialog'));
  await click('[data-bvh="download"]');
  await click('.lot-select-tools input');
  assert.ok(get('.lot-select-dialog footer button').disabled);
  await click('.lot-select-tools input');
  await click('.lot-select-item input');
  assert.match(get('.lot-select-dialog').textContent, /已选 3 \/ 4 个分标，共 7 个包/);
  await click('.lot-select-tools input');
  await click('.lot-select-tools input');
  await click('.lot-select-item:nth-child(3) input');
  assert.match(get('.lot-select-dialog').textContent, /已选 1 \/ 4 个分标，共 3 个包/);
  await click('.lot-select-dialog footer button');
  await click('#bv261-submit-btn');
  assert.equal(posted('/tasks')[0].lot_name, '材料3');
  assert.equal(posted('/tasks')[0].lots, undefined);
  assert.equal(posted('/tasks')[0].lot_id, undefined);
});

test('缺少摘要则重新核实，支持重试且不下发空名称', async t => {
  const { click, get, posted, list } = await mount(t, {
    rows: [], summary: { first_lot: null, lot_count: 1 }, failLots: true,
  });
  await click('.bv260-btn--dl');
  assert.match(get('.lot-select-status').textContent, /加载失败/);
  await click('.lot-select-status button');
  assert.equal(list('/api/notices/199/lots').length, 2);
  assert.equal(get('.bvp-portal-toast').textContent, NO_LOTS);
  assert.equal(posted('/tasks').length, 0);
});

test('旧助手多选下载阻断并提供升级，不能向旧助手发送首标或空分标', async t => {
  const { click, get, posted } = await mount(t, { version: '1.1.1' });
  await click('.bv260-btn--dl');
  await click('.lot-select-dialog footer button');
  assert.match(get('.download-precheck').textContent, /已选 4 个分标，共 8 个包/);
  assert.equal(get('.download-check [role="alert"]').textContent, UPGRADE_DOWNLOAD);
  assert.match(get('.download-check').textContent, /下载新版助手/);
  assert.ok(get('#bv261-submit-btn').disabled);
  await click('#bv261-submit-btn');
  assert.equal(posted('/tasks').length, 0);
});

test('仅一个旧单标就绪时提示缺三标，直接打开所选整组下载并且只建一条任务', async t => {
  const { click, get, posted } = await mount(t, { tasks: [singles[0]] });
  await click('.bv260-btn--bid');
  assert.match(get('.lot-select-dialog').textContent, /选择要合并送标的分标/);
  await click('.lot-select-dialog footer button');
  assert.match(get('.bvp-portal-toast').textContent, /还有 3 个尚未下载/);
  assert.equal(posted('/workbench/send-bid').length, 0);
  await click('#bv261-submit-btn');
  assert.equal(posted('/tasks').length, 1);
  assert.deepEqual(posted('/tasks')[0].lots, lots);
  assert.equal(posted('/tasks')[0].lot_name, undefined);
});

test('四条单标齐全时旧助手禁发，新助手一次传齐全部来源、分标和原包', async t => {
  const { click, appStatus, posted, get } = await mount(t, { route: 'home', tasks: singles, version: '1.1.1' });
  const submit = async () => { await click('[data-bvh="bid"]'); await click('.lot-select-dialog footer button'); };
  await submit();
  assert.equal(get('.bvp-portal-toast').textContent, UPGRADE_BID);
  assert.equal(posted('/workbench/send-bid').length, 0);
  appStatus.version = '1.1.2';
  await submit();
  const sends = posted('/workbench/send-bid');
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].source_task_ids, ['D1', 'D2', 'D3', 'D4']);
  assert.deepEqual(sends[0].lots, lots);
  assert.equal(sends[0].archive_ids.length, 8);
});

for (const [route, download, bid, detail] of [
  ['home', '[data-bvh="download"]', '[data-bvh="bid"]', '[data-bvh="detail"]'],
  ['notices', '.bv260-btn--dl', '.bv260-btn--bid', '.bv260-btn--detail'],
]) {
  test(route + ' 获取截止时禁用下载和投标，不拉取分标或弹窗，仍可查看详情', async t => {
    const { get, click, list } = await mount(t, { route, summary: { ended: true } });
    for (const selector of [download, bid]) {
      assert.equal(get(selector).disabled, true);
      assert.match(get(selector).title, /获取文件已截止/);
      await click(selector);
      assert.equal(list('/api/notices/199/lots').length, 0);
      assert.equal(list('/signing/check').length, 0);
      assert.equal(get('.lot-select-dialog, .download-precheck'), null);
    }
    assert.equal(get(detail).disabled, false);
    await click(detail);
    assert.ok(get('#btn-back-notices'));
  });

  test(route + ' 获取中下载和投标均可正常进入选标', async t => {
    const { get, click } = await mount(t, { route, summary: { ended: false } });
    for (const selector of [download, bid]) {
      assert.equal(get(selector).disabled, false);
      await click(selector);
      assert.ok(get('.lot-select-dialog'));
      await click('.lot-select-dialog header button');
    }
  });
}

test('公告已过获取截止时间，已下载页仍能用本机原包发起送标', async t => {
  const task = { ...singles[0], notice_type_name: '招标公告', ended: true, bid_doc_sell_end: '2020-01-01 17:00' };
  const { get, click, posted } = await mount(t, { route: 'download_extract', tasks: [task] });
  assert.equal(get('.bv260-btn--bid').disabled, false);
  await click('.bv260-btn--bid');
  const sends = posted('/workbench/send-bid');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].local_task_id, task.task_id);
  assert.deepEqual(sends[0].archive_ids, task.archives.map(a => a.archive_id));
  assert.equal(get('.lot-select-dialog, .download-precheck'), null);
});

test('下载记录展示联合结果，单击去投标带齐同一条记录下 8 个原包', async t => {
  const { click, get, posted } = await mount(t, { route: 'download_extract', tasks: [joint] });
  const row = get('[data-local-task-id="all"]');
  assert.match(row.textContent, /4 个分标 · 8 个原包/);
  assert.match(row.textContent, /16 份/);
  await click('.bv260-btn--bid');
  const [send] = posted('/workbench/send-bid');
  assert.deepEqual(send.source_task_ids, ['all']);
  assert.deepEqual(send.archive_ids, joint.archives.map(a => a.archive_id));
});

for (const start of [
  { status: 'submitted', reused: true, reuse_reason: 'already_submitted' },
  { status: 'submitted', reused: undefined },
  { status: 'uploading', reused: true, reuse_reason: 'in_progress' },
]) {
  test('重复送标立即提示、重浮和重新高亮 ' + (start.reuse_reason || '旧助手'), async t => {
    const { get, click, window } = await mount(t, { rows: [raw[0]], tasks: [singles[0]], start });
    const getCard = () => get('[data-send-bid-job="job"]');
    const timeouts = [];
    const original = window.setTimeout.bind(window);
    t.mock.method(window, 'setTimeout', (fn, ms, ...args) => {
      if (ms === 1800) timeouts.push(fn);
      return original(fn, ms, ...args);
    });
    await click('.bv260-btn--bid');
    const first = getCard();
    assert.ok(first);
    if (start.status === 'submitted') {
      assert.equal(get('.bvp-portal-toast').textContent, '该项目已在工作台标书撰写列表中，无需重复提交，可点右下角「去查看」直达');
      assert.match(first.textContent, /✓ 已在标书撰写列表（无需重复提交）/);
      assert.equal(first.dataset.targetPath, '/projects/project/tender');
      assert.equal(get('[data-send-bid-view]').textContent, '去查看 →');
    } else {
      assert.equal(get('.bvp-portal-toast').textContent, '该项目正在后台送标中，无需重复点击');
      assert.match(first.textContent, /正在后台送标/);
    }
    const highlighted = first.style.boxShadow;
    assert.ok(highlighted);
    await act(async () => timeouts.at(-1)());
    assert.notEqual(first.style.boxShadow, highlighted);
    await click('[aria-label="关闭送标提示"]');
    assert.ok(!getCard());
    await click('.bv260-btn--bid');
    const second = getCard();
    assert.equal(second.style.boxShadow, highlighted);
    await click('.bv260-btn--bid');
    assert.notEqual(getCard(), second);
    assert.equal(getCard().style.boxShadow, highlighted);
    assert.equal(document.querySelectorAll('[data-send-bid-job]').length, 1);
  });
}

test('空清单或空名称在发请求之前拒绝', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('不应发送'); });
  for (const target of [{}, { lots: [] }, { lot_name: ' ' }, { lots: [lots[0], { lot_name: '' }] }]) {
    await assert.rejects(createLocalDownloadTask(target), { code: 'INVALID_LOT' });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('提交前运行助手降级，不能按先前的绿灯下发多选', async t => {
  const { click, get, posted, appStatus } = await mount(t);
  await click('.bv260-btn--dl');
  await click('.lot-select-dialog footer button');
  assert.equal(get('#bv261-submit-btn').disabled, false);
  appStatus.version = '1.1.1';
  await click('#bv261-submit-btn');
  assert.equal(posted('/tasks').length, 0);
  assert.ok(get('#bv261-submit-btn').disabled);
  assert.equal(get('.download-check [role="alert"]').textContent, UPGRADE_DOWNLOAD);
});

test('先后送两个项目，旧卡片重新点击成为最后一条可见卡片，仍保留其他项目', async t => {
  const { click, get, response } = await mount(t, { rows: [raw[0]], tasks: [singles[0]], start: { status: 'submitted' } });
  await click('.bv260-btn--bid');
  response['/workbench/send-bid'].job_id = 'next';
  response['/workbench/send-bid/next'] = { ...response['/workbench/send-bid/job'], job_id: 'next' };
  await click('.bv260-btn--bid');
  const last = () => get('#bvp-send-bid-stack').lastElementChild.dataset.sendBidJob;
  assert.equal(last(), 'next');
  response['/workbench/send-bid'].job_id = 'job';
  await click('.bv260-btn--bid');
  assert.equal(last(), 'job');
  assert.equal(document.querySelectorAll('[data-send-bid-job]').length, 2);
});

test('详情表格内的去投标只发当前分标，不进入勾选弹窗', async t => {
  const { click, get, posted } = await mount(t, { route: 'notice_detail/199', tasks: [joint, ...singles] });
  await click('.bv-pkg-bid-btn');
  assert.ok(!get('.lot-select-dialog'));
  const [send] = posted('/workbench/send-bid');
  assert.equal(send.lot_code, 'D1');
  assert.equal(send.archive_ids.length, 1);
  assert.equal(send.lots, undefined);
});

test('联合送标未登录时保留账号密码双字段与自定义工作站入口', async t => {
  const { click, get, response, posted } = await mount(t, { tasks: [joint] });
  response['/workbench/session'] = { authenticated: false };
  await click('.bv260-btn--bid');
  await click('.lot-select-dialog footer button');
  assert.ok(get('#bvp-login-account'));
  assert.ok(get('#bvp-login-password'));
  assert.equal(document.querySelectorAll('.bvp-handoff input').length, 2);
  assert.match(get('.bvp-handoff').textContent, /使用自定义工作站地址/);
  assert.match(get('.bvp-handoff').textContent, /8 个原包/);
  assert.equal(posted('/workbench/send-bid').length, 0);
});

for (const failedSends of [1, 2]) {
  test('旧地址失败后只重查一次并原样重送所选分标，失败次数 ' + failedSends, async t => {
    const { click, response, get, posted } = await mount(t, { tasks: [joint], failedSends });
    const workbench_url = 'http://192.168.1.3:8000';
    response['/api/workbench/resolve-by-account'] = { workstations: [{ workbench_url, name: '测试工作站' }] };
    response['/workbench/refresh-origin'] = { ...session, workbench_url, switched: true };
    await click('.bv260-btn--bid');
    await click('.lot-select-dialog footer button');
    assert.equal(posted('/api/workbench/resolve-by-account').length, 1);
    assert.deepEqual(posted('/workbench/refresh-origin'), [{ workbench_url }]);
    const sends = posted('/workbench/send-bid');
    assert.equal(sends.length, 2);
    assert.deepEqual(sends[0], sends[1]);
    assert.equal(sends[1].archive_ids.length, 8);
    assert.equal(Boolean(get('[data-send-bid-job]')), failedSends === 1);
    if (failedSends === 2) assert.match(get('.bvp-portal-toast').textContent, /无法连接企业内网工作站/);
  });
}

test('联合下载后补填信用代码登记，等待期间可合并去投标，刷新不重报', async t => {
  const { window, click, get, response, posted } = await mount(t, {
    config: { download_recording_enabled: true },
    helper: { enterprise_name: '示例企业', user_name: '示例操作员', credit_code_masked: '9132******T01B' },
  });
  const path = '/api/portal/download-records';
  response[path] = { ok: true };
  await click('.bv260-btn--dl');
  await click('.lot-select-dialog footer button');
  response['/tasks'].tasks = [{ ...joint, task_id: 'new', total_size: 1400 }];
  await click('#bv261-submit-btn');
  const input = get('input[name="credit_code"]');
  assert.ok(input);
  assert.ok(!get('.bv260-row-ops .bv260-btn--bid').disabled);
  assert.equal(posted(path).length, 0);
  assert.equal(window.sessionStorage.length, 1);
  assert.equal(window.sessionStorage.getItem(window.sessionStorage.key(0)), '["new"]');
  input.value = '91320100MA1TECT01B';
  await click('form.bvp-tools-workbar button[type="submit"]');
  assert.equal(get('input[name="credit_code"]'), null);
  assert.equal(posted(path).length, 1);
  assert.equal(posted(path)[0].event_id, 'dl-new');
  assert.equal(posted(path)[0].downloaded_packages.length, 8);
  assert.equal(posted(path)[0].section_name, '材料1、材料2、材料3、材料4');
  await click('#bv260-refresh-local-btn');
  assert.equal(posted(path).length, 1);
  assert.equal(window.sessionStorage.length, 0);
  await click('.bv260-row-ops .bv260-btn--bid');
  assert.equal(posted('/workbench/send-bid')[0].archive_ids.length, 8);
});
