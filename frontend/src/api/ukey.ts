/**
 * 国网优泰 UKey 中间件 (UTCDaemon) 只读安全预检客户端
 * + 本机 bidbot 桌面端环回桥接客户端（127.0.0.1:58910）
 *
 * 严格遵循安全红线：
 * - UTCDaemon 仅调用 GetCertList 读取证书主体与有效期，绝不调用 ChkUKeyPin 消耗锁卡次数；
 * - 网页端不收集、不存储、不导出国网 ECP 密码与 UKey PIN 码，所有配置统一在 bidbot 桌面端完成；
 * - GET http://127.0.0.1:58910/status 仅接收脱敏状态，POST /open-settings 仅唤起桌面端配置窗。
 */

import type {
  BidbotBridgeStatus,
  CreateLocalTaskPayload,
  DownloadLot,
  HelperLoginResponse,
  HelperWorkbenchSession,
  LocalDownloadTask,
  LocalTasksListResponse,
  SendBidJob,
  UKeyProbeResult,
} from '../types/api';

export class LocalBridgeError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 0, code = '') {
    super(message);
    this.name = 'LocalBridgeError';
    this.status = status;
    this.code = code;
  }
}

const UKEY_ENDPOINT_STORAGE_KEY = 'bidvolt_portal_ukey_daemon_url_v1';
const WORKBENCH_URL_STORAGE_KEY = 'bidvolt_portal_workbench_url_v1';
const BIDBOT_BRIDGE_STORAGE_KEY = 'bidvolt_portal_bidbot_bridge_url_v1';

const DEFAULT_BIDBOT_BRIDGE_URL = 'http://127.0.0.1:58910';

// 与 ukey-client/workbench_bridge.py 的 DEFAULT_TRUSTED_PORTAL_ORIGINS 保持一致。
const TRUSTED_PORTAL_ORIGINS = new Set([
  'https://www.yijutoubiao.com',
  'https://yijutoubiao.com',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:5174',
  'http://localhost:5174',
  'http://127.0.0.1:8080',
  'http://localhost:8080',
]);

function localPortalBridge(): string {
  if (!TRUSTED_PORTAL_ORIGINS.has(window.location.origin)) return '';
  const base = getSavedBidbotBridgeUrl();
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) return '';
  return base.replace('://localhost:', '://127.0.0.1:');
}

function bridgeBlockedMessage(): string {
  return TRUSTED_PORTAL_ORIGINS.has(window.location.origin)
    ? '本机助手地址无效，请检查地址后重新检测。'
    : '当前页面来源不在受信任官网白名单中，请从正式官网打开后重新检测。';
}

// 所有官网 → 助手请求都在发送前检查来源和目标。Origin、Host 与预检由浏览器生成。
function fetchBridge(path: string, init: RequestInit, expectedBase?: string): Promise<Response> {
  const base = localPortalBridge();
  if (!base) throw new LocalBridgeError(bridgeBlockedMessage(), 0, 'BRIDGE_BLOCKED');
  if (expectedBase && base !== expectedBase) {
    throw new LocalBridgeError('本机助手地址已变化，请重新检测。', 0, 'BRIDGE_CHANGED');
  }
  const headers = new Headers(init.headers);
  headers.set('X-BidVolt-Bridge', '1');
  return fetch(`${base}${path}`, { ...init, headers, credentials: 'omit', cache: 'no-store', redirect: 'error' });
}

// 与 ukey-client/ukey_login.py:351 保持一致的默认 proID
const DEFAULT_PRO_ID =
  'zRr1CJD5JHv8h0WhHsCOjyRDCy1fZb91dm9CoC2Iedea3RBqO+duK6sEhWboKIIZoLYaBdqEiVRqDMfNvHP51bd+z9LWUakNMp4+mkyI1o+EL8dsGZafl+wOYGNPMgy94Q/LxhXIIPceKzwCi/LU+cWPCnIQ6tPgGVBQNWnCiM8=';

export function getSavedUKeyDaemonUrl(fallback = 'http://127.0.0.1:58902/UTCDaemon/'): string {
  try {
    return window.localStorage.getItem(UKEY_ENDPOINT_STORAGE_KEY) || fallback;
  } catch {
    return fallback;
  }
}

