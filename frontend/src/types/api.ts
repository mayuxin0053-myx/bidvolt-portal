/**
 * 严格对齐后端既有数据库模型与接口契约的 TypeScript 类型定义。
 * 字段名 100% 沿用 backend/app/models.py 及 backend/app/routes/*.py 原始定义，绝不擅自改名。
 */

export interface Enterprise {
  id: number;
  credit_code: string;
  name: string;
  short_name: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  status: 'active' | 'disabled' | string;
  remark: string;
  created_at: string;
}

export interface PortalUser {
  id: number;
  username: string;
  name: string;
  display_name: string;
  email: string;
  role: 'super_admin' | 'enterprise_admin' | 'member' | string;
  status: 'active' | 'disabled' | string;
  enterprise_id: number | null;
  is_super_admin: boolean;
  is_enterprise_admin: boolean;
}

export interface PortalSessionResponse {
  authenticated: boolean;
  user: PortalUser | null;
  enterprise: Enterprise | null;
}

export interface ClientVersionInfo {
  id: number;
  version: string;
  file_size: number;
  file_hash: string;
  release_notes: string;
  is_mandatory: boolean;
  is_published: boolean;
  created_at: string;
  published_at: string;
  download_url: string;
  file_available?: boolean;
}

export interface PortalConfig {
  workbench_default_url: string;
  ops_auth_mode: 'local_session' | 'bidvolt_ops' | string;
  ops_auth_url: string;
  ukey_daemon_url: string;
  onlyoffice_configured: boolean;
  allow_public_notice_download_all?: boolean;
  download_recording_enabled?: boolean;
  latest_client: ClientVersionInfo | null;
}

export interface PortalStats {
  notice_count: number;
  bid_notice_count: number;
  active_notice_count: number;
  lot_count: number;
  package_count: number;
}

export interface NoticeLotBrief {
  id: number;
  lot_code: string;
  lot_name: string;
  package_count: number;
}

export interface NoticeSummary {
  notice_id: number;
  project_code: string;
  project_name: string;
  notice_type: number | null;
  notice_type_name: string;
  doc_type: string;
  purchase_type: string;
  pay_mode_name: string;
  publish_org_name: string;
  bid_org: string;
  bid_agent: string;
  ended: boolean;
  publish_time: string;
  bid_doc_sell_start: string;
  bid_doc_sell_end: string;
  open_bid_time: string;
  lot_count: number;
  package_count: number;
  first_lot: NoticeLotBrief | null;
}

export interface NoticeListResponse {
  items: NoticeSummary[];
  has_next: boolean;
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
  notice_types: string[];
  purchase_types: string[];
}

export interface NoticeScanCache {
  id?: number;
  announcement_type?: string;
  bid_deadline?: string;
  general_qual_type?: string;
  general_qual_text?: string;
  agent_policy?: string;
  agent_policy_text?: string;
  has_attachment_xlsx?: boolean;
  scan_time?: string;
  scan_status: string;
  lot_count?: number;
  error_msg?: string;
}

export interface NoticeDetail {
  id: number;
  notice_id: number;
  project_code: string;
  project_name: string;
  notice_type: number | null;
  notice_type_name: string;
  doc_type: string;
  project_status: number | null;
  purchase_type: string;
  project_intro: string;
  bid_org: string;
  bid_agent: string;
  bid_agent_addr: string;
  publish_org_name: string;
  publish_time: string;
  bid_doc_sell_start: string;
  bid_doc_sell_end: string;
  open_bid_time: string;
  open_bid_addr: string;
  change_content: string;
  win_content: string;
  contact: string;
  tel: string;
  email: string;
  pay_mode_name: string;
  ended: boolean;
  created_at: string;
  updated_at: string;
  scan: NoticeScanCache | null;
}

export interface NoticeLotPackage {
  id: number;
  package_name: string;
  sub_package_code: string;
  item_count: number;
  project_units: string[];
  delivery_start: string;
  delivery_end: string;
  // 由 /api/notices/<notice_id>/lot-info 附加的 LLM 资质字段（原字段名）
  bidder_type?: string;
  performance_requirement?: string;
  license_requirement?: string;
  test_report_requirement?: string;
  qualification_requirement?: string;
  other_requirement?: string;
}

