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
  LocalDownloadTask,
  LocalTasksListResponse,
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

export function getSavedWorkbenchUrl(fallback = 'http://127.0.0.1:8000'): string {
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
  const base = getSavedBidbotBridgeUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/status`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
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

export async function createLocalDownloadTask(
  payload: CreateLocalTaskPayload,
  timeoutMs = 4000,
): Promise<LocalDownloadTask> {
  const base = getSavedBidbotBridgeUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/tasks`, {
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
        data.error || `下发本机下载任务失败 (HTTP ${resp.status})`,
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
  const base = getSavedBidbotBridgeUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/tasks`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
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
  const base = getSavedBidbotBridgeUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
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
  const base = getSavedBidbotBridgeUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/open-folder`, {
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
        data.error || `打开本地文件夹失败 (HTTP ${resp.status})`,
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
  const base = getSavedBidbotBridgeUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/extract-local`, {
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
        data.error || `本地解压压缩包失败 (HTTP ${resp.status})`,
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
  const base = getSavedBidbotBridgeUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/open-settings`, {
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
  } catch {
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

export async function probeLocalUKey(endpoint: string, timeoutMs = 4000): Promise<UKeyProbeResult> {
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

    if (String(data.code) === '0') {
      const certs = Array.isArray(data.result) ? data.result : [];
      if (certs.length > 0) {
        const cert = certs[0];
        const subject = cert.SubjectName || '';
        const cn = subject ? subject.split(',')[0].trim() : '国网 UKey 数字证书';
        const notBefore = cert.NotBefore || '';
        const notAfter = cert.NotAfter || '';
        const detail = notAfter ? `UKey 已就绪（${cn}，有效期至 ${notAfter}）` : `UKey 已就绪（${cn}）`;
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
        certSubject: '',
        certNotBefore: '',
        certNotAfter: '',
        message: '已连接本机 UTCDaemon，但未读取到电子钥匙证书（请插入国网 UKey）',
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
      message: `UKey 不可用：${data.errormsg || `错误码 ${data.code ?? '未知'}`}`,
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
        ? '本机 UTCDaemon 检测超时，请确认优泰中间件与弈举下载助手已启动'
        : '未检测到本机 UTCDaemon 服务（127.0.0.1:58902），请确认已安装国网 UKey 中间件及下载助手',
      checkedAt,
      endpoint: target,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
