import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const sessionPath = fileURLToPath(new URL('../src/lib/workbenchSession.ts', import.meta.url));
const portalName = 'bidvolt_portal_window';
afterEach(() => { delete globalThis.window; });

for (const initialName of ['', 'bidvolt_workbench_window']) {
  test(`官网顶层窗口加载时将窗口名 "${initialName}" 设为 "${portalName}"`, async () => {
    globalThis.window = { name: initialName };
    window.top = window;
    await runnerImport(sessionPath);
    assert.equal(window.name, portalName);
  });
}

test('官网顶层窗口名正确时不重复写入', async () => {
  let writes = 0;
  globalThis.window = {
    get name() { return portalName; },
    set name(value) { writes++; },
  };
  window.top = window;
  await runnerImport(sessionPath);
  assert.equal(writes, 0);
});

test('官网嵌入 iframe 时保留原窗口名', async () => {
  globalThis.window = { name: 'embedded', top: {} };
  await runnerImport(sessionPath);
  assert.equal(window.name, 'embedded');
});

test('读取 window.top 抛出异常时仍能加载官网并保留原窗口名', async () => {
  globalThis.window = {
    name: 'restricted',
    get top() { throw new Error('Access denied'); },
  };
  await runnerImport(sessionPath);
  assert.equal(window.name, 'restricted');
});
