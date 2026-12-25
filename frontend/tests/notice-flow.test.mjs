import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { runnerImport } from 'vite';

// 使用非北京时间的浏览器环境。只替换静态资源和网络请求，挂载真实 App。
process.env.TZ = 'UTC';
const { module: { App } } = await runnerImport(fileURLToPath(new URL('../src/App.tsx', import.meta.url)), {
  plugins: [{
    name: 'notice-test-assets', enforce: 'pre',
    resolveId(id) { if (/\.(css|svg)$/.test(id)) return '\0asset'; },
    load(id) { if (id === '\0asset') return 'export default "data:,"'; },
  }],
});

const notice = (id, overrides = {}) => ({
  notice_id: id, project_code: 'TEST-' + id, project_name: '工程' + id, notice_type_name: '招标公告',
  ended: false, bid_doc_sell_end: '2026-12-26 17:00', open_bid_time: '2026-12-26 20:03', ...overrides,
});
const first = { page: '1', per_page: '3', status: 'ongoing', notice_type: '招标公告' };
const second = { page: '1', per_page: '6', status: 'ongoing' };

async function mount(t, route, list = () => [notice(1)]) {
  const window = new Window({ url: 'https://portal.test/#' + route });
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
  t.mock.method(Date, 'now', () => Date.parse('2026-12-25T10:00:00Z'));
  const queries = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url, window.location.href);
    if (pathname === '/api/portal/notices') {
      const query = Object.fromEntries(searchParams);
      queries.push(query);
      return Response.json({
        items: list(query), total: 41, total_pages: 3, notice_types: ['招标公告', '采购公告'],
      });
    }
    if (pathname === '/api/portal/stats') return Response.json({ notice_count: 8765 });
    if (pathname === '/api/portal/notices/1') return Response.json({ notice: notice(1) });
    return Response.json({ files: [], requirements: [], lots: [] });
  });
  await act(async () => root.render(createElement(App)));
  const get = selector => document.querySelector(selector);
  const click = selector => act(async () => get(selector).click());
  const change = (selector, value) => act(async () => {
    const el = get(selector);
    const input = el.tagName === 'INPUT';
    if (input) Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new window.Event(input ? 'input' : 'change', { bubbles: true }));
  });
  const texts = selector => [...document.querySelectorAll(selector)].map(el => el.textContent);
  return { window, get, click, change, texts, queries };
}

test('首页直取三条进行中招标，统计使用全库总数，按北京时间倒计时', async t => {
  const { get, queries, texts } = await mount(t, 'home', () => [
    notice(1), notice(2, { open_bid_time: '2026-12-25 18:00' }), notice(3, { open_bid_time: '' }),
  ]);
  assert.deepEqual(queries, [first]);
  assert.match(get('.bvp-home-heading button').textContent, /共 8765 条/);
  assert.deepEqual(texts('[data-count]'), ['距开标 1 天 2 小时 3 分', '已开标', '开标时间待定']);
});

test('招标不足时只补进行中公告，按公告 ID 去重并限制三条', async t => {
  const { queries, texts } = await mount(t, 'home', q => q.notice_type ? [notice(1)] :
    [notice(2), notice(1), notice(3), notice(4)].map(n => ({ ...n, notice_type_name: '采购公告' })));
  assert.deepEqual(queries, [first, second]);
  assert.deepEqual(texts('.bvp-home-card h3'), ['工程1', '工程2', '工程3']);
});

test('全部进行中不足三条才补默认列表，区分获取已截止与已开标', async t => {
  const active = notice(1);
  const { get, queries, texts } = await mount(t, 'home', q => q.status ? [active] : [
    active, notice(2, { ended: true }), notice(3, { ended: true, open_bid_time: '2026-12-25 17:59' }),
  ]);
  assert.deepEqual(queries, [first, second, { page: '1', per_page: '6' }]);
  assert.deepEqual(texts('[data-count]'), ['距开标 1 天 2 小时 3 分', '获取已截止', '已开标']);
  assert.match(get('.bvp-home-heading button').textContent, /共 8765 条/);
});

const filters = { q: '服务 & A+#', notice_type: '招标公告', purchase_type: '物资', status: 'ongoing', page: '2' };
const filteredRoute = 'notices?' + new URLSearchParams(filters);
const next = '#loadMore button:last-child';

