import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { runnerImport } from 'vite';

// 在内存中挂载真实详情页，不启动开发服务器，也不请求门户或本机助手。
const pagePath = fileURLToPath(new URL('../src/pages/NoticeDetailPage.tsx', import.meta.url));
const { module: { NoticeDetailPage } } = await runnerImport(pagePath);
const notice = { notice_id: 9001, project_code: 'TEST', project_name: '测试项目', ended: false };
const file = { name: 'notice.pdf', path: 'notice.pdf', size: 1024 };

async function mountPage(t, config, files = [file]) {
  const window = new Window();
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

  const responses = {
    '/api/portal/notices/9001': { notice },
    '/api/notices/9001/files': { files },
    '/api/notices/9001/requirements': { requirements: [] },
    '/api/notices/9001/lots': { lots: [] },
  };
  t.mock.method(globalThis, 'fetch', async url => Response.json(responses[url]));
  const open = t.mock.method(window, 'open', () => null);
  const onOpenPreview = t.mock.fn();
  const onOpenDownloadModal = t.mock.fn();
  const onChooseDownloadLots = t.mock.fn();
  await act(async () => {
    root.render(createElement(NoticeDetailPage, {
      noticeId: notice.notice_id, config, onOpenPreview, onOpenDownloadModal, onChooseDownloadLots,
    }));
  });
  assert.ok(document.querySelector('.bv-files-toolbar-right .bv-files-search #fileSearchInput'));
  return { document, open, onOpenPreview, onOpenDownloadModal, onChooseDownloadLots };
}

for (const [label, config] of [
  ['配置未加载', null],
  ['旧后端缺少字段', {}],
  ['关闭打包', { allow_public_notice_download_all: false }],
  ['非布尔值', { allow_public_notice_download_all: 'true' }],
]) {
  test(label + '时不渲染打包按钮，保留单文件操作和国网文件包', async t => {
    const { document, open, onOpenPreview, onOpenDownloadModal, onChooseDownloadLots } = await mountPage(t, config);
    assert.ok(!document.getElementById('btn-download-all'));
    const row = document.querySelector('#bv-public-file-list .bv-file-row');
    row.querySelector('button').click();
    assert.match(onOpenPreview.mock.calls[0].arguments[0].rawUrl, /^\/notices\/file\/raw\?/);
    assert.equal(row.querySelector('a.bv-file-act-btn').getAttribute('href'),
      '/notices/file/download?notice_id=9001&path=notice.pdf&name=notice.pdf');
    document.getElementById('btn-ecp-pkg-dl').click();
    assert.equal(onOpenDownloadModal.mock.callCount(), 0);
    assert.equal(onChooseDownloadLots.mock.calls[0].arguments[0].notice_id, 9001);
    assert.deepEqual(onChooseDownloadLots.mock.calls[0].arguments[1], []);
    assert.equal(open.mock.callCount(), 0);
  });
}

test('明确开启打包时在新标签页打开当前公告的打包地址', async t => {
  const { document, open } = await mountPage(t, { allow_public_notice_download_all: true });
  const button = document.getElementById('btn-download-all');
  assert.equal(button.textContent, '打包下载全部');
  assert.equal(button.disabled, false);
  button.click();
  assert.deepEqual(open.mock.calls.map(call => call.arguments), [
    ['/api/notices/9001/files/download_all', '_blank', 'noopener,noreferrer'],
  ]);
});

test('开启打包但没有公开附件时仍禁用按钮', async t => {
  const { document, open } = await mountPage(t, { allow_public_notice_download_all: true }, []);
  const button = document.getElementById('btn-download-all');
  assert.equal(button.disabled, true);
  button.click();
  assert.equal(open.mock.callCount(), 0);
});