export function getSavedBidbotBridgeUrl(fallback = DEFAULT_BIDBOT_BRIDGE_URL): string {
  try {
    const raw = window.localStorage.getItem(BIDBOT_BRIDGE_STORAGE_KEY);
    return (raw || fallback).trim().replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

export function getSavedWorkbenchUrl(fallback = ''): string {
  try {
    return window.localStorage.getItem(WORKBENCH_URL_STORAGE_KEY) || fallback;
  } catch {
    return fallback;
  }
}

export function saveWorkbenchUrl(url: string): void {
  try {
    const trimmed = url.trim();
    if (!trimmed) {
      window.localStorage.removeItem(WORKBENCH_URL_STORAGE_KEY);
    } else {
      window.localStorage.setItem(WORKBENCH_URL_STORAGE_KEY, trimmed);
    }
  } catch {
    // ignore storage errors
  }
}

export function createOfflineBidbotStatus(): BidbotBridgeStatus {
  return {
    reachable: false,
    running: false,
    version: '',
    configured: false,
    local_ready: false,
    enterprise_name: '',
    user_name: '',
    display_name: '',
    credit_code_masked: '',
    download_dir: '',
    default_download_dir: '',
    active_task_count: 0,
    completed_task_count: 0,
  };
}

export async function fetchBidbotStatus(timeoutMs = 1800): Promise<BidbotBridgeStatus> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/status', { signal: controller.signal });
    if (!resp.ok) {
      return createOfflineBidbotStatus();
    }
    const data = (await resp.json()) as Partial<BidbotBridgeStatus> & { ok?: boolean };
    if (!data || !data.ok) {
      return createOfflineBidbotStatus();
    }
    const configured = Boolean(data.configured);
    return {
      reachable: true,
      running: Boolean(data.running ?? true),
      version: String(data.version || ''),
      capabilities: data.capabilities,
      configured,
      local_ready: Boolean(data.local_ready ?? configured),
      enterprise_name: String(data.enterprise_name || ''),
      user_name: String(data.user_name || ''),
      display_name: String(data.display_name || data.enterprise_name || data.user_name || ''),
      credit_code_masked: String(data.credit_code_masked || ''),
      download_dir: String(data.download_dir || ''),
      default_download_dir: String(data.default_download_dir || ''),
      active_task_count: Number(data.active_task_count || 0),
      completed_task_count: Number(data.completed_task_count || 0),
    };
  } catch {
    return createOfflineBidbotStatus();
  } finally {
    window.clearTimeout(timer);
  }
}

/** 只在本机企业下拉打开时读取，不并入全站状态、存储或上报。 */
export async function fetchSettlementMobile(identity: BidbotBridgeStatus, signal: AbortSignal): Promise<string> {
  const base = localPortalBridge();
  if (!base) return '暂不可用';
  if (isNewerVersion(identity.version, '1.0.5') ||
      (window.location.hostname === 'localhost' && identity.version === '1.0.5')) return '请升级投标助手';
  try {
    const response = await fetchBridge('/status?contact=1', { signal }, base);
    if (!response.ok) return '暂不可用';
    const current = await response.json();
    if (!current?.ok || !current.running || !current.configured ||
        current.enterprise_name !== identity.enterprise_name || current.user_name !== identity.user_name ||
        current.credit_code_masked !== identity.credit_code_masked) return '暂不可用';
    return typeof current.settlement_mobile === 'string' ? current.settlement_mobile.trim() || '未填写' : '暂不可用';
  } catch {
    return '暂不可用';
  }
}

const USCC_ALPHABET = '0123456789ABCDEFGHJKLMNPQRTUWXY';

function isValidMatchedCreditCode(code: string, mask: string): boolean {
  if (!/^[1-9ANY][0-9]{7}[0-9A-Z]{10}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const digit = USCC_ALPHABET.indexOf(code[i]);
    if (digit < 0) return false;
    sum += digit * (3 ** i % 31);
  }
  if (USCC_ALPHABET[(31 - (sum % 31)) % 31] !== code[17]) return false;
  const masked = String(mask || '').trim().toUpperCase();
  if (!masked) return false;
  if (masked === code) return true;
  const parts = /^([0-9A-Z]*)[*•…]+([0-9A-Z]*)$/.exec(masked);
  return Boolean(parts && code.startsWith(parts[1]) && code.endsWith(parts[2]));
}