for (const back of ['页内返回', '浏览器后退']) {
  test(back + '保留五项查询、页码和请求参数，编辑不增加历史记录', async t => {
    const { window, get, click, change, queries } = await mount(t, 'notices');
    const length = window.history.length;
    await change('#bv-filter-keyword', filters.q);
    await change('#bv-filter-notice-type', filters.notice_type);
    await change('#bv-filter-purchase-type', filters.purchase_type);
    await change('#bv-filter-status', filters.status);
    await click(next);
    assert.equal(window.history.length, length);
    assert.equal(window.location.hash, '#' + filteredRoute);
    assert.equal(get('.b196-dates small').textContent, '剩余 1 天');
    await click('.bv260-btn--detail');
    assert.equal(window.location.hash, '#notice_detail/1');
    assert.ok(get('#btn-back-notices'));
    if (back === '页内返回') await click('#btn-back-notices');
    else await act(async () => {
      const changed = new Promise(resolve => window.addEventListener('hashchange', resolve, { once: true }));
      window.history.back();
      await changed;
    });
    assert.equal(window.location.hash, '#' + filteredRoute);
    assert.equal(get('#bv-filter-keyword').value, filters.q);
    assert.equal(get('#bv-filter-notice-type').value, filters.notice_type);
    assert.equal(get('#bv-filter-purchase-type').value, filters.purchase_type);
    assert.equal(get('#bv-filter-status').value, filters.status);
    assert.match(get('#loadMore').textContent, /2 \/ 3/);
    const { q, ...rest } = filters;
    assert.deepEqual(queries.at(-1), { ...rest, keyword: q, per_page: '20' });
  });
}

test('带筛选直达，编辑、提交查询回第一页，重置、清空和顶栏导航清除 hash 参数', async t => {
  const { window, get, click, change, queries } = await mount(t, filteredRoute);
  assert.equal(queries[0].page, '2');
  assert.equal(get('#bv-filter-keyword').value, filters.q);
  for (const [field, value] of [
    ['notice-type', '采购公告'], ['purchase-type', '服务'], ['status', 'ended'], ['keyword', '变电站'],
  ]) {
    await change('#bv-filter-' + field, value);
    assert.equal(queries.at(-1).page, '1');
    assert.doesNotMatch(window.location.hash, /page=/);
    await click(next);
  }
  await click('#searchBtn');
  assert.equal(queries.at(-1).page, '1');
  assert.doesNotMatch(window.location.hash, /page=/);
  for (const selector of ['#resetBtn', '.bvp-tools-active button', '[data-nav="notices"]']) {
    await change('#bv-filter-keyword', '线缆');
    await click(next);
    await click(selector);
    assert.equal(window.location.hash, '#notices');
    assert.deepEqual(queries.at(-1), { page: '1', per_page: '20' });
  }
});

test('首页搜索、热搜与查看全部均从第一页开始，不继承大厅旧条件', async t => {
  const { window, click, change, get, queries } = await mount(t, filteredRoute);
  await click('[data-nav="home"]');
  await change('.bvp-home-search input', filters.q);
  await click('.bvp-home-search button');
  assert.deepEqual(queries.at(-1), { keyword: filters.q, page: '1', per_page: '20' });
  await click('[data-nav="home"]');
  const hot = get('[data-bvh="hot"]').textContent;
  await click('[data-bvh="hot"]');
  assert.deepEqual(queries.at(-1), { keyword: hot, page: '1', per_page: '20' });
  await click('[data-nav="home"]');
  await click('.bvp-home-heading button');
  assert.equal(window.location.hash, '#notices');
  assert.deepEqual(queries.at(-1), { page: '1', per_page: '20' });
});

test('购买弹窗默认和 Mini 隐藏方案与标题，Pro 展开，切换和重开同步表单', async t => {
  const { window, get, click } = await mount(t, 'product');
  window.BVBoxAssets = { hotline: '123456', miniFront: 'data:,', proFront: 'data:,' };
  // happy-dom 不提供 3D 展示器使用的 Path2D，购买弹窗直接用原始脚本。
  globalThis.Path2D = class {};
  t.after(() => { delete globalThis.Path2D; });
  await import('../src/lib/prototypeViewer.js');
  function check(model, plan = 'api') {
    const plans = get('dialog[open] .bvx-plans');
    const form = plans.closest('form');
    assert.equal(form.elements.model.value, model);
    assert.equal(plans.style.display, model === 'pro' ? '' : 'none');
    assert.equal(plans.querySelector('fieldset').disabled, model !== 'pro');
    assert.match(plans.querySelector('legend').textContent, /Pro 模型部署方案/);
    assert.equal(plans.querySelectorAll('label').length, 2);
    assert.equal(form.elements.plan.value, plan);
  }
  await click('[data-buy="both"]');
  check('both');
  await click('input[value="pro"]');
  await click('input[value="local"]');
  check('pro', 'local');
  await click('input[value="mini"]');
  check('mini');
  await click('input[value="pro"]');
  check('pro');
  await click('input[value="both"]');
  check('both');
  await click('.bvx-close');
  await click('[data-buy="mini"]');
  check('mini');
  await click('.bvx-close');
  await click('[data-device="pro"] .bvp-plan button:last-child');
  await click('[data-buy="pro"]');
  check('pro', 'local');
  await click('.bvx-close');
  window.BVBuyModal.open();
  check('both');
  window.BVBuyModal.close();
});
