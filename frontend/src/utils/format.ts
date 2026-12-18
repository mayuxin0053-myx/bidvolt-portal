export function formatBytes(bytes: number | string | null | undefined): string {
  if (typeof bytes === 'string') return bytes || '-';
  const b = Number(bytes) || 0;
  if (b <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = b;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatCountdown(timeStr: string | null | undefined, ended?: boolean): string {
  if (!timeStr) return '时间待定';
  const normalized = String(timeStr).trim().replace(' ', 'T');
  const iso = normalized.length === 10 ? `${normalized}T23:59:59+08:00` : normalized;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '时间待定';
  const diffMin = Math.ceil((ts - Date.now()) / 60000);
  if (ended || diffMin <= 0) return '已截止';
  const days = Math.floor(diffMin / 1440);
  const hours = Math.floor(diffMin / 60) % 24;
  if (days > 0) return `剩余 ${days} 天 ${hours} 小时`;
  return `剩余 ${hours} 小时 ${diffMin % 60} 分`;
}

export function noticeTagClass(noticeTypeName: string): string {
  switch (noticeTypeName) {
    case '招标公告':
      return 'tag-bid';
    case '采购公告':
      return 'tag-purchase';
    case '变更公告':
      return 'tag-change';
    case '中标公告':
      return 'tag-win';
    default:
      return 'tag-default';
  }
}

export function downloadStatusBadgeClass(status: string): string {
  switch (status) {
    case 'completed':
      return 'status-ok';
    case 'processing':
    case 'pending':
      return 'status-pending';
    case 'partial_success':
    case 'completed_no_unzip':
      return 'status-warn';
    case 'failed':
    case 'not_downloadable':
      return 'status-err';
    default:
      return 'status-muted';
  }
}

export function triggerTextDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 150);
}