/** 助手是否支持 v1.1.3+ 受控信用代码读取接口（不阻断 v1.1.2 正常下载与送标）。 */
export function supportsPortalCreditCode(helper: BidbotBridgeStatus): boolean {
  if (!helper.reachable || helper.running === false || !helper.configured) return false;
  if (helper.capabilities?.portal_credit_code === false) return false;
  if (helper.capabilities?.portal_credit_code === true) return true;
  const version = String(helper.version || '').trim();
  return /^v?\d+\.\d+\.\d+$/i.test(version) && !isNewerVersion(version, '1.1.3');
}

export type PortalCreditCodeResult =
  | { status: 'ok'; credit_code: string }
  | { status: 'empty' }
  | { status: 'transient_error' };

/**
 * 仅向支持 v1.1.3+ 的本机助手受控读取完整 18 位统一社会信用代码，并区分确定性空值与可恢复瞬时故障。
 * 返回值仅驻留内存用于终态下载登记，严禁写入 localStorage / sessionStorage 或输出日志。
 */
export async function fetchPortalCreditCodeResult(
  identity: BidbotBridgeStatus,
  timeoutMs = 2000,
  signal?: AbortSignal,
): Promise<PortalCreditCodeResult> {
  const base = localPortalBridge();
  if (!base || !supportsPortalCreditCode(identity)) return { status: 'empty' };
  const expectedEnterprise = String(identity.enterprise_name || '').trim();
  const expectedUser = String(identity.user_name || '').trim();
  const expectedMask = String(identity.credit_code_masked || '').trim().toUpperCase();
  if (!expectedEnterprise || !expectedMask) return { status: 'empty' };
  if (signal?.aborted) return { status: 'transient_error' };

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/portal/credit-code', { signal: controller.signal }, base);
    if (base !== localPortalBridge()) return { status: 'empty' };
    if (resp.status >= 500) return { status: 'transient_error' };
    if (!resp.ok) return { status: 'empty' };
    const data = (await resp.json()) as {
      ok?: boolean;
      configured?: boolean;
      enterprise_name?: string;
      user_name?: string;
      credit_code_masked?: string;
      credit_code?: string | null;
    };
    if (
      !data?.ok
      || !data.configured
      || typeof data.credit_code !== 'string'
      || String(data.enterprise_name || '').trim() !== expectedEnterprise
      || String(data.user_name || '').trim() !== expectedUser
      || String(data.credit_code_masked || '').trim().toUpperCase() !== expectedMask
    ) {
      return { status: 'empty' };
    }
    const normalized = data.credit_code.trim().toUpperCase();
    return isValidMatchedCreditCode(normalized, expectedMask)
      ? { status: 'ok', credit_code: normalized }
      : { status: 'empty' };
  } catch (err) {
    if (err instanceof LocalBridgeError) return { status: 'empty' };
    return { status: 'transient_error' };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 仅向支持 v1.1.3+ 的本机助手受控读取完整 18 位统一社会信用代码。
 * 返回值仅驻留内存用于终态下载登记，严禁写入 localStorage / sessionStorage 或输出日志。
 */
export async function fetchPortalCreditCode(
  identity: BidbotBridgeStatus,
  timeoutMs = 2000,
  signal?: AbortSignal,
): Promise<string | null> {
  const res = await fetchPortalCreditCodeResult(identity, timeoutMs, signal);
  return res.status === 'ok' ? res.credit_code : null;
}

const signingStates = ['ready', 'missingKey', 'certificateError', 'unknown', 'starting', 'notFound', 'restricted', 'failed', 'timeout', 'offline'] as const;
export type SigningCheck = {
  state: typeof signingStates[number] | 'pending' | 'unsupported' | 'blocked';
  message: string;
  helper: BidbotBridgeStatus;
};

export async function checkSigningClient(
  allowStart = false,
  refreshHelper = fetchBidbotStatus,
): Promise<SigningCheck> {
  const base = localPortalBridge();
  if (!base) return { helper: createOfflineBidbotStatus(), state: 'blocked', message: bridgeBlockedMessage() };
  const helper = await refreshHelper();
  // 只信任助手的状态枚举。助手离线、版本过旧时，不从网页直接读取证书。
  if (!helper.reachable || !helper.running) return { helper, state: 'pending', message: '' };
  if (!/^\d+\.\d+\.\d+$/.test(helper.version) || isNewerVersion(helper.version, '1.0.7')) {
    return { helper, state: 'unsupported', message: '当前助手版本不支持签章检测，请升级投标助手后重新检测。' };
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetchBridge(allowStart ? '/signing/ensure' : '/signing/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: controller.signal,
    }, base);
    if (response.ok && base === localPortalBridge()) {
      const data = await response.json();
      if (data?.ok === true && signingStates.includes(data.state) && typeof data.message === 'string') {
        if (data.state === 'unknown') {
          if (data.clientResponded === true && !isNewerVersion(helper.version, '1.0.9')) {
            return { helper, state: 'certificateError', message: data.message || '' };
          }
          if (isNewerVersion(helper.version, '1.0.9')) {
            return { helper, state: 'unknown', message: '当前助手无法区分未读取到电子钥匙和签章服务异常。请检查客户端和电子钥匙，或升级至最新版投标助手。' };
          }
          return { helper, state: 'unknown', message: data.message || '无法识别签章服务响应。请检查优泰 Office 签章客户端后重新检测。' };
        }
        return { helper, state: data.state, message: data.message };
      }
    }
  } catch (err) {
    if (err instanceof LocalBridgeError) return { helper, state: 'unknown', message: err.message };
    if (controller.signal.aborted) return { helper, state: 'timeout', message: '等待签章服务响应超时，无法确认电子钥匙状态。请检查优泰客户端后重新检测。' };
  } finally {
    window.clearTimeout(timer);
  }
  return { helper, state: 'unknown', message: '暂时无法确认签章服务状态，请检查优泰客户端后重新检测。' };
}

