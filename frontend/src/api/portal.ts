/**
 * 标讯官网 API 封装层
 * 所有路径、请求字段与响应字段严格对齐 backend/app/routes/*.py。
 */

import { apiRequest, buildQuery } from './client';
import type {
  BidDownloadTask,
  BidDownloadTaskListResponse,
  BidRequirementItem,
  NoticeDetail,
  NoticeFileItem,
  NoticeListResponse,
  NoticeLotInfoResponse,
  PortalConfig,
  PortalSessionResponse,
  PortalStats,
  ResolveWorkstationResponse,
  UnzipFileEntry,
  UnzipTask,
  WorkbenchHandoffRequest,
  WorkbenchHandoffResponse,
} from '../types/api';

// ── 1. 门户配置与会话 ──

export function fetchPortalConfig(): Promise<PortalConfig> {
  return apiRequest<PortalConfig>('/api/portal/config', { cache: 'no-store' });
}

export function fetchPortalSession(): Promise<PortalSessionResponse> {
  return apiRequest<PortalSessionResponse>('/api/portal/session', {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000),
  });
}

export function loginPortal(payload: {
  username: string;
  password: string;
  remember?: boolean;
}): Promise<{ ok: boolean; user: PortalSessionResponse['user']; enterprise: PortalSessionResponse['enterprise'] }> {
  return apiRequest('/api/portal/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function logoutPortal(): Promise<{ ok: boolean }> {
  return apiRequest('/api/portal/logout', { method: 'POST' });
}

export function fetchPortalStats(): Promise<PortalStats> {
  return apiRequest<PortalStats>('/api/portal/stats');
}

// ── 2. 公告列表、详情、分标与公开附件 ──

export interface NoticeListQuery {
  page?: number;
  per_page?: number;
  doc_type?: string;
  notice_type?: string;
  purchase_type?: string;
  status?: string;
  keyword?: string;
}

export function fetchPortalNotices(query: NoticeListQuery = {}): Promise<NoticeListResponse> {
  const qs = buildQuery({
    page: query.page ?? 1,
    per_page: query.per_page ?? 20,
    doc_type: query.doc_type,
    notice_type: query.notice_type,
    purchase_type: query.purchase_type,
    status: query.status,
    keyword: query.keyword,
  });
  return apiRequest<NoticeListResponse>(`/api/portal/notices${qs}`);
}

export function fetchPortalNoticeDetail(noticeId: number): Promise<{ notice: NoticeDetail }> {
  return apiRequest<{ notice: NoticeDetail }>(`/api/portal/notices/${noticeId}`);
}

/**
 * 原接口：GET /api/notices/<notice_id>/files（公开）
 */
export function fetchNoticeFiles(noticeId: number): Promise<{ files: NoticeFileItem[] }> {
  return apiRequest<{ files: NoticeFileItem[] }>(`/api/notices/${noticeId}/files`);
}

/**
 * 原接口：GET /api/notices/<notice_id>/lots（公开）
 */
export function fetchNoticeLotsPublic(noticeId: number): Promise<NoticeLotInfoResponse> {
  return apiRequest<NoticeLotInfoResponse>(`/api/notices/${noticeId}/lots`);
}

/**
 * 原接口：GET /api/notices/<notice_id>/requirements（公开）
 */
export function fetchNoticeRequirements(
  noticeId: number,
): Promise<{ requirements: BidRequirementItem[]; count: number }> {
  return apiRequest(`/api/notices/${noticeId}/requirements`);
}

/**
 * 原接口：GET /api/notices/<notice_id>/lot-info（需登录，含企业下载任务状态与合并后的 LLM 要求）
 */
export function fetchNoticeLotInfoAuthed(noticeId: number): Promise<NoticeLotInfoResponse> {
  return apiRequest<NoticeLotInfoResponse>(`/api/notices/${noticeId}/lot-info`);
}

export function buildNoticeFileRawUrl(noticeId: number, path: string, name: string): string {
  return `/notices/file/raw${buildQuery({ notice_id: noticeId, path, name })}`;
}

export function buildNoticeFileDownloadUrl(noticeId: number, path: string, name: string): string {
  return `/notices/file/download${buildQuery({ notice_id: noticeId, path, name })}`;
}

export function buildNoticeFilePreviewUrl(noticeId: number, path: string, name: string): string {
  return `/notices/file/preview${buildQuery({ notice_id: noticeId, path, name })}`;
}

export function buildNoticeDownloadAllUrl(noticeId: number): string {
  return `/api/notices/${noticeId}/files/download_all`;
}

// ── 3. 标书下载任务（严格对齐 backend/app/routes/bid_downloads.py） ──

export function createBidDownloadTask(
  noticeId: number,
  payload: {
    lot_id?: number | null;
    lot_code?: string;
    lot_name?: string;
    package_name?: string;
  },
): Promise<{ success: boolean; task_id: number; task: BidDownloadTask }> {
  return apiRequest(`/api/notices/${noticeId}/bid-download-tasks`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createBidDownloadTasksBatch(
  noticeId: number,
): Promise<{ success: boolean; count: number; task_ids: number[] }> {
  return apiRequest(`/api/notices/${noticeId}/bid-download-tasks/batch`, {
    method: 'POST',
  });
}

export function fetchBidDownloadTasks(params: {
  page?: number;
  per_page?: number;
  status?: string;
  keyword?: string;
} = {}): Promise<BidDownloadTaskListResponse> {
  const qs = buildQuery({
    page: params.page ?? 1,
    per_page: params.per_page ?? 50,
    status: params.status,
    keyword: params.keyword,
  });
  return apiRequest<BidDownloadTaskListResponse>(`/api/bid-download/tasks${qs}`);
}

export function retryBidDownloadTask(taskId: number): Promise<{ success: boolean; task: BidDownloadTask }> {
  return apiRequest(`/api/bid-download/tasks/${taskId}/retry`, { method: 'POST' });
}

export function retryBidDownloadUnzip(taskId: number): Promise<{ success: boolean; unzip_task_id: number }> {
  return apiRequest(`/api/bid-download/tasks/${taskId}/retry-unzip`, { method: 'POST' });
}

export function deleteBidDownloadTask(taskId: number): Promise<{ success: boolean }> {
  return apiRequest(`/api/bid-download/tasks/${taskId}`, { method: 'DELETE' });
}

export function buildBidTaskRawZipUrl(taskId: number): string {
  return `/api/bid-download/tasks/${taskId}/file`;
}

export function buildBidTaskExtractedZipUrl(taskId: number): string {
  return `/api/bid-download/tasks/${taskId}/extracted`;
}

// ── 4. 解压助手（严格对齐 backend/app/routes/unzip.py） ──

export function fetchUnzipTasks(): Promise<{ tasks: UnzipTask[] }> {
  return apiRequest<{ tasks: UnzipTask[] }>('/api/unzip/tasks');
}

export function fetchUnzipTaskDetail(taskId: number): Promise<{ task: UnzipTask }> {
  return apiRequest<{ task: UnzipTask }>(`/api/portal/unzip-tasks/${taskId}`);
}

export function fetchUnzipTaskFiles(taskId: number): Promise<{ files: UnzipFileEntry[] }> {
  return apiRequest<{ files: UnzipFileEntry[] }>(`/api/unzip/tasks/${taskId}/files`);
}

export function uploadLocalArchive(
  file: File,
): Promise<{ success: boolean; task_id: number; message: string }> {
  const form = new FormData();
  form.append('file', file);
  return apiRequest('/api/unzip/upload', {
    method: 'POST',
    body: form,
  });
}

export function deleteUnzipTask(taskId: number): Promise<{ success: boolean }> {
  return apiRequest(`/api/unzip/tasks/${taskId}`, { method: 'DELETE' });
}

export function buildUnzipFileRawUrl(taskId: number, path: string, preview = false): string {
  return `/api/unzip/tasks/${taskId}/raw${buildQuery({ path, preview: preview ? 'true' : undefined })}`;
}

export function buildUnzipFileDownloadUrl(taskId: number, path: string): string {
  return `/api/unzip/tasks/${taskId}/download${buildQuery({ path })}`;
}

export function buildUnzipDownloadAllUrl(taskId: number): string {
  return `/api/unzip/tasks/${taskId}/download_all`;
}

// ── 5. 客户端版本检查（严格对齐 backend/app/routes/client_versions.py） ──

export function checkClientUpdate(currentVersion = '0.0.0'): Promise<{
  available: boolean;
  file_available?: boolean;
  version?: string;
  mandatory?: boolean;
  file_size?: number;
  file_hash?: string;
  release_notes?: string;
  download_url?: string;
}> {
  return apiRequest(`/api/client/check-update${buildQuery({ current_version: currentVersion })}`, {
    cache: 'no-store', signal: AbortSignal.timeout(5000),
  });
}

// ── 6. 工作站云端只读查址（仅提交 username 与可选 company_name，严禁发送密码） ──

export class ResolveWorkstationError extends Error {
  status: number;
  code: string;
  retryAfter?: number;

  constructor(message: string, status: number, code: string, retryAfter?: number) {
    super(message);
    this.name = 'ResolveWorkstationError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export async function resolveWorkstationByAccount(
  username: string,
  companyName?: string,
  signal?: AbortSignal,
): Promise<ResolveWorkstationResponse> {
  const payload: { username: string; company_name?: string } = {
    username: username.trim(),
  };
  const trimmedCompany = (companyName || '').trim();
  if (trimmedCompany) {
    payload.company_name = trimmedCompany;
  }
  const resp = await fetch('/api/workbench/resolve-by-account', {
    method: 'POST',
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    workstations?: ResolveWorkstationResponse['workstations'];
    code?: string;
    message?: string;
    error?: string;
  };
  if (!resp.ok) {
    const retryRaw = resp.headers.get('Retry-After');
    const retryAfter = retryRaw ? Number.parseInt(retryRaw, 10) : undefined;
    throw new ResolveWorkstationError(
      data.message || data.error || '查询企业工作站地址失败，请稍后重试',
      resp.status,
      data.code || 'RESOLVE_ERROR',
      Number.isFinite(retryAfter) ? retryAfter : undefined,
    );
  }
  return {
    workstations: Array.isArray(data.workstations) ? data.workstations : [],
  };
}

// ── 7. 保留历史元数据构造（已不再作为主流程依赖） ──

export function requestWorkbenchHandoff(
  payload: WorkbenchHandoffRequest,
): Promise<WorkbenchHandoffResponse> {
  return apiRequest<WorkbenchHandoffResponse>('/api/portal/workbench/handoff', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