export interface LotDownloadTaskRef {
  id: number;
  status: BidDownloadStatus;
  request_time: string;
  unzip_task_id: number | null;
}

export interface NoticeLotInfo {
  id: number | null;
  lot_code: string;
  lot_name: string;
  package_count: number;
  item_count: number;
  material_categories: string[];
  voltage_levels: string;
  bidder_type: string;
  other_requirements: Record<string, string>;
  packages: NoticeLotPackage[];
  procurement_info?: string;
  dl_tasks?: LotDownloadTaskRef[];
  source?: string;
}

export interface NoticeLotInfoResponse {
  lots: NoticeLotInfo[];
  count: number;
  scan: NoticeScanCache | null;
  has_llm?: boolean;
  can_bid_dl?: boolean;
  bid_dl_reason?: string;
}

export interface BidRequirementItem {
  id: number;
  lot_code: string;
  material_name: string;
  contract_package: string;
  bidder_type: string;
  bidder_requirement: string;
  performance_requirement: string;
  license_requirement: string;
  test_report_requirement: string;
  qualification_requirement: string;
  other_requirement: string;
}

export interface NoticeFileItem {
  name: string;
  path: string;
  size: number;
}

export type BidDownloadStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'completed_no_unzip'
  | 'partial_success'
  | 'failed'
  | 'not_downloadable'
  | string;

export interface BidDownloadTask {
  id: number;
  notice_id: number | null;
  project_code: string;
  project_name: string;
  lot_code: string;
  lot_name: string;
  package_name: string;
  status: BidDownloadStatus;
  status_text: string;
  request_time: string;
  complete_time: string;
  zip_filename: string;
  zip_size: number;
  error_msg: string;
  unzip_task_id: number | null;
  package_count: number;
}

export interface BidDownloadTaskListResponse {
  tasks: BidDownloadTask[];
  total: number;
  page: number;
  per_page: number;
  total_pages: number;
}

export interface UnzipTask {
  id: number;
  original_filename: string;
  archive_size: string;
  file_count: number;
  status: 'processing' | 'completed' | 'failed' | string;
  status_text: string;
  upload_time: string;
  complete_time: string;
  error_msg: string;
}

export interface UnzipFileEntry {
  name: string;
  path: string;
  size: string;
  type: 'dir' | 'file';
  depth?: number;
}

export interface WorkbenchHandoffRequest {
  notice_id?: number | null;
  lot_id?: number | null;
  lot_code?: string;
  lot_name?: string;
  package_name?: string;
  bid_download_task_id?: number | null;
  unzip_task_id?: number | null;
  workbench_url?: string;
}

export interface WorkbenchHandoffResponse {
  ok: boolean;
  authenticated: boolean;
  handoff: {
    notice_id: number | null;
    project_code: string;
    project_name: string;
    lot_id: number | null;
    lot_code: string;
    lot_name: string;
    package_name: string;
    bid_download_task_id: number | null;
    download_status: BidDownloadStatus | null;
    unzip_task_id: number | null;
    unzip_status: string | null;
    extracted_file_count: number;
    download_ready: boolean;
    target_workbench_url: string;
    handoff_url: string;
  };
  integration_status: {
    ops_sso_ready: boolean;
    cross_instance_delivery_ready: boolean;
    mode: string;
    notice: string;
  };
}

export interface UKeyProbeResult {
  daemonReachable: boolean;
  ukeyDetected: boolean;
  certSubject: string;
  certNotBefore: string;
  certNotAfter: string;
  message: string;
  checkedAt: string;
  endpoint: string;
}

export interface DownloadLot {
  lot_id?: number | null;
  lot_code: string;
  lot_name: string;
  package_count?: number;
  packages?: string[];
}