// 旧版助手的历史失败记录可能包含本机绝对路径或堆栈，只在显示时转换。
export function localFailure(text: string | undefined, fallback: string): string {
  if (!text) return fallback;
  const retry = '请在「助手设置」中选择可写文件夹，保存后重试。';
  if (/WinError\s*448/i.test(text)) return `Windows 阻止访问不受信任的装入点（448）。${retry}`;
  if (/open_folder_failed/i.test(text)) return '无法打开目录，请升级投标助手并检查保存路径或资源管理器后重试。';
  if (/Traceback|\[(?:WinError|Errno)|[a-z]:[\\/]|^[a-z_]+$/i.test(text)) return fallback;
  return text;
}

/**
 * 单分标兼容旧版助手；跨分标仅向支持 v1.1.2 的助手提交非空 lots。
 * 每项带分标名、编号及可用的标包信息。进度和原包仍归属于同一条本机任务。
 */
export async function createLocalDownloadTask(
  payload: CreateLocalTaskPayload,
  timeoutMs = 4000,
): Promise<LocalDownloadTask> {
  const lots = payload.lots ?? [payload];
  if (!lots.length || lots.some(lot => !lot.lot_name?.trim())) {
    throw new LocalBridgeError('请选择有效的分标后再下载', 400, 'INVALID_LOT');
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      task?: LocalDownloadTask;
      code?: string;
      error?: string;
    };
    if (!resp.ok || !data.ok || !data.task) {
      throw new LocalBridgeError(
        localFailure(data.error, '请检查助手设置中的保存路径后重试。'),
        resp.status,
        data.code || '',
      );
    }
    return data.task;
  } catch (err) {
    if (err instanceof LocalBridgeError) throw err;
    throw new LocalBridgeError(
      '未连接到本机投标助手（127.0.0.1:58910），请确认助手已启动',
      0,
      'OFFLINE',
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchLocalDownloadTasks(timeoutMs = 2500): Promise<LocalTasksListResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/tasks', { signal: controller.signal });
    if (!resp.ok) {
      return { ok: false, download_dir: '', default_download_dir: '', tasks: [] };
    }
    const data = (await resp.json()) as Partial<LocalTasksListResponse>;
    return {
      ok: Boolean(data.ok),
      download_dir: String(data.download_dir || ''),
      default_download_dir: String(data.default_download_dir || ''),
      tasks: Array.isArray(data.tasks) ? data.tasks : [],
    };
  } catch {
    return { ok: false, download_dir: '', default_download_dir: '', tasks: [] };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchLocalDownloadTask(
  taskId: string,
  timeoutMs = 2500,
): Promise<LocalDownloadTask | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge(`/tasks/${encodeURIComponent(taskId)}`, { signal: controller.signal });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { ok?: boolean; task?: LocalDownloadTask };
    return data.ok && data.task ? data.task : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function openLocalFolder(
  params: { task_id?: string; open_root?: boolean },
  timeoutMs = 3000,
): Promise<{ ok: boolean; path: string }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/open-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      path?: string;
      error?: string;
    };
    if (!resp.ok || !data.ok) {
      throw new LocalBridgeError(
        localFailure(data.error, '请检查助手设置中的保存路径和资源管理器后重试。'),
        resp.status,
      );
    }
    return { ok: true, path: String(data.path || '') };
  } catch (err) {
    if (err instanceof LocalBridgeError) throw err;
    throw new LocalBridgeError('未连接到本机投标助手，无法打开本地文件夹', 0, 'OFFLINE');
  } finally {
    window.clearTimeout(timer);
  }
}

