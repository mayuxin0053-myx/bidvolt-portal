import React, { useMemo, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import {
  buildBidTaskExtractedZipUrl,
  buildBidTaskRawZipUrl,
  buildUnzipDownloadAllUrl,
  buildUnzipFileDownloadUrl,
  buildUnzipFileRawUrl,
  deleteBidDownloadTask,
  deleteUnzipTask,
  fetchUnzipTaskFiles,
  retryBidDownloadTask,
  retryBidDownloadUnzip,
  uploadLocalArchive,
} from '../api/portal';
import type { PreviewTarget } from '../components/FilePreviewModal';
import { ProtoIcon } from '../components/ProtoIcons';
import type {
  BidbotBridgeStatus,
  BidDownloadTask,
  PortalConfig,
  PortalUser,
  UKeyProbeResult,
  UnzipFileEntry,
  UnzipTask,
  WorkbenchHandoffRequest,
} from '../types/api';

interface DownloadExtractPageProps {
  user: PortalUser | null;
  config: PortalConfig | null;
  ukeyProbe: UKeyProbeResult | null;
  bidbotStatus: BidbotBridgeStatus;
  probing: boolean;
  bidTasks: BidDownloadTask[];
  unzipTasks: UnzipTask[];
  loading: boolean;
  onRecheckUKey: () => void;
  onRefreshTasks: () => void;
  onOpenLogin: () => void;
  onOpenBidbotSettings: () => void;
  onInstallOrConfigureBidbot: () => void;
  onEnsureBidbotConfigured: (onReady: () => void) => void;
  onOpenHandoff: (payload: WorkbenchHandoffRequest) => void;
  onOpenPreview: (target: PreviewTarget) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

interface UnifiedRow {
  rowKey: string;
  kind: 'bid' | 'unzip';
  title: string;
  projectCode: string;
  lotMeta: string;
  sizeText: string;
  timeText: string;
  statusText: string;
  statusCode: string;
  unzipTaskId: number | null;
  fileCount: number | null;
  bidTask?: BidDownloadTask;
  unzipTask?: UnzipTask;
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DownloadExtractPage: React.FC<DownloadExtractPageProps> = ({
  user,
  config,
  ukeyProbe,
  bidbotStatus,
  probing,
  bidTasks,
  unzipTasks,
  loading,
  onRecheckUKey,
  onRefreshTasks,
  onOpenLogin,
  onOpenBidbotSettings,
  onInstallOrConfigureBidbot,
  onEnsureBidbotConfigured,
  onOpenHandoff,
  onOpenPreview,
  onNotify,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [uploading, setUploading] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [filesByUnzipId, setFilesByUnzipId] = useState<Record<number, UnzipFileEntry[]>>({});
  const [loadingFiles, setLoadingFiles] = useState<Record<number, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState<UnifiedRow | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const version = bidbotStatus.version || config?.latest_client?.version || '1.0.4';

  const rows = useMemo<UnifiedRow[]>(() => {
    const unzipMap = new Map<number, UnzipTask>();
    unzipTasks.forEach((u) => unzipMap.set(u.id, u));
    const linkedUnzipIds = new Set<number>();

    const list: UnifiedRow[] = [];
    bidTasks.forEach((b) => {
      const linked = b.unzip_task_id ? unzipMap.get(b.unzip_task_id) : undefined;
      if (linked) linkedUnzipIds.add(linked.id);
      const lotMeta = [b.lot_code, b.lot_name, b.package_name].filter(Boolean).join(' / ');
      list.push({
        rowKey: `bid-${b.id}`,
        kind: 'bid',
        title: b.project_name || b.zip_filename || `下载任务 #${b.id}`,
        projectCode: b.project_code || '—',
        lotMeta: lotMeta || '整标采购文件包',
        sizeText: linked?.archive_size || formatSize(b.zip_size),
        timeText: String(b.complete_time || b.request_time || '—').replace('T', ' ').slice(0, 16),
        statusText: b.status_text || b.status,
        statusCode: b.status,
        unzipTaskId: b.unzip_task_id,
        fileCount: linked ? linked.file_count : null,
        bidTask: b,
        unzipTask: linked,
      });
    });

    unzipTasks.forEach((u) => {
      if (linkedUnzipIds.has(u.id)) return;
      list.push({
        rowKey: `unzip-${u.id}`,
        kind: 'unzip',
        title: u.original_filename || `解压任务 #${u.id}`,
        projectCode: 'LOCAL',
        lotMeta: '本地导入压缩包（递归解压）',
        sizeText: u.archive_size || '—',
        timeText: String(u.complete_time || u.upload_time || '—').replace('T', ' ').slice(0, 16),
        statusText: u.status_text || (u.status === 'completed' ? '已自动解压' : u.status),
        statusCode: u.status,
        unzipTaskId: u.id,
        fileCount: u.file_count,
        unzipTask: u,
      });
    });

    return list;
  }, [bidTasks, unzipTasks]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      [r.title, r.projectCode, r.lotMeta, r.statusText].join(' ').toLowerCase().includes(q),
    );
  }, [rows, searchQuery]);

  const toggleExpand = async (row: UnifiedRow) => {
    const next = !expandedKeys[row.rowKey];
    setExpandedKeys((prev) => ({ ...prev, [row.rowKey]: next }));
    if (next && row.unzipTaskId && !filesByUnzipId[row.unzipTaskId]) {
      setLoadingFiles((prev) => ({ ...prev, [row.unzipTaskId!]: true }));
      try {
        const res = await fetchUnzipTaskFiles(row.unzipTaskId);
        setFilesByUnzipId((prev) => ({ ...prev, [row.unzipTaskId!]: res.files || [] }));
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '加载解压文件清单失败', 'error');
      } finally {
        setLoadingFiles((prev) => ({ ...prev, [row.unzipTaskId!]: false }));
      }
    }
  };

  const handleUploadArchive = async (file: File) => {
    if (!user) {
      onOpenLogin();
      onNotify('请先登录弈举投标工作台账号后再上传本地压缩包（不影响本机 UKey 配置）', 'info');
      return;
    }
    setUploading(true);
    try {
      const res = await uploadLocalArchive(file);
      onNotify(res.message || `已提交本地解压任务 #${res.task_id}`, 'success');
      setSearchQuery('');
      onRefreshTasks();
      window.setTimeout(onRefreshTasks, 1500);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '上传压缩包失败', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleImportClick = () => {
    onEnsureBidbotConfigured(() => {
      fileInputRef.current?.click();
    });
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    try {
      if (target.kind === 'bid' && target.bidTask) {
        await deleteBidDownloadTask(target.bidTask.id);
      } else if (target.unzipTask) {
        await deleteUnzipTask(target.unzipTask.id);
      }
      onNotify('已删除该条下载记录', 'success');
      onRefreshTasks();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  const handleRetryBid = async (taskId: number) => {
    onEnsureBidbotConfigured(async () => {
      try {
        await retryBidDownloadTask(taskId);
        onNotify(`任务 #${taskId} 已重新加入下载队列`, 'success');
        onRefreshTasks();
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '重试失败', 'error');
      }
    });
  };

  const handleRetryUnzip = async (taskId: number) => {
    onEnsureBidbotConfigured(async () => {
      try {
        await retryBidDownloadUnzip(taskId);
        onNotify(`任务 #${taskId} 已触发重新解压`, 'success');
        onRefreshTasks();
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '重新解压失败', 'error');
      }
    });
  };

  const helperOk = bidbotStatus.reachable && bidbotStatus.configured;
  const helperStatusText = bidbotStatus.reachable
    ? bidbotStatus.configured
      ? '已配置就绪'
      : '待配置'
    : ukeyProbe?.daemonReachable
      ? '中间件已就绪'
      : '未检测到本机助手';
  const keyStatusText = probing
    ? '检测中…'
    : ukeyProbe?.ukeyDetected
      ? `已插接（${ukeyProbe.certSubject.split(',')[0]}）`
      : '未检测到电子钥匙';

  return (
    <div className="bv260-dl-page bvp-tools-page bvp-tools-downloads" id="bv260-dl-extract-page">
      <div className="bvp-tools-workbar">
        <div className="bvp-tools-device">
          <ProtoIcon name="download" size={16} />
          Windows 标书下载助手 v{version}{' '}
          <span id="bvp-tools-helper" data-ok={helperOk ? '1' : undefined}>
            {helperStatusText}
          </span>
        </div>

        <div>
          <div className="bvp-tools-device">
            <ProtoIcon name="key" size={16} />
            UKey 电子钥匙{' '}
            <span id="bvp-tools-key" data-ok={ukeyProbe?.ukeyDetected ? '1' : undefined}>
              {keyStatusText}
            </span>
            <span id="bv261-tab-ukey-slot">
              <button
                type="button"
                className="bv261-mini-btn"
                style={{ marginLeft: 8 }}
                disabled={probing}
                onClick={onRecheckUKey}
              >
                <ProtoIcon name="refresh" size={12} />
                <span>{probing ? '检测中' : '重新检测'}</span>
              </button>
            </span>
          </div>
          <p>请将电子钥匙插接在当前办公电脑 USB 口</p>
        </div>

        <div className="bvp-tools-controls">
          <button
            type="button"
            id="bvp-tools-installer"
            onClick={onInstallOrConfigureBidbot}
          >
            <ProtoIcon name="download" size={14} />
            下载助手安装包
          </button>
          <button
            type="button"
            id="bv260-page-settings-btn"
            title="打开本机投标助手配置窗口"
            onClick={onOpenBidbotSettings}
          >
            <ProtoIcon name="settings" size={14} />
            账号与 PIN 设置
          </button>
        </div>
      </div>

      <div className="bv260-dl-head">
        <div className="bv-bucket-head-left">
          <span className="bv-bucket-head-icon">
            <ProtoIcon name="inbox" size={18} />
          </span>
          <div>
            <div className="bv-bucket-head-title-row">
              <h2 className="bv260-dl-title">已下载招标文件（自动解压）</h2>
              <span className="bv-bucket-head-badge" id="bv260-dl-count">
                {rows.length}
              </span>
            </div>
            <p className="bv-aux-meta" style={{ margin: '2px 0 0' }}>
              经办公电脑端 UKey 认证后，下载助手自动拉取并逐层解压采购文件包。
            </p>
          </div>
        </div>

        <div className="bv260-dl-tools">
          <div className="bv260-dl-search-wrap">
            <ProtoIcon name="search" size={14} />
            <input
              type="text"
              className="bv260-dl-search"
              id="bv260-dl-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索项目名称 / 编号 / 子文件…"
            />
          </div>
          <input
            ref={fileInputRef}
            type="file"
            id="bv260-local-zip-input"
            accept=".zip,.rar,.7z"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                void handleUploadArchive(f);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            className="bv260-btn bv260-btn--dl"
            id="bv260-import-zip-btn"
            style={{ height: 34, padding: '0 12px' }}
            disabled={uploading}
            onClick={handleImportClick}
          >
            <ProtoIcon name="upload" size={14} />
            <span>{uploading ? '上传解压中…' : '导入本地压缩包'}</span>
          </button>
        </div>
      </div>

      <div className="bv260-dl-grid" id="bv260-dl-grid">
        {!user ? (
          <div className="bv-308h-empty">
            <div>
              {bidbotStatus.reachable && bidbotStatus.configured
                ? `本机 UKey 已就绪（${bidbotStatus.enterprise_name || bidbotStatus.user_name}），登录弈举投标工作台账号后即可同步查看与解压本企业下载任务。`
                : '请登录弈举投标工作台账号以查看本企业已下载及解压的招标文件。'}
            </div>
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onOpenLogin}
              >
                登录弈举投标工作台
              </button>
            </div>
          </div>
        ) : loading && rows.length === 0 ? (
          <div className="bv-308h-empty">正在同步本企业下载与解压记录…</div>
        ) : filteredRows.length === 0 ? (
          <div className="bv-308h-empty">
            {rows.length > 0
              ? '未找到匹配的已下载招标文件'
              : '暂无已下载招标文件，可前往招标公告下载或导入本地压缩包'}
          </div>
        ) : (
          <table className="bv-308h-table">
            <colgroup>
              <col />
              <col width="140" />
              <col width="158" />
              <col width="114" />
              <col width="340" />
            </colgroup>
            <thead>
              <tr>
                <th>项目 / 标包信息</th>
                <th>解压文件</th>
                <th>下载时间</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => {
                const expanded = Boolean(expandedKeys[row.rowKey]);
                const fileList = row.unzipTaskId ? filesByUnzipId[row.unzipTaskId] || [] : [];
                const onlyFiles = fileList.filter((f) => f && f.type !== 'dir');
                const isLoadingSub = row.unzipTaskId ? Boolean(loadingFiles[row.unzipTaskId]) : false;

                const downloadPkgUrl =
                  row.kind === 'bid' && row.bidTask
                    ? row.bidTask.unzip_task_id
                      ? buildBidTaskExtractedZipUrl(row.bidTask.id)
                      : buildBidTaskRawZipUrl(row.bidTask.id)
                    : row.unzipTask
                      ? buildUnzipDownloadAllUrl(row.unzipTask.id)
                      : '';

                return (
                  <React.Fragment key={row.rowKey}>
                    <tr data-bucket-pkg-id={row.rowKey}>
                      <td>
                        <button
                          type="button"
                          className="bv-308h-name"
                          aria-expanded={expanded}
                          onClick={() => void toggleExpand(row)}
                        >
                          <span className="bv-308h-arrow">{expanded ? '▾' : '▸'}</span>
                          {row.title}
                        </button>
                        <div className="bv-308h-meta">
                          <code>{row.projectCode}</code>
                          <span>{row.lotMeta}</span>
                        </div>
                      </td>

                      <td>
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => void toggleExpand(row)}
                        >
                          {row.fileCount != null ? `${row.fileCount} 份 · ` : ''}
                          {row.sizeText}
                        </button>
                      </td>

                      <td>{row.timeText}</td>

                      <td>
                        <span className="bv-308h-status">{row.statusText}</span>
                      </td>

                      <td>
                        <div className="bv-308h-actions">
                          {row.unzipTaskId && (
                            <button
                              type="button"
                              aria-expanded={expanded}
                              onClick={() => void toggleExpand(row)}
                            >
                              {expanded ? '收起' : '展开'}文件
                            </button>
                          )}
                          {row.bidTask && row.statusCode === 'failed' && (
                            <button
                              type="button"
                              onClick={() => void handleRetryBid(row.bidTask!.id)}
                            >
                              重试下载
                            </button>
                          )}
                          {row.bidTask && row.statusCode === 'completed_no_unzip' && (
                            <button
                              type="button"
                              onClick={() => void handleRetryUnzip(row.bidTask!.id)}
                            >
                              重新解压
                            </button>
                          )}
                          {downloadPkgUrl &&
                            (row.statusCode === 'completed' ||
                              row.statusCode === 'partial_success' ||
                              row.statusCode === 'completed_no_unzip') && (
                              <button
                                type="button"
                                title="下载解压后文件包"
                                onClick={() =>
                                  window.open(downloadPkgUrl, '_blank', 'noopener,noreferrer')
                                }
                              >
                                下载文件包
                              </button>
                            )}
                          <button
                            type="button"
                            onClick={() => {
                              if (row.bidTask) {
                                onOpenHandoff({
                                  notice_id: row.bidTask.notice_id,
                                  lot_code: row.bidTask.lot_code,
                                  lot_name: row.bidTask.lot_name,
                                  package_name: row.bidTask.package_name,
                                  bid_download_task_id: row.bidTask.id,
                                  unzip_task_id: row.bidTask.unzip_task_id,
                                });
                              } else if (row.unzipTask) {
                                onOpenHandoff({ unzip_task_id: row.unzipTask.id });
                              }
                            }}
                          >
                            去投标 →
                          </button>
                          <button
                            type="button"
                            className="bv-308h-delete"
                            onClick={() => setConfirmDelete(row)}
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>

                    {expanded && (
                      <tr className="bv-308h-detail">
                        <td colSpan={5}>
                          <div className="bv-308h-panel">
                            {!row.unzipTaskId ? (
                              <div style={{ fontSize: 12, color: '#5b6e72', padding: '6px 4px' }}>
                                {row.bidTask?.error_msg
                                  ? `任务说明：${row.bidTask.error_msg}`
                                  : '该任务尚未完成解压（待本机 bidbot 客户端拉取上传后自动展开子文件）。'}
                              </div>
                            ) : isLoadingSub ? (
                              <div style={{ fontSize: 12, color: '#5b6e72', padding: '6px 4px' }}>
                                正在加载解压文件清单…
                              </div>
                            ) : onlyFiles.length === 0 ? (
                              <div style={{ fontSize: 12, color: '#5b6e72', padding: '6px 4px' }}>
                                暂无子文件
                              </div>
                            ) : (
                              onlyFiles.map((f) => (
                                <button
                                  type="button"
                                  key={f.path || f.name}
                                  onClick={() =>
                                    onOpenPreview({
                                      title: f.name,
                                      rawUrl: buildUnzipFileRawUrl(row.unzipTaskId!, f.path, true),
                                      downloadUrl: buildUnzipFileDownloadUrl(
                                        row.unzipTaskId!,
                                        f.path,
                                      ),
                                      fileSize: f.size,
                                    })
                                  }
                                >
                                  <span>{f.path || f.name}</span>
                                  <span>{f.size || '—'}</span>
                                  <span>预览原件</span>
                                </button>
                              ))
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {confirmDelete && (
        <div
          className="bvp-react-dialog-backdrop"
          onClick={() => setConfirmDelete(null)}
        >
          <dialog
            open
            className="bv-308h-confirm"
            aria-label="删除下载记录"
            onClick={(e) => e.stopPropagation()}
          >
            <strong>删除这条下载记录？</strong>
            <p>{confirmDelete.title}</p>
            <form
              method="dialog"
              onSubmit={(e) => {
                e.preventDefault();
                void handleDeleteConfirmed();
              }}
            >
              <button type="button" onClick={() => setConfirmDelete(null)}>
                取消
              </button>
              <button type="submit">确认删除</button>
            </form>
          </dialog>
        </div>
      )}
    </div>
  );
};
