/** 只上报终态摘要。路径、文件清单、异常原文与助手状态均留在本机。 */
import type { BidbotBridgeStatus, LocalDownloadTask } from '../types/api';

const alphabet = '0123456789ABCDEFGHJKLMNPQRTUWXY';
// 与后端 portal_leads.py 一致，保留业务文本中的电压等级、日期与分包分隔符。
const pathLike = /[\x00-\x1f]|\\|[a-z]:\/|file:|^\s*\/|\/\/|\/(?:Users|home|tmp|var|etc|opt|srv|mnt|root|data|run|Volumes|proc|sys|Windows|Program Files|usr|media|private)\//i;
const failed = new Set(['failed', 'error', 'interrupted', 'disconnected', 'not_downloadable', '连接中断', '下载失败']);
const completed = new Set(['completed', 'completed_no_unzip', 'all_success', 'partial_success']);

export function terminal(task: LocalDownloadTask) {
  return completed.has(task.status) || failed.has(task.status);
}

export function matchesCreditCode(code: string, mask: string) {
  if (!/^[1-9ANY][0-9]{7}[0-9A-Z]{10}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const digit = alphabet.indexOf(code[i]);
    if (digit < 0) return false;
    sum += digit * (3 ** i % 31);
  }
  if (alphabet[(31 - sum % 31) % 31] !== code[17]) return false;
  const masked = (mask || '').trim().toUpperCase();
  if (!masked || masked === code) return true;
  const parts = /^([0-9A-Z]*)[*•…]+([0-9A-Z]*)$/.exec(masked);
  return Boolean(parts && code.startsWith(parts[1]) && code.endsWith(parts[2]));
}

function fileTotals(task: LocalDownloadTask) {
  if (!task.files?.length) {
    return { valid_file_count: task.file_count ?? 0, total_size_bytes: task.total_size ?? 0 };
  }
  // 助手生成的目录/清单文本不是招标文件。只取有效文件的字节数，不上传文件名。
  const valid = task.files.filter(f => f.name && Number.isSafeInteger(f.size) && f.size > 0 &&
    !/(?:清单|目录树?|文件列表|manifest|file[_ -]?list|readme|解压报告).*\.txt$/i.test(f.name));
  return {
    valid_file_count: valid.length,
    total_size_bytes: valid.reduce((sum, f) => sum + f.size, 0),
  };
}

function failureReason(task: LocalDownloadTask, partial: boolean) {
  const text = [task.status, task.stage, task.error_msg, task.error_message, task.message].join(' ');
  if (/断开|中断|disconnected|interrupted|网络|超时/i.test(text)) return '网络连接中断或超时';
  if (/电子钥匙|UKey|签章/i.test(text)) return '签章或电子钥匙异常';
  if (/解压|unzip/i.test(text)) return '解压失败';
  if (/写入|权限|目录|磁盘|WinError/i.test(text)) return '本地文件保存失败';
  if (task.status === 'not_downloadable') return '项目不可下载';
  return partial ? '部分分包未下载成功' : '下载失败';
}

export function downloadSummary(task: LocalDownloadTask, helper: BidbotBridgeStatus, code: string) {
  if (!terminal(task) || !matchesCreditCode(code, helper.credit_code_masked)) return null;
  const lots = task.lots?.length ? task.lots : [task];
  const sections = lots.map(lot => lot.lot_name || lot.lot_code);
  const archives = task.archives || [];
  const received = lots.map(() => new Set<string>());
  const ready = new Set<number>();
  for (const archive of archives) {
    if (archive.ready !== true) continue;
    if (archive.notice_id && task.notice_id != null && archive.notice_id !== String(task.notice_id)) return null;
    const matches = lots.flatMap((lot, i) =>
      ((!archive.lot_code && (lots.length === 1 || archive.lot_name)) || archive.lot_code === lot.lot_code) &&
      (!archive.lot_name || archive.lot_name === lot.lot_name) ? [i] : []);
    if (matches.length !== 1) return null;
    ready.add(matches[0]);
    if (archive.package_name) received[matches[0]].add(archive.package_name);
  }
  const totals = fileTotals(task);
  const some = ready.size > 0 || totals.valid_file_count > 0;
  const incomplete = failed.has(task.status) || archives.some(a => a.ready !== true)
    || (archives.length > 0 && ready.size < lots.length);
  const result = task.status === 'partial_success' ? 'partial_success'
    : incomplete ? (some ? 'partial_success' : 'failed') : 'all_success';

  // 外层 ZIP 可覆盖多个分包。只有全部成功时才可用已选包补全，部分成功只认就绪原包。
  const packages = new Set<string>();
  for (const [i, lot] of lots.entries()) {
    const selected = lot.packages?.length ? lot.packages : lots.length === 1 ? [task.package_name] : [];
    const actual = result === 'all_success' && !received[i].size ? selected : received[i];
    const prefix = lots.length > 1 ? [lot.lot_code, lot.lot_name].filter(Boolean).join(' ') + ' · ' : '';
    for (const name of actual) {
      // 联合下载会在包名前添加分标信息，先检查原始包名的路径起点。
      if (name && (typeof name !== 'string' || pathLike.test(name))) return null;
      if (name) packages.add(prefix + name);
    }
  }
  const event_id = 'dl-' + task.task_id;
  const summary = {
    event_id,
    enterprise_name: helper.enterprise_name.trim(),
    credit_code: code,
    operator_name: helper.user_name.trim(),
    project_name: task.notice_title,
    project_code: task.project_code,
    section_name: sections.join('、'),
    downloaded_packages: [...packages],
    download_result: result,
    failure_reason: result === 'all_success' ? null : failureReason(task, result === 'partial_success'),
    ...totals,
  };
  const fields = [summary.enterprise_name, summary.operator_name, summary.project_name,
    summary.project_code, ...sections, ...packages];
  if (!task.task_id || !/^dl-[a-zA-Z0-9._:-]{1,77}$/.test(event_id) ||
      fields.some(f => typeof f !== 'string' || !f.trim() || pathLike.test(f)) ||
      ![totals.valid_file_count, totals.total_size_bytes].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return summary;
}

export async function sendDownload(summary: NonNullable<ReturnType<typeof downloadSummary>>) {
  const response = await fetch('/api/portal/download-records', {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': summary.event_id },
    body: JSON.stringify(summary), keepalive: true, signal: AbortSignal.timeout(16000),
  });
  return [200, 201].includes(response.status) && (await response.json())?.ok === true;
}