export function isNewerVersion(currentVersion: string, latestVersion: string): boolean {
  const cur = String(currentVersion || '').trim();
  const lat = String(latestVersion || '').trim();
  if (!cur || !lat || cur === lat) return false;
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('.')
      .map((p) => Number.parseInt(p, 10) || 0);
  const a = parse(cur);
  const b = parse(lat);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (vb > va) return true;
    if (vb < va) return false;
  }
  return false;
}

export async function extractLocalArchiveViaBidbot(
  file: File,
  timeoutMs = 120000,
): Promise<LocalDownloadTask> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/extract-local', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name || '本地压缩包.zip'),
      },
      body: file,
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      task?: LocalDownloadTask;
      error?: string;
    };
    if (!resp.ok || !data.ok || !data.task) {
      throw new LocalBridgeError(
        localFailure(data.error, '请检查压缩包和助手设置中的保存路径后重试。'),
        resp.status,
      );
    }
    return data.task;
  } catch (err) {
    if (err instanceof LocalBridgeError) throw err;
    throw new LocalBridgeError(
      '未连接到本机投标助手（127.0.0.1:58910），请先启动投标助手后再解压本地压缩包',
      0,
      'OFFLINE',
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export function triggerBidbotProtocolWake(): void {
  try {
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.src = 'bidbot://settings';
    document.body.appendChild(iframe);
    window.setTimeout(() => {
      iframe.remove();
    }, 1500);
  } catch {
    // ignore protocol errors
  }
}

export async function openBidbotSettings(
  timeoutMs = 2200,
): Promise<{ ok: boolean; viaProtocol?: boolean }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/open-settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ok?: boolean; opened?: boolean };
      if (data?.ok) {
        return { ok: true };
      }
    }
  } catch (err) {
    if (err instanceof LocalBridgeError) return { ok: false };
    // fallback to bidbot:// protocol below
  } finally {
    window.clearTimeout(timer);
  }

  triggerBidbotProtocolWake();
  return { ok: false, viaProtocol: true };
}