export interface BidbotBridgeStatus {
  capabilities?: {
    multi_lot_download?: boolean;
    multi_lot_send_bid?: boolean;
    send_bid_dedupe_hint?: boolean;
    portal_credit_code?: boolean;
  };
  reachable: boolean;
  running: boolean;
  version: string;
  configured: boolean;
  local_ready: boolean;
  enterprise_name: string;
  user_name: string;
  display_name: string;
  credit_code_masked: string;
  download_dir: string;
  default_download_dir: string;
  active_task_count: number;
  completed_task_count: number;
}

export interface LocalTaskFileItem {
  name: string;
  path: string;
  rel_path?: string;
  size: number;
  size_text: string;
  ext?: string;
}

export type LocalDownloadTaskStatus = 'pending' | 'running' | 'completed' | 'failed' | string;

export interface LocalTaskArchive {
  lot_name?: string;
  content_sha256?: string;
  archive_id: string;
  notice_id: string;
  lot_code: string;
  package_name: string;
  archive_name: string;
  size: number;
  sha256: string;
  created_at: string;
  ready: boolean;
}

export interface LocalDownloadTask {
  lots?: DownloadLot[];
  lot_id?: number | string | null;
  progress_text?: string;
  error_message?: string;
  task_id: string;
  local_task_id?: string;
  notice_id: number | null;
  project_code: string;
  notice_title: string;
  lot_code: string;
  lot_name: string;
  package_name: string;
  packages: string[];
  expected_package_count: number;
  status: LocalDownloadTaskStatus;
  stage: string;
  message: string;
  error_msg: string;
  created_at: string;
  started_at: string;
  completed_at: string;
  download_dir: string;
  output_dir: string;
  file_count: number;
  total_size: number;
  total_size_text: string;
  files: LocalTaskFileItem[];
  archives?: LocalTaskArchive[];
}

export interface WorkstationCandidate {
  name: string;
  workbench_url: string;
}

export interface ResolveWorkstationResponse {
  workstations: WorkstationCandidate[];
}

export interface HelperWorkbenchUser {
  id?: number | string;
  username: string;
}

export interface HelperWorkbenchSession {
  authenticated: boolean;
  workbench_url: string;
  user: HelperWorkbenchUser | null;
  must_change_password: boolean;
  expires_at: string | null;
}

export interface HelperLoginResponse extends HelperWorkbenchSession {
  sso_ticket: string;
  ticket_expires_in: number;
}

export interface SendBidJobError {
  http_status: number;
  code: string;
  message?: string;
}

export interface SendBidArchiveResult {
  archive_id: string;
  archive_name: string;
  client_file_id: string;
  file_id?: string | null;
  size?: number;
  sha256?: string;
  status: 'pending' | 'uploading' | 'uploaded' | 'failed';
}

export interface SendBidJob {
  job_id: string;
  status: 'queued' | 'creating' | 'uploading' | 'submitted' | 'failed';
  progress: number;
  project_id: string | null;
  project_name?: string;
  project_url?: string | null;
  run_id: string | null;
  parse_status?: string;
  idempotency_key?: string;
  project_count?: number;
  completed_count?: number;
  archive_count?: number;
  uploaded_count?: number;
  archives?: SendBidArchiveResult[];
  error: SendBidJobError | null;
  workbench_url?: string;
}

export interface SendBidTarget {
  lots?: DownloadLot[];
  source_task_ids?: string[];
  notice_id?: number | null;
  project_code?: string;
  notice_title?: string;
  lot_id?: number | null;
  lot_code?: string;
  lot_name?: string;
  package_name?: string;
  local_task_id: string;
  archive_ids: string[];
  archive_names: string[];
}

export interface CreateLocalTaskPayload {
  lot_id?: number | null;
  lots?: DownloadLot[];
  notice_id?: number | null;
  project_code: string;
  notice_title: string;
  lot_code?: string;
  lot_name?: string;
  package_name?: string;
  packages?: string[];
  expected_package_count?: number;
}

export interface LocalTasksListResponse {
  ok: boolean;
  download_dir: string;
  default_download_dir: string;
  tasks: LocalDownloadTask[];
}

export type PortalRoute =
  | 'home'
  | 'product'
  | 'notices'
  | 'notice_detail'
  | 'download_extract'
  | 'support'
  | 'workbench';
