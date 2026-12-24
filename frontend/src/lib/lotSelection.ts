import type {
  BidbotBridgeStatus, DownloadLot, LocalDownloadTask, NoticeLotBrief, NoticeLotInfo, NoticeSummary,
} from '../types/api';
import { isNewerVersion } from '../api/ukey';

export const NO_LOTS = '该公告暂未识别到可下载的分标，请查看上方公开招标公告文件';
export const UPGRADE_DOWNLOAD = '多选跨分标联合下载需升级弈举投标助手至 v1.1.2';
export const UPGRADE_BID = '请升级弈举投标助手至 v1.1.2 后再跨分标合并送标';

export function supportsMultiLot(status: BidbotBridgeStatus, feature: 'multi_lot_download' | 'multi_lot_send_bid') {
  if (!status.reachable || !status.running) return false;
  const version = status.version.trim();
  const capability = status.capabilities?.[feature];
  if (!version) return capability === true;
  return /^v?\d+\.\d+\.\d+$/i.test(version) && !isNewerVersion(version, '1.1.2') && capability !== false;
}

const normalize = (s?: string) => (s || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export const lotKey = (lot: Pick<DownloadLot, 'lot_code' | 'lot_name'>) =>
  JSON.stringify([normalize(lot.lot_code), normalize(lot.lot_name)]);

export function noticeLots(raw: (NoticeLotBrief | NoticeLotInfo)[]): DownloadLot[] {
  const lots = new Map<string, DownloadLot>();
  for (const row of raw) {
    if (!row.lot_name?.trim()) continue;
    const packages = 'packages' in row ? (row.packages || []).map(p => p.package_name || p.sub_package_code) : [];
    const lot = {
      lot_id: row.id, lot_code: row.lot_code?.trim() || '', lot_name: row.lot_name.trim(),
      package_count: row.package_count || packages.length, packages,
    };
    if (!lots.has(lotKey(lot))) lots.set(lotKey(lot), lot);
  }
  return [...lots.values()];
}

// 仅明确只有一个分标且摘要有效时，才可省去完整清单请求。
export function summaryLots(n: NoticeSummary): DownloadLot[] | null {
  return n.lot_count === 1 && n.first_lot?.lot_name?.trim() ? noticeLots([n.first_lot]) : null;
}

export function packageCount(lots: DownloadLot[]) {
  return lots.reduce((count, lot) => count + (lot.package_count || lot.packages?.length || 0), 0);
}

export function selectionFields(lots: DownloadLot[]) {
  return lots.length === 1 ? lots[0] : { lots };
}

interface Query {
  local_task_id?: string;
  notice_id?: number | null;
  project_code?: string;
  lot_code?: string;
  lot_name?: string;
  package_count?: number;
  lots?: DownloadLot[];
}

function taskLots(task: LocalDownloadTask): DownloadLot[] {
  return task.lots?.length ? task.lots : [{
    lot_code: task.lot_code, lot_name: task.lot_name, package_count: task.expected_package_count,
  }];
}

// 一个外层 ZIP 可以包含多个分包。按索引中每份原件的归属和就绪状态统计分标，
// 即使只有一份过期也不把整个联合任务列为可送标来源。
function readyLots(task: LocalDownloadTask, lots: DownloadLot[], counts: Map<string, number | undefined>) {
  const ready = new Set<string>();
  const invalid = new Set<string>();
  for (const archive of task.archives || []) {
    if (!archive || (archive.notice_id && String(archive.notice_id) !== String(task.notice_id))) return new Set<string>();
    const matches = lots.filter(lot =>
      ((lots.length === 1 && !archive.lot_code) || normalize(lot.lot_code) === normalize(archive.lot_code)) &&
      (!archive.lot_name || normalize(lot.lot_name) === normalize(archive.lot_name)));
    if (matches.length !== 1) return new Set<string>();
    const lot = matches[0];
    const key = lotKey(lot);
    const requested = counts.get(key);
    if (!archive.ready || !archive.archive_id || (requested && lot.package_count && requested !== lot.package_count)) {
      invalid.add(key);
    } else {
      ready.add(key);
    }
  }
  for (const key of invalid) ready.delete(key);
  return ready;
}

export function matchDownloads(tasks: LocalDownloadTask[], query: Query) {
  const selected = query.lots?.length ? query.lots : [{
    lot_code: query.lot_code || '', lot_name: query.lot_name || '', package_count: query.package_count,
  }];
  const keys = new Set(selected.map(lotKey));
  const counts = new Map(selected.map(lot => [lotKey(lot), lot.package_count]));
  const singles = new Map<string, LocalDownloadTask>();
  let missingArchive = false;
  let bestCoverage = 0;
  for (const task of tasks) {
    if (task.status !== 'completed') continue;
    if (query.notice_id != null && String(task.notice_id) !== String(query.notice_id)) continue;
    if (query.local_task_id) {
      if ((task.local_task_id || task.task_id) !== query.local_task_id) continue;
    } else if (query.notice_id == null &&
      (!query.project_code || task.project_code !== query.project_code || keys.size > 1)) continue;

    const lots = taskLots(task);
    const taskKeys = new Set(lots.map(lotKey));
    if (taskKeys.size !== lots.length || !lots.every(lot => keys.has(lotKey(lot)))) continue;
    const ready = readyLots(task, lots, counts);
    if (ready.size !== lots.length) {
      missingArchive = true;
      if (taskKeys.size === keys.size) bestCoverage = Math.max(bestCoverage, ready.size);
      continue;
    }
    if (taskKeys.size === keys.size) return { sources: [task], missing: 0, missingArchive: false };
    const key = lotKey(lots[0]);
    if (!query.local_task_id && lots.length === 1 && !singles.has(key)) singles.set(key, task);
  }
  const missing = keys.size - Math.max(singles.size, bestCoverage);
  return { sources: missing ? [] : [...keys].map(key => singles.get(key)!), missing, missingArchive };
}
