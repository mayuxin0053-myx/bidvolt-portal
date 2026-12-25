import { saveWorkbenchUrl } from '../api/ukey';
import type { HelperWorkbenchSession, WorkbenchHandoffResponse } from '../types/api';

export type Handoff = WorkbenchHandoffResponse['handoff'];
export type WorkbenchSession = HelperWorkbenchSession;

export const WORKBENCH_WINDOW_NAME = 'bidvolt_workbench_window';
export const PORTAL_WINDOW_NAME = 'bidvolt_portal_window';

export function ensurePortalWindowName(): void {
  try {
    if (typeof window === 'undefined' || ('top' in window && window.top !== window)) return;
    if (window.name !== PORTAL_WINDOW_NAME) window.name = PORTAL_WINDOW_NAME;
  } catch {
    // 窗口属性访问受限时仍允许官网正常加载。
  }
}

ensurePortalWindowName();

const LEGACY_LOCAL_SESSION_KEYS = [
  'bidvolt_portal_workbench_session_v1',
  'bidvolt_portal_workbench_session_v2',
];
const PORTAL_SIGNED_OUT_KEY = 'bidvolt_portal_signed_out_v1';
let memorySignedOut: boolean | undefined;

function purgeLegacyBrowserSessions(): void {
  try {
    for (const k of LEGACY_LOCAL_SESSION_KEYS) {
      window.localStorage.removeItem(k);
      window.sessionStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }
}

purgeLegacyBrowserSessions();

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

export function normalizeWorkbenchOrigin(value: string): string {
  const input = String(value || '').trim();
  if (!input || /[\s\\]/.test(input) || !/^https?:\/\/[^\s/\\?#]+/i.test(input)) return '';
  try {
    const url = new URL(input);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (url.username || url.password) return '';
    if (url.pathname !== '/' && url.pathname !== '') return '';
    if (url.search || url.hash) return '';
    return url.origin;
  } catch {
    return '';
  }
}

export function normalizeWorkbenchUrl(value: string): string {
  const input = String(value || '').trim();
  if (!/^https?:\/\/[^\s/\\?#]/i.test(input) || /[\s\\]/.test(input)) return '';
  try {
    const url = new URL(input);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.username || url.password ? '' : url.href;
  } catch {
    return '';
  }
}

export function rememberWorkbenchOrigin(origin: string): void {
  const norm = normalizeWorkbenchOrigin(origin);
  if (norm) {
    saveWorkbenchUrl(norm);
  }
}

export function buildWorkbenchSsoUrl(
  workbenchOrigin: string,
  ticket: string,
  redirect: string = '/home',
): string {
  const origin = normalizeWorkbenchOrigin(workbenchOrigin);
  if (!origin || !ticket.trim()) return '';
  const safeRedirect = redirect.startsWith('/') ? redirect : '/home';
  return `${origin}/#/sso?ticket=${encodeURIComponent(ticket.trim())}&redirect=${encodeURIComponent(safeRedirect)}`;
}

export function buildWorkbenchFallbackLoginUrl(workbenchOrigin: string, username: string): string {
  const origin = normalizeWorkbenchOrigin(workbenchOrigin);
  if (!origin) return '';
  const cleanUser = username.trim();
  // 对齐博哥 12-21 B1 契约：无助手兜底固定跳 /?username=<账号>（绝不带密码）
  return cleanUser
    ? `${origin}/?username=${encodeURIComponent(cleanUser)}`
    : `${origin}/#/login`;
}

export function buildWorkbenchDirectPathUrl(workbenchOrigin: string, targetPath: string = '/home'): string {
  const origin = normalizeWorkbenchOrigin(workbenchOrigin);
  if (!origin) return '';
  const safePath = targetPath.startsWith('/') ? targetPath : '/home';
  return `${origin}/#${safePath}`;
}

export interface ReservedWorkbenchTab {
  win: Window | null;
  createdBlank: boolean;
}

let workbenchWindowRef: Window | null = null;
let latestReservation: ReservedWorkbenchTab | null = null;

function isWindowOpen(win: Window | null): win is Window {
  if (!win) return false;
  try {
    return !win.closed;
  } catch {
    return false;
  }
}

function isUnnavigatedBlankWindow(win: Window | null): boolean {
  if (!isWindowOpen(win)) return false;
  try {
    return win.location.href === 'about:blank' && win.history.length <= 1;
  } catch {
    return false;
  }
}

export function reserveWorkbenchTab(): ReservedWorkbenchTab {
  if (isWindowOpen(workbenchWindowRef)) {
    const reservation: ReservedWorkbenchTab = {
      win: workbenchWindowRef,
      createdBlank: Boolean(latestReservation?.createdBlank && isUnnavigatedBlankWindow(workbenchWindowRef)),
    };
    latestReservation = reservation;
    return reservation;
  }

  const win = window.open('', WORKBENCH_WINDOW_NAME);
  if (!win) {
    const reservation: ReservedWorkbenchTab = { win: null, createdBlank: false };
    latestReservation = reservation;
    return reservation;
  }
  workbenchWindowRef = win;
  const reservation: ReservedWorkbenchTab = {
    win,
    createdBlank: isUnnavigatedBlankWindow(win),
  };
  latestReservation = reservation;
  return reservation;
}

export function releaseReservedWorkbenchTab(reserved?: ReservedWorkbenchTab | null): void {
  if (!reserved) return;
  if (latestReservation && reserved !== latestReservation) {
    return;
  }
  latestReservation = null;
  if (!reserved.createdBlank || !isUnnavigatedBlankWindow(reserved.win)) return;
  try {
    reserved.win!.close();
    if (workbenchWindowRef === reserved.win) {
      workbenchWindowRef = null;
    }
  } catch {
    // ignore close errors
  }
}

export function releasePendingBlankWorkbenchTab(): void {
  if (!latestReservation) return;
  releaseReservedWorkbenchTab(latestReservation);
}

export function openWorkbenchTab(
  url: string,
  reserved?: ReservedWorkbenchTab | null,
): boolean {
  const target = normalizeWorkbenchUrl(url);
  if (!target) {
    releaseReservedWorkbenchTab(reserved);
    return false;
  }

  latestReservation = null;
  const existing = isWindowOpen(reserved?.win ?? null)
    ? reserved!.win
    : isWindowOpen(workbenchWindowRef)
      ? workbenchWindowRef
      : null;

  if (existing) {
    workbenchWindowRef = existing;
    try {
      existing.location.href = target;
      try {
        existing.focus();
      } catch {
        // ignore focus restriction
      }
      return true;
    } catch {
      // fallback below
    }
  }

  // 严禁使用 '_blank' 与 noopener/noreferrer，确保所有入口复用同一工作台标签页。
  const opened = window.open(target, WORKBENCH_WINDOW_NAME);
  if (opened) {
    workbenchWindowRef = opened;
    try {
      opened.focus();
    } catch {
      // ignore focus restriction
    }
    return true;
  }
  return false;
}

export const openWorkstationUrl = openWorkbenchTab;
