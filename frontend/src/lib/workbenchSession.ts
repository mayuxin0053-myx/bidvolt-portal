import { saveWorkbenchUrl } from '../api/ukey';
import type { WorkbenchHandoffResponse } from '../types/api';

export type Handoff = WorkbenchHandoffResponse['handoff'];
export interface WorkbenchSession {
  loggedIn: boolean;
  account: string;
  workstationUrl: string;
  loggedInAt: string;
}

const sessionKey = 'bidvolt_portal_workbench_session_v1';
const PORTAL_SIGNED_OUT_KEY = 'bidvolt_portal_signed_out_v1';
let memorySignedOut: boolean | undefined;

export function isPortalSignedOut(): boolean {
  if (memorySignedOut !== undefined) return memorySignedOut;
  try {
    return window.localStorage.getItem(PORTAL_SIGNED_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setPortalSignedOut(signedOut: boolean): void {
  try {
    if (signedOut) window.localStorage.setItem(PORTAL_SIGNED_OUT_KEY, '1');
    else window.localStorage.removeItem(PORTAL_SIGNED_OUT_KEY);
    memorySignedOut = undefined;
  } catch {
    memorySignedOut = signedOut;
  }
}

// 浏览器禁用本地存储时，仍允许当前页面完成交接。
let memorySession: WorkbenchSession | null | undefined;

export function normalizeWorkbenchUrl(value: string): string {
  const input = value.trim();
  if (!/^https?:\/\/[^\s/\\?#]/i.test(input) || /[\s\\]/.test(input)) return '';
  try {
    const url = new URL(input);
    return url.username || url.password ? '' : url.href;
  } catch {
    return '';
  }
}

export function getWorkbenchSession(): WorkbenchSession | null {
  if (memorySession !== undefined) return memorySession;
  try {
    const stored = JSON.parse(window.localStorage.getItem(sessionKey) || 'null');
    if (stored?.loggedIn !== true || typeof stored.account !== 'string' || !stored.account.trim()
      || typeof stored.loggedInAt !== 'string' || typeof stored.workstationUrl !== 'string') return null;
    const workstationUrl = normalizeWorkbenchUrl(stored.workstationUrl);
    if (!workstationUrl) return null;
    return { loggedIn: true, account: stored.account, workstationUrl, loggedInAt: stored.loggedInAt };
  } catch {
    return null;
  }
}

export function isWorkbenchLoggedIn(): boolean {
  return getWorkbenchSession()?.loggedIn === true;
}

export function saveWorkbenchLogin({ account, workstationUrl }: Pick<WorkbenchSession, 'account' | 'workstationUrl'>) {
  const url = normalizeWorkbenchUrl(workstationUrl);
  if (!url || !account.trim()) throw new Error('请检查账号和工作站地址');
  const session = {
    loggedIn: true,
    account: account.trim(),
    workstationUrl: url,
    loggedInAt: new Date().toISOString(),
  };
  saveWorkbenchUrl(url);
  try {
    window.localStorage.setItem(sessionKey, JSON.stringify(session));
    memorySession = undefined;
  } catch {
    memorySession = session;
  }
  setPortalSignedOut(false);
  return session;
}

export function clearWorkbenchLogin() {
  try {
    window.localStorage.removeItem(sessionKey);
    memorySession = undefined;
  } catch {
    memorySession = null;
  }
}

export const logoutWorkbench = clearWorkbenchLogin;

export function signOutPortalSession(): void {
  clearWorkbenchLogin();
  setPortalSignedOut(true);
}

export function buildWorkstationHandoffUrl(baseUrl: string, handoff: Handoff): string {
  // 仅合并后端生成的交接参数，工作站来源、路径和锚点由本机配置决定。
  const target = new URL(normalizeWorkbenchUrl(baseUrl));
  const params = new URL(handoff.handoff_url).searchParams;
  params.forEach((value, key) => {
    if (!/^(password|pwd|passwd)$/i.test(key)) target.searchParams.set(key, value);
  });
  return target.href;
}

export function openWorkstationUrl(url: string): boolean {
  const target = normalizeWorkbenchUrl(url);
  if (!target) return false;
  return Boolean(window.open(target, '_blank', 'noopener,noreferrer'));
}
