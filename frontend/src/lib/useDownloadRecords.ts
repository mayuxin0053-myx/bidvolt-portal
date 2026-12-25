import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchPortalSession } from '../api/portal';
import { downloadSummary, matchesCreditCode, sendDownload, terminal } from '../api/storage';
import type { BidbotBridgeStatus, LocalDownloadTask } from '../types/api';

function ownerOf(helper: BidbotBridgeStatus) {
  return JSON.stringify([helper.enterprise_name, helper.user_name, helper.credit_code_masked]);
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
export function useDownloadRecords(enabled: boolean, helper: BidbotBridgeStatus, tasks: LocalDownloadTask[]) {
  const [owners, setOwners] = useState(new Map<string, string>());
  const [identity, setIdentity] = useState<{ owner: string; code: string }>();
  const [errors, setErrors] = useState(new Set<string>());
  const sending = useRef(new Set<string>());
  const owner = ownerOf(helper);
  const available = enabled && helper.reachable && helper.configured;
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
  const needsIdentity = pending.length > 0 && identity?.owner !== owner;
  const code = identity?.owner === owner ? identity.code : '';

  useEffect(() => {
    if (!needsIdentity) return;
    let active = true;
    // 仅在已登录官网、企业全称一致且代码与助手掩码匹配时自动使用。工作台登录态单独管理。
    void fetchPortalSession().then(session => {
      const enterprise = session.authenticated && session.enterprise;
      if (!enterprise || enterprise.status !== 'active') return '';
      const name = enterprise.name.trim();
      if (!name || name !== helper.enterprise_name.trim()) return '';
      const normalized = enterprise.credit_code.trim().toUpperCase();
      return matchesCreditCode(normalized, helper.credit_code_masked) ? normalized : '';
    }).catch(() => '').then(value => {
      if (active) setIdentity({ owner, code: value });
    });
    return () => { active = false; };
  }, [needsIdentity, owner, helper.enterprise_name, helper.credit_code_masked]);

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
    },
    needsCode: pending.length > 0 && !needsIdentity && !code,
    hasError: pending.some(t => errors.has(t.task_id)),
    confirm(value: string) {
      const normalized = value.trim().toUpperCase();
      if (!matchesCreditCode(normalized, helper.credit_code_masked)) return false;
      setIdentity({ owner, code: normalized });
      return true;
    },
    retry() {
      setErrors(prev => {
        const next = new Set(prev);
        for (const task of pending) next.delete(task.task_id);
        return next;
      });
    },
  };
}
