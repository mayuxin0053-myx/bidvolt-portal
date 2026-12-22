/**
 * 弈举官网可选外部数据存储同步客户端（通过环境变量 VITE_STORAGE_API_BASE 按需启用）
 *
 * 安全红线：
 * - 未配置 VITE_STORAGE_API_BASE 时静默跳过，不向不存在的接口发请求
 * - 仅同步脱敏后的助手版本与企业/用户标识（绝不包含密码、UKey PIN、Cookie、结算手机号）
 * - 下载记录同步失败绝不阻塞本机下载与解压主流程，仅记录轻量控制台告警
 */

import type { BidbotBridgeStatus, LocalDownloadTask } from '../types/api';

const STORAGE_API_BASE = (import.meta.env.VITE_STORAGE_API_BASE || '').trim().replace(/\/+$/, '');

export interface DownloadSyncTaskInput extends LocalDownloadTask {
  lot_id?: number | string | null;
  batch_all_lots?: boolean | null;
}

export interface SyncDownloadOptions {
  sourceTrigger?: string;
  force?: boolean;
}

const lastSyncedSignatures = new Map<string, string>();

function buildTaskSignature(
  task: DownloadSyncTaskInput,
  status: BidbotBridgeStatus,
): string {
  return [
    task.task_id,
    task.notice_id ?? '',
    task.lot_id ?? '',
    task.status,
    task.stage,
    task.message,
    task.error_msg,
    task.file_count,
    task.total_size,
    task.total_size_text,
    task.started_at,
    task.completed_at,
    task.output_dir,
    status.version,
    status.enterprise_name,
    status.user_name,
    status.credit_code_masked,
  ].join('|');
}

export async function syncDownloadRecordsToStorage(
  tasks: DownloadSyncTaskInput[],
  bidbotStatus: BidbotBridgeStatus,
  options: SyncDownloadOptions = {},
): Promise<boolean> {
  if (!STORAGE_API_BASE) return true;
  if (!Array.isArray(tasks) || tasks.length === 0) return true;

  const { sourceTrigger = 'sync_task_list', force = false } = options;
  const toSend: DownloadSyncTaskInput[] = [];
  const nextSignatures = new Map<string, string>();

  for (const task of tasks) {
    if (!task || !task.task_id) continue;
    const sig = buildTaskSignature(task, bidbotStatus);
    nextSignatures.set(task.task_id, sig);
    if (force || lastSyncedSignatures.get(task.task_id) !== sig) {
      toSend.push(task);
    }
  }

  if (toSend.length === 0) return true;

  const payload = {
    source_trigger: sourceTrigger,
    client_version: bidbotStatus.version || '',
    enterprise_name: bidbotStatus.enterprise_name || '',
    user_name: bidbotStatus.user_name || '',
    display_name: bidbotStatus.display_name || '',
    credit_code_masked: bidbotStatus.credit_code_masked || '',
    tasks: toSend.map((t) => ({
      task_id: t.task_id,
      notice_id: t.notice_id ?? '',
      project_code: t.project_code || '',
      notice_title: t.notice_title || '',
      lot_id: t.lot_id ?? '',
      lot_code: t.lot_code || '',
      lot_name: t.lot_name || '',
      package_name: t.package_name || '',
      packages: Array.isArray(t.packages) ? t.packages : [],
      expected_package_count: Number(t.expected_package_count || 0),
      batch_all_lots: typeof t.batch_all_lots === 'boolean' ? t.batch_all_lots : null,
      status: t.status || 'pending',
      stage: t.stage || '',
      message: t.message || '',
      error_msg: t.error_msg || '',
      file_count: Number(t.file_count || 0),
      total_size: Number(t.total_size || 0),
      total_size_text: t.total_size_text || '',
      download_dir: t.download_dir || '',
      output_dir: t.output_dir || '',
      files: Array.isArray(t.files) ? t.files : [],
      created_at: t.created_at || '',
      started_at: t.started_at || '',
      completed_at: t.completed_at || '',
    })),
  };

  try {
    const resp = await fetch(`${STORAGE_API_BASE}/download-records/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      credentials: 'omit',
    });
    if (!resp.ok) {
      console.warn('[storage-sync] download-records sync returned HTTP', resp.status);
      return false;
    }
    const data = (await resp.json().catch(() => null)) as { ok?: boolean } | null;
    if (!data?.ok) {
      console.warn('[storage-sync] download-records sync failed:', data);
      return false;
    }
    for (const [taskId, sig] of nextSignatures.entries()) {
      lastSyncedSignatures.set(taskId, sig);
    }
    return true;
  } catch (err) {
    console.warn('[storage-sync] download-records sync skipped:', err);
    return false;
  }
}
