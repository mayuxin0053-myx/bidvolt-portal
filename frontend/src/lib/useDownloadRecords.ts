import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchPortalSession } from '../api/portal';
import { downloadSummary, matchesCreditCode, sendDownload, terminal } from '../api/storage';
import { fetchPortalCreditCodeResult, supportsPortalCreditCode } from '../api/ukey';
import type { BidbotBridgeStatus, LocalDownloadTask } from '../types/api';

const DEFAULT_HELPER_RETRY_DELAYS_MS = [1500, 3000];

export interface DownloadRecordsOptions {
  helperRetryDelaysMs?: number[];
}

function ownerOf(helper: BidbotBridgeStatus) {
  return JSON.stringify([
    (helper.enterprise_name || '').trim(),
    (helper.user_name || '').trim(),
    (helper.credit_code_masked || '').trim().toUpperCase(),
  ]);
}

// 刷新同一标签页时仅恢复本企业待登记的任务编号，绝不持久化完整信用代码或下载详情。
async function pendingKey(owner: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(owner));
  return 'bv.pendingDownloads.' + Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

function readPending(key: string): string[] {
  try {
    const ids = JSON.parse(window.sessionStorage.getItem(key) || '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** 只跟踪本标签页新建/重下的任务。助手历史列表可能属于其他企业，不能按当前身份批量补报。 */
export function useDownloadRecords(
  enabled: boolean,
  helper: BidbotBridgeStatus,
  tasks: LocalDownloadTask[],
  options?: DownloadRecordsOptions,
) {
  const [owners, setOwners] = useState(new Map<string, string>());
  const [identity, setIdentity] = useState<{ owner: string; key: string; code: string }>();
  const [errors, setErrors] = useState(new Set<string>());
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const [trackEpoch, setTrackEpoch] = useState(0);
  const [manualRetryEpoch, setManualRetryEpoch] = useState(0);
  const sending = useRef(new Set<string>());
  const helperRef = useRef(helper);
  helperRef.current = helper;
  const retryDelaysRef = useRef(options?.helperRetryDelaysMs ?? DEFAULT_HELPER_RETRY_DELAYS_MS);
  retryDelaysRef.current = options?.helperRetryDelaysMs ?? DEFAULT_HELPER_RETRY_DELAYS_MS;
  const owner = ownerOf(helper);
  const available = enabled && helper.reachable && helper.configured;
  const prevAvailable = useRef(available);
  useEffect(() => {
    if (available && !prevAvailable.current) {
      setConnectionEpoch(n => n + 1);
    }
    prevAvailable.current = available;
  }, [available]);
  const canReadHelperCode = available && supportsPortalCreditCode(helper);
  const [storage, setStorage] = useState<{ owner: string; key: string }>();
  useEffect(() => {
    if (!available) return;
    let active = true;
    void pendingKey(owner).catch(() => '').then(key => {
      if (!active) return;
      const ids = key ? readPending(key) : [];
      if (ids.length) setOwners(prev => new Map([...prev, ...ids.map(id => [id, owner] as const)]));
      setStorage({ owner, key });
    });
    return () => { active = false; };
  }, [available, owner]);

  useEffect(() => {
    if (!storage?.key) return;
    const ids = [...owners].filter(([, creator]) => creator === storage.owner).map(([id]) => id);
    try {
      if (ids.length) window.sessionStorage.setItem(storage.key, JSON.stringify(ids));
      else window.sessionStorage.removeItem(storage.key);
    } catch {
      // 隐私浏览或配额不足时仍可在内存中完成当前页登记。
    }
  }, [owners, storage]);

  const pending = useMemo(() => {
    if (!available || storage?.owner !== owner) return [];
    return tasks.filter(t => owners.get(t.task_id) === owner && terminal(t));
  }, [available, storage, owner, tasks, owners]);
  const pendingIdsKey = useMemo(
    () => pending.map(t => t.task_id).sort().join(','),
    [pending],
  );
  const probeKey = `${owner}|${canReadHelperCode ? '1' : '0'}|c${connectionEpoch}|t${trackEpoch}|p${pendingIdsKey}|r${manualRetryEpoch}`;
  const code = identity?.owner === owner ? identity.code : '';
  const needsIdentity = pending.length > 0 && !code && identity?.key !== probeKey;

  useEffect(() => {
    if (!needsIdentity) return;
    let active = true;
    let controller: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const snapshot = helperRef.current;
    const retryDelays = retryDelaysRef.current;
    // 优先向 v1.1.3+ 本机助手受控读取完整信用代码（仅驻留内存），未命中时降级到旧版官网登录态匹配。
    const resolveSession = () => fetchPortalSession().then(session => {
      const enterprise = session.authenticated && session.enterprise;
      if (!enterprise || enterprise.status !== 'active') return '';
      const name = enterprise.name.trim();
      if (!name || name !== snapshot.enterprise_name.trim()) return '';
      const normalized = enterprise.credit_code.trim().toUpperCase();
      return matchesCreditCode(normalized, snapshot.credit_code_masked) ? normalized : '';
    }).catch(() => '');

    if (!canReadHelperCode) {
      void resolveSession().then(value => {
        if (active) setIdentity({ owner, key: probeKey, code: value });
      });
    } else {
      const runAttempt = (attempt: number) => {
        if (!active) return;
        controller = new AbortController();
        void fetchPortalCreditCodeResult(snapshot, 2000, controller.signal).then(res => {
          if (!active) return;
          if (res.status === 'ok' && matchesCreditCode(res.credit_code, snapshot.credit_code_masked)) {
            setIdentity({ owner, key: probeKey, code: res.credit_code });
            return;
          }
          void resolveSession().then(sessionCode => {
            if (!active) return;
            if (sessionCode) {
              setIdentity({ owner, key: probeKey, code: sessionCode });
              return;
            }
            // 瞬时超时/网络故障/5xx 允许有界退避重试（默认 1.5s、3s），绝不永久锁死空代码。
            if (res.status === 'transient_error' && attempt < retryDelays.length) {
              const delay = Math.max(0, retryDelays[attempt] ?? 1500);
              retryTimer = setTimeout(() => {
                retryTimer = undefined;
                runAttempt(attempt + 1);
              }, delay);
              return;
            }
            setIdentity({ owner, key: probeKey, code: '' });
          });
        });
      };
      runAttempt(0);
    }

    return () => {
      active = false;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      controller?.abort();
    };
  }, [needsIdentity, owner, probeKey, canReadHelperCode]);

  useEffect(() => {
    if (!code) return;
    for (const task of pending) {
      const id = task.task_id;
      if (sending.current.has(id) || errors.has(id)) continue;
      sending.current.add(id);
      void (async () => {
        try {
          const summary = downloadSummary(task, helper, code);
          if (summary && await sendDownload(summary)) {
            setOwners(prev => {
              const next = new Map(prev);
              next.delete(id);
              return next;
            });
            return;
          }
        } catch {
          // 官网请求失败不改变本机任务状态，也不输出请求、异常或客户字段。
        }
        setErrors(prev => new Set(prev).add(id));
      })().finally(() => sending.current.delete(id));
    }
  }, [pending, code, helper, errors]);

  return {
    track(task: LocalDownloadTask, creator: BidbotBridgeStatus) {
      if (!task.task_id || !/^[a-zA-Z0-9._:-]{1,77}$/.test(task.task_id)) return;
      setOwners(prev => new Map(prev).set(task.task_id, ownerOf(creator)));
      setTrackEpoch(n => n + 1);
    },
    needsCode: pending.length > 0 && !needsIdentity && !code,
    hasError: pending.some(t => errors.has(t.task_id)),
    confirm(value: string) {
      const normalized = value.trim().toUpperCase();
      if (!matchesCreditCode(normalized, helper.credit_code_masked)) return false;
      setIdentity({ owner, key: probeKey, code: normalized });
      return true;
    },
    retry() {
      setErrors(prev => {
        const next = new Set(prev);
        for (const task of pending) next.delete(task.task_id);
        return next;
      });
      if (!code) {
        setManualRetryEpoch(n => n + 1);
      }
    },
  };
}