function randomHexToken(bytes = 16): string {
  const arr = new Uint8Array(bytes);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) {
      arr[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function nowTimeText(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function probeLocalUKey(endpoint: string, timeoutMs = 4000): Promise<UKeyProbeResult & { keyMissing?: boolean }> {
  const target = (endpoint || 'http://127.0.0.1:58902/UTCDaemon/').trim();
  const checkedAt = nowTimeText();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({
        function: 'GetCertList',
        value: { proID: DEFAULT_PRO_ID },
        token: randomHexToken(16),
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      return {
        daemonReachable: true,
        ukeyDetected: false,
        certSubject: '',
        certNotBefore: '',
        certNotAfter: '',
        message: `UTCDaemon 返回 HTTP ${resp.status}`,
        checkedAt,
        endpoint: target,
      };
    }

    const rawText = (await resp.text()).replace(/^\uFEFF/, '');
    const data = JSON.parse(rawText) as {
      code?: string;
      errormsg?: string;
      result?: Array<{ SubjectName?: string; NotBefore?: string; NotAfter?: string }>;
    };

    if (String(data.code) === '0' && Array.isArray(data.result)) {
      const certs = data.result;
      const cert = certs.find(item => !!item?.SubjectName);
      if (cert) {
        const subject = cert.SubjectName || '';
        const cn = subject ? subject.split(',')[0].trim() : '国网数字证书';
        const notBefore = cert.NotBefore || '';
        const notAfter = cert.NotAfter || '';
        const detail = notAfter ? `电子钥匙已就绪（${cn}，有效期至 ${notAfter}）` : `电子钥匙已就绪（${cn}）`;
        return {
          daemonReachable: true,
          ukeyDetected: true,
          certSubject: subject || cn,
          certNotBefore: notBefore,
          certNotAfter: notAfter,
          message: detail,
          checkedAt,
          endpoint: target,
        };
      }
      return {
        daemonReachable: true,
        ukeyDetected: false,
        keyMissing: certs.length === 0,
        certSubject: '',
        certNotBefore: '',
        certNotAfter: '',
        message: '未读取到数字证书，请插入国网电子钥匙',
        checkedAt,
        endpoint: target,
      };
    }

    return {
      daemonReachable: true,
      ukeyDetected: false,
      certSubject: '',
      certNotBefore: '',
      certNotAfter: '',
      message: `电子钥匙不可用：${data.errormsg || `错误码 ${data.code ?? '未知'}`}`,
      checkedAt,
      endpoint: target,
    };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      daemonReachable: false,
      ukeyDetected: false,
      certSubject: '',
      certNotBefore: '',
      certNotAfter: '',
      message: isAbort
        ? '本机检测超时，请确认优泰中间件与弈举投标助手已启动'
        : '未检测到本机证书服务，请确认已安装优泰中间件及弈举投标助手',
      checkedAt,
      endpoint: target,
    };
  } finally {
    window.clearTimeout(timer);
  }
}

// ── 本机助手工作台会话与后台静默送标回环接口（全部带 X-BidVolt-Bridge: 1, credentials: 'omit', cache: 'no-store'） ──

export async function fetchHelperWorkbenchSession(
  timeoutMs = 2000,
): Promise<HelperWorkbenchSession | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/workbench/session', { signal: controller.signal });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Partial<HelperWorkbenchSession>;
    return {
      authenticated: Boolean(data.authenticated),
      workbench_url: String(data.workbench_url || ''),
      user: data.user && typeof data.user.username === 'string' ? data.user : null,
      must_change_password: Boolean(data.must_change_password),
      expires_at: data.expires_at ? String(data.expires_at) : null,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function helperWorkbenchLogin(
  payload: { workbench_url: string; username: string; password: string },
  timeoutMs = 15000,
): Promise<HelperLoginResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/workbench/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as Partial<HelperLoginResponse> & {
      code?: string;
      message?: string;
      error?: string;
    };
    if (!resp.ok) {
      throw new LocalBridgeError(
        data.message || data.error || '工作台登录失败，请检查账号密码或网络连接',
        resp.status,
        data.code || 'LOGIN_FAILED',
      );
    }
    return {
      authenticated: Boolean(data.authenticated ?? true),
      workbench_url: String(data.workbench_url || payload.workbench_url),
      user: data.user && typeof data.user.username === 'string' ? data.user : { username: payload.username },
      must_change_password: Boolean(data.must_change_password),
      expires_at: data.expires_at ? String(data.expires_at) : null,
      sso_ticket: String(data.sso_ticket || ''),
      ticket_expires_in: Number(data.ticket_expires_in || 30),
    };
  } catch (err) {
    if (err instanceof LocalBridgeError) throw err;
    throw new LocalBridgeError(
      '无法连接本机弈举投标助手，请确认助手已启动',
      0,
      'OFFLINE',
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export async function helperWorkbenchLogout(timeoutMs = 4000): Promise<{ authenticated: boolean }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/workbench/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    });
    if (!resp.ok) return { authenticated: false };
    const data = (await resp.json().catch(() => ({}))) as { authenticated?: boolean };
    return { authenticated: Boolean(data.authenticated) };
  } catch {
    return { authenticated: false };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function helperRefreshOrigin(workbenchUrl: string): Promise<
  (HelperWorkbenchSession & { switched: boolean }) | { revoked: true; workbench_url: string }
> {
  const resp = await fetchBridge('/workbench/refresh-origin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workbench_url: workbenchUrl }),
    signal: AbortSignal.timeout(9000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    // 仅接受助手已提交的 401 换址结果，过期请求不能覆盖后来登录的地址。
    if (resp.status === 401 && data.code === 'SESSION_REVOKED' && data.workbench_url === workbenchUrl) {
      return { revoked: true, workbench_url: workbenchUrl };
    }
    throw new LocalBridgeError(data.message || '未能更新工作站地址', resp.status, data.code);
  }
  return {
    switched: data.switched === true,
    authenticated: data.authenticated === true,
    workbench_url: String(data.workbench_url || ''),
    user: data.user ? { id: data.user.id, username: data.user.username } : null,
    must_change_password: Boolean(data.must_change_password),
    expires_at: data.expires_at || null,
  };
}

// 要等到助手直连工作站的超时（补票 10 秒、建项 15 秒）后才能收到可恢复的 504。
export async function helperRequestSsoTicket(
  timeoutMs = 13000,
): Promise<{ sso_ticket: string; ticket_expires_in: number; workbench_url?: string }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/workbench/sso-ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      sso_ticket?: string;
      ticket_expires_in?: number;
      workbench_url?: string;
      code?: string;
      message?: string;
    };
    if (!resp.ok || !data.sso_ticket) {
      throw new LocalBridgeError(
        data.message || '获取工作台免登门票失败',
        resp.status,
        data.code || 'SSO_TICKET_FAILED',
      );
    }
    return {
      sso_ticket: data.sso_ticket,
      ticket_expires_in: Number(data.ticket_expires_in || 30),
      workbench_url: data.workbench_url,
    };
  } catch (err) {
    if (err instanceof LocalBridgeError) throw err;
    throw new LocalBridgeError('无法连接本机弈举投标助手', 0, 'OFFLINE');
  } finally {
    window.clearTimeout(timer);
  }
}

