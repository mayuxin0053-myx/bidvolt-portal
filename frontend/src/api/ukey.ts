/**
 * 国网优泰 UKey 中间件 (UTCDaemon) 只读安全预检客户端
 *
 * 严格对齐 ukey-client/ukey_login.py:UKeyClient.check_ukey_available():
 * - 默认地址：http://127.0.0.1:58902/UTCDaemon/（可配置以便本机实机或测试 Mock）
 * - 仅调用 GetCertList 读取证书主体与有效期，绝不调用 ChkUKeyPin 消耗锁卡次数！
 */

import type { UKeyProbeResult } from '../types/api';

const UKEY_ENDPOINT_STORAGE_KEY = 'bidvolt_portal_ukey_daemon_url_v1';
const WORKBENCH_URL_STORAGE_KEY = 'bidvolt_portal_workbench_url_v1';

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

export function saveUKeyDaemonUrl(url: string): void {
  try {
    const trimmed = url.trim();
    if (!trimmed) {
      window.localStorage.removeItem(UKEY_ENDPOINT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(UKEY_ENDPOINT_STORAGE_KEY, trimmed);
    }
  } catch {
    // ignore storage errors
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

export function generateBidbotConfigTemplate(opts: {
  serverBaseUrl: string;
  webUsername?: string;
  ecpUsername?: string;
  enterpriseName?: string;
  userName?: string;
  mobile?: string;
  email?: string;
  orgAddr?: string;
  pollIntervalSec?: number;
}): string {
  const esc = (s?: string) => (s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return [
    '# 弈举标书下载助手 (bidbot v1.0.4) 配置文件',
    '# 请保存为 ukey-client/config.toml 后启动桌面客户端，密码与 PIN 建议在客户端界面中填写。',
    '',
    '[server]',
    `base_url = "${esc(opts.serverBaseUrl)}"`,
    `web_username = "${esc(opts.webUsername)}"`,
    'web_password = ""',
    '',
    '[account]',
    `ecp_username = "${esc(opts.ecpUsername)}"`,
    'ecp_password = ""',
    'ukey_pin = ""',
    '',
    '[runtime]',
    `poll_interval_sec = ${Math.max(1, opts.pollIntervalSec || 10)}`,
    'page_click_delay_sec = 1',
    'poll_batch_limit = 20',
    'popup_batch_max = 25',
    'download_dir = "./download"',
    'ecp_headless = false',
    'minimize_to_tray = true',
    '',
    '[settlement]',
    `enterprise_credit_code = "${esc(opts.ecpUsername)}"`,
    `enterprise_name = "${esc(opts.enterpriseName)}"`,
    `user_name = "${esc(opts.userName)}"`,
    `mobile = "${esc(opts.mobile)}"`,
    `org_addr = "${esc(opts.orgAddr)}"`,
    'zip = ""',
    'tel = ""',
    `email = "${esc(opts.email)}"`,
    '',
  ].join('\n');
}
