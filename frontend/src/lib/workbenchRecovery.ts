import { resolveWorkstationByAccount, ResolveWorkstationError } from '../api/portal';
import { fetchHelperWorkbenchSession, helperRefreshOrigin, LocalBridgeError } from '../api/ukey';
import type { WorkstationCandidate } from '../types/api';
import { normalizeWorkbenchOrigin, type WorkbenchSession } from './workbenchSession';

export const NETWORK_TIP = '无法连接企业内网工作站。若刚重启工作站或路由器，请约 1 分钟后重试，或检查公司办公网连接。';

export function isWorkbenchUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, status, http_status } = error as { code?: string; status?: number; http_status?: number };
  return code === 'WORKBENCH_UNREACHABLE' || code === 'WORKBENCH_TIMEOUT' || status === 504 || http_status === 504;
}

export interface RecoveryLogin {
  username: string;
  companyName?: string;
  requireCompany?: boolean;
  candidates?: WorkstationCandidate[];
  updatedOrigin?: string;
}

type Recovery =
  | { session: WorkbenchSession; companyName?: string }
  | { message: string; login?: RecoveryLogin };

// 仅保留手动补填的企业名，随账号、工作站或登录态变化清除。
let companyHint: { key: string; name: string } | undefined;

function accountKey(session: WorkbenchSession) {
  return JSON.stringify([session.user?.username, String(session.user?.id ?? ''), normalizeWorkbenchOrigin(session.workbench_url)]);
}

export function sameWorkbenchSession(a: WorkbenchSession | null, b: WorkbenchSession): boolean {
  return Boolean(a?.authenticated && b.authenticated && a.user?.username && accountKey(a) === accountKey(b));
}

export function rememberLoginCompany(session?: WorkbenchSession, name?: string): void {
  companyHint = session && name ? { key: accountKey(session), name } : undefined;
}

export function checkLoginCompany(session: WorkbenchSession | null): void {
  if (!session?.authenticated || companyHint?.key !== accountKey(session)) companyHint = undefined;
}

export async function recoverWorkbenchOrigin(session: WorkbenchSession, isCurrent: () => boolean): Promise<Recovery> {
  const username = session.user?.username;
  const oldOrigin = normalizeWorkbenchOrigin(session.workbench_url);
  const stop = { message: NETWORK_TIP };
  if (!session.authenticated || !username || !oldOrigin || !isCurrent()) return stop;
  const companyName = companyHint?.key === accountKey(session) ? companyHint.name : undefined;
  try {
    const resolved = await resolveWorkstationByAccount(username, companyName, AbortSignal.timeout(9000));
    const candidates = new Map<string, WorkstationCandidate>();
    for (const station of resolved.workstations) {
      const url = normalizeWorkbenchOrigin(station.workbench_url);
      if (url && url !== oldOrigin) candidates.set(url, { name: station.name, workbench_url: url });
    }
    if (!isCurrent() || !candidates.size) return stop;
    if (candidates.size > 1) {
      return {
        message: '找到多台工作站，请确认要连接的工作站后登录。',
        login: { username, companyName, candidates: [...candidates.values()] },
      };
    }
    const [origin] = candidates.keys();
    // 查址期间可能从其他标签页切换账号。切址前再次对照助手，避免跨账号操作。
    const current = await fetchHelperWorkbenchSession();
    if (!isCurrent() || !sameWorkbenchSession(current, session)) return stop;
    const result = await helperRefreshOrigin(origin);
    if ('revoked' in result) {
      return {
        message: '工作站地址已更新，请重新登录',
        login: { username, companyName, updatedOrigin: result.workbench_url },
      };
    }
    if (!result.switched || !sameWorkbenchSession(result, { ...session, workbench_url: origin })) return stop;
    return { session: result, companyName };
  } catch (err) {
    if (err instanceof ResolveWorkstationError && err.status === 409 && err.code === 'ACCOUNT_AMBIGUOUS') {
      return { message: '该账号在多家企业重名，请填写所在企业全称后登录。', login: { username, requireCompany: true } };
    }
    if (err instanceof LocalBridgeError && err.code === 'WORKSTATION_USER_MISMATCH') {
      return { message: '新地址工作站账号与当前登录账号不一致，请确认工作站后重新登录。' };
    }
    if (err instanceof LocalBridgeError && err.status === 401) {
      return { message: '工作台登录状态已变化，请确认当前账号后重试。' };
    }
    return stop;
  }
}