interface SendBidStart {
  job_id: string;
  status: string;
  reused?: boolean;
  reuse_reason?: 'already_submitted' | 'in_progress';
}

/**
 * 联合送标将同公告、完整覆盖 lots 的 source_task_ids 与 archive_ids 一次提交。
 * 重用现有任务时，助手返回 reused 和 reuse_reason，旧助手仅返回 job_id 与 status。
 */
export async function helperStartSendBid(
  payload: {
    notice_id?: string;
    lot_code?: string;
    lot_name?: string;
    notice_title?: string;
    project_code?: string;
    package_name?: string;
    local_task_id: string;
    archive_ids?: string[];
    source_task_ids?: string[];
    lots?: DownloadLot[];
  },
  timeoutMs = 20000,
): Promise<SendBidStart> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge('/workbench/send-bid', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      job_id?: string;
      status?: string;
      reused?: boolean;
      reuse_reason?: SendBidStart['reuse_reason'];
      code?: string;
      message?: string;
      error?: string;
    };
    if (!resp.ok || !data.job_id) {
      throw new LocalBridgeError(
        data.message || data.error || '发起静默送标失败',
        resp.status,
        data.code || 'SEND_BID_FAILED',
      );
    }
    return {
      job_id: data.job_id,
      status: String(data.status || 'queued'),
      reused: data.reused,
      reuse_reason: data.reuse_reason,
    };
  } catch (err) {
    if (err instanceof LocalBridgeError) throw err;
    throw new LocalBridgeError('未连接到本机弈举投标助手，请确认助手已启动', 0, 'OFFLINE');
  } finally {
    window.clearTimeout(timer);
  }
}

export async function helperGetSendBidJob(
  jobId: string,
  timeoutMs = 5000,
): Promise<SendBidJob> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchBridge(`/workbench/send-bid/${encodeURIComponent(jobId)}`, { signal: controller.signal });
    const data = (await resp.json().catch(() => ({}))) as SendBidJob & {
      code?: string;
      message?: string;
    };
    if (!resp.ok) {
      throw new LocalBridgeError(
        data.message || '查询送标进度失败',
        resp.status,
        data.code || 'JOB_NOT_FOUND',
      );
    }
    return data;
  } catch (err) {
    if (err instanceof LocalBridgeError) throw err;
    throw new LocalBridgeError('查询送标进度超时', 0, 'OFFLINE');
  } finally {
    window.clearTimeout(timer);
  }
}
