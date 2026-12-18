import React, { useEffect, useRef, useState } from 'react';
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
import type {
  BidDownloadTask,
  PortalConfig,
  PortalUser,
  UKeyProbeResult,
  UnzipFileEntry,
  UnzipTask,
  WorkbenchHandoffRequest,
} from '../types/api';
import { downloadStatusBadgeClass, formatBytes } from '../utils/format';

interface DownloadExtractPageProps {
  user: PortalUser | null;
  config: PortalConfig | null;
  ukeyProbe: UKeyProbeResult | null;
  probing: boolean;
  bidTasks: BidDownloadTask[];
  unzipTasks: UnzipTask[];
  loading: boolean;
  onRecheckUKey: () => void;
  onRefreshTasks: () => void;
  onOpenLogin: () => void;
  onOpenUKeySettings: () => void;
  onOpenHandoff: (payload: WorkbenchHandoffRequest) => void;
  onOpenPreview: (target: PreviewTarget) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

export const DownloadExtractPage: React.FC<DownloadExtractPageProps> = ({
  user,
  config,
  ukeyProbe,
  probing,
  bidTasks,
  unzipTasks,
  loading,
  onRecheckUKey,
  onRefreshTasks,
  onOpenLogin,
  onOpenUKeySettings,
  onOpenHandoff,
  onOpenPreview,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [uploading, setUploading] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [filesCache, setFilesCache] = useState<Record<number, UnzipFileEntry[]>>({});
  const [loadingFilesFor, setLoadingFilesFor] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 有进行中任务时每 4 秒自动轮询一次
  useEffect(() => {
    if (!user) return;
    const hasActive =
      bidTasks.some((t) => t.status === 'pending' || t.status === 'processing') ||
      unzipTasks.some((t) => t.status === 'processing');
    if (!hasActive) return;
    const timer = window.setInterval(() => {
      onRefreshTasks();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [user, bidTasks, unzipTasks, onRefreshTasks]);

  const loadFilesForUnzip = async (unzipTaskId: number) => {
    setLoadingFilesFor(unzipTaskId);
    try {
      const res = await fetchUnzipTaskFiles(unzipTaskId);
      setFilesCache((prev) => ({ ...prev, [unzipTaskId]: res.files || [] }));
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '加载解压文件清单失败', 'error');
    } finally {
      setLoadingFilesFor(null);
    }
  };

  const toggleExpand = (rowKey: string, unzipTaskId: number | null) => {
    if (expandedKey === rowKey) {
      setExpandedKey(null);
      return;
    }
    setExpandedKey(rowKey);
    if (unzipTaskId) {
      void loadFilesForUnzip(unzipTaskId);
    }
  };

  const handleUploadArchive = async (file: File) => {
    if (!user) {
      onOpenLogin();
      return;
    }
    setUploading(true);
    try {
      const res = await uploadLocalArchive(file);
      onNotify(res.message || '压缩包上传成功，正在后台递归解压…', 'success');
      onRefreshTasks();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '上传压缩包失败', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleRetryBidTask = async (taskId: number) => {
    try {
      await retryBidDownloadTask(taskId);
      onNotify(`标书下载任务 #${taskId} 已重置为待下载 (pending)`, 'success');
      onRefreshTasks();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '重试失败', 'error');
    }
  };

  const handleRetryUnzip = async (taskId: number) => {
    try {
      await retryBidDownloadUnzip(taskId);
      onNotify(`标书下载任务 #${taskId} 已重新发起解压`, 'success');
      onRefreshTasks();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '重新解压失败', 'error');
    }
  };

  const handleDeleteBidTask = async (taskId: number) => {
    try {
      await deleteBidDownloadTask(taskId);
      onNotify(`标书下载任务 #${taskId} 已删除`, 'info');
      onRefreshTasks();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除失败', 'error');
    }
  };

  const handleDeleteUnzipTask = async (taskId: number) => {
    try {
      await deleteUnzipTask(taskId);
      onNotify(`解压任务 #${taskId} 已删除`, 'info');
      onRefreshTasks();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '删除失败', 'error');
    }
  };

  const q = search.trim().toLowerCase();
  const filteredBidTasks = bidTasks.filter(
    (t) =>
      !q ||
      [t.project_name, t.project_code, t.lot_code, t.lot_name, t.package_name, t.zip_filename]
        .join(' ')
        .toLowerCase()
        .includes(q),
  );
  const filteredUnzipTasks = unzipTasks.filter(
    (t) => !q || t.original_filename.toLowerCase().includes(q),
  );

  const latestClient = config?.latest_client;

  const renderExtractedFilesPanel = (unzipTaskId: number) => {
    if (loadingFilesFor === unzipTaskId) {
      return <div className="bvp-loading-line">正在读取解压文件目录…</div>;
    }
    const entries = (filesCache[unzipTaskId] || []).filter((f) => f.type === 'file');
    if (entries.length === 0) {
      return (
        <div className="bvp-subpanel-empty">
          暂无解压文件（若任务仍在解压中，请稍候点击刷新）。
          <button
            type="button"
            className="bvp-link-btn"
            onClick={() => void loadFilesForUnzip(unzipTaskId)}
          >
            重新加载清单
          </button>
        </div>
      );
    }
    return (
      <div className="bvp-subfiles-list">
        {entries.map((entry) => (
          <div key={entry.path} className="bvp-subfile-row">
            <span className="bvp-subfile-path">{entry.path}</span>
            <span className="bvp-subfile-size">{entry.size}</span>
            <div className="bvp-subfile-acts">
              <button
                type="button"
                className="bvp-link-btn"
                onClick={() =>
                  onOpenPreview({
                    title: entry.name,
                    rawUrl: buildUnzipFileRawUrl(unzipTaskId, entry.path),
                    downloadUrl: buildUnzipFileDownloadUrl(unzipTaskId, entry.path),
                  })
                }
              >
                预览原件
              </button>
              <a
                href={buildUnzipFileDownloadUrl(unzipTaskId, entry.path)}
                className="bvp-link-btn"
              >
                下载
              </a>
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="bvp-tools-page">
      <div className="bvp-wrap">
        {/* 顶部助手与 UKey 实时状态栏 */}
        <div className="bvp-workbar">
          <div className="bvp-workbar-item">
            <strong>Windows 标书下载助手 {latestClient ? `v${latestClient.version}` : 'v1.0.4'}</strong>
            <span className={`bvp-pill-state ${ukeyProbe?.daemonReachable ? 'is-ongoing' : 'is-warn'}`}>
              {ukeyProbe?.daemonReachable ? 'UTCDaemon 在线' : '未检测到本机中间件'}
            </span>
          </div>

          <div className="bvp-workbar-item">
            <div>
              <strong>UKey 电子钥匙</strong>{' '}
              <span className={`bvp-pill-state ${ukeyProbe?.ukeyDetected ? 'is-ongoing' : 'is-ended'}`}>
                {ukeyProbe?.ukeyDetected ? '已插入 · 证书就绪' : '未检测到 UKey'}
              </span>
            </div>
            <p>
              {ukeyProbe?.certSubject
                ? `证书：${ukeyProbe.certSubject}`
                : '请将国网电子钥匙插接在当前办公电脑 USB 口并启动 bidbot 下载助手'}
            </p>
          </div>

          <div className="bvp-workbar-acts">
            <button
              type="button"
              className="bvp-btn bvp-btn--secondary bvp-btn--xs"
              onClick={onRecheckUKey}
              disabled={probing}
            >
              {probing ? '检测中…' : '检测本机 UKey'}
            </button>
            {latestClient && latestClient.file_available ? (
              <a href={latestClient.download_url} className="bvp-btn bvp-btn--secondary bvp-btn--xs">
                下载助手安装包
              </a>
            ) : null}
            <button
              type="button"
              className="bvp-btn bvp-btn--primary bvp-btn--xs"
              onClick={onOpenUKeySettings}
            >
              账号与助手设置
            </button>
          </div>
        </div>

        {/* 标题与搜索/上传工具栏 */}
        <div className="bvp-dl-head">
          <div>
            <h1>
              已下载招标文件（自动解压）
              <span className="bvp-count-chip">{bidTasks.length + unzipTasks.length}</span>
            </h1>
            <p>
              经办公电脑端 UKey 认证并由 <code>bidbot</code> 回传的标书包会自动递归解压；也可直接导入本地 <code>.zip/.rar/.7z</code> 压缩包。
            </p>
          </div>

          <div className="bvp-dl-tools">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索项目名称 / 编号 / 分包 / 文件名…"
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.rar,.7z,.tar,.gz"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadArchive(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="bvp-btn bvp-btn--outline bvp-btn--sm"
              disabled={uploading}
              onClick={() => (user ? fileInputRef.current?.click() : onOpenLogin())}
            >
              {uploading ? '上传解压中…' : '导入本地压缩包'}
            </button>
            <button
              type="button"
              className="bvp-btn bvp-btn--secondary bvp-btn--sm"
              disabled={loading || !user}
              onClick={onRefreshTasks}
            >
              {loading ? '刷新中…' : '刷新队列'}
            </button>
          </div>
        </div>

        {!user ? (
          <div className="bvp-table-card">
            <div className="bvp-empty-box">
              <h4>请先登录企业账号查看下载与解压队列</h4>
              <p>后端标书下载任务（BidDownloadTask）与解压任务（UnzipTask）严格按企业（enterprise_id）隔离。</p>
              <button type="button" className="bvp-btn bvp-btn--primary" onClick={onOpenLogin}>
                立即登录
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 区块一：UKey 标书下载任务（BidDownloadTask） */}
            <section className="bvp-dl-section">
              <div className="bvp-dl-sec-title">
                <h2>国网 UKey 标书下载任务（/api/bid-download/tasks）</h2>
                <span>共 {filteredBidTasks.length} 条</span>
              </div>

              <div className="bvp-table-card">
                <table className="bvp-table">
                  <thead>
                    <tr>
                      <th>项目 / 标包信息</th>
                      <th style={{ width: 145 }}>标书包大小</th>
                      <th style={{ width: 155 }}>创建时间</th>
                      <th style={{ width: 115 }}>状态</th>
                      <th style={{ width: 340, textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredBidTasks.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="bvp-td-center">
                          暂无标书下载任务，可前往「标讯大厅」点击「下载并解压」派发任务
                        </td>
                      </tr>
                    ) : (
                      filteredBidTasks.map((t) => {
                        const rowKey = `bd-${t.id}`;
                        const isOpen = expandedKey === rowKey;
                        return (
                          <React.Fragment key={rowKey}>
                            <tr>
                              <td>
                                <div className="bvp-dl-title">
                                  <strong>{t.project_name || t.project_code}</strong>
                                </div>
                                <div className="bvp-dl-meta">
                                  <code>{t.project_code}</code>
                                  {t.lot_code && <span>{t.lot_code}</span>}
                                  {t.lot_name && <span>{t.lot_name}</span>}
                                  {t.package_name && <span>分包：{t.package_name}</span>}
                                </div>
                                {t.error_msg && <div className="bvp-bucket-err">{t.error_msg}</div>}
                              </td>
                              <td className="bvp-mono">
                                {t.zip_size > 0 ? formatBytes(t.zip_size) : '-'}
                              </td>
                              <td className="bvp-mono">{t.request_time || '-'}</td>
                              <td>
                                <span className={`bvp-status-pill ${downloadStatusBadgeClass(t.status)}`}>
                                  {t.status_text}
                                </span>
                              </td>
                              <td>
                                <div className="bvp-row-ops">
                                  {t.unzip_task_id && (
                                    <button
                                      type="button"
                                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                                      onClick={() => toggleExpand(rowKey, t.unzip_task_id)}
                                    >
                                      {isOpen ? '收起文件' : '展开文件'}
                                    </button>
                                  )}
                                  {t.unzip_task_id && (
                                    <a
                                      href={buildBidTaskExtractedZipUrl(t.id)}
                                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                                    >
                                      下载解压包
                                    </a>
                                  )}
                                  {t.zip_filename && !t.unzip_task_id && (
                                    <button
                                      type="button"
                                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                                      onClick={() => void handleRetryUnzip(t.id)}
                                    >
                                      重新解压
                                    </button>
                                  )}
                                  {t.zip_filename && (
                                    <a
                                      href={buildBidTaskRawZipUrl(t.id)}
                                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                                    >
                                      原 ZIP
                                    </a>
                                  )}
                                  {(t.status === 'failed' || t.status === 'partial_success') && (
                                    <button
                                      type="button"
                                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                                      onClick={() => void handleRetryBidTask(t.id)}
                                    >
                                      重试
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="bvp-btn bvp-btn--primary bvp-btn--xs"
                                    onClick={() =>
                                      onOpenHandoff({
                                        notice_id: t.notice_id,
                                        lot_code: t.lot_code,
                                        lot_name: t.lot_name,
                                        package_name: t.package_name,
                                        bid_download_task_id: t.id,
                                        unzip_task_id: t.unzip_task_id,
                                      })
                                    }
                                  >
                                    去投标 &rarr;
                                  </button>
                                  <button
                                    type="button"
                                    className="bvp-btn bvp-btn--danger-ghost bvp-btn--xs"
                                    onClick={() => void handleDeleteBidTask(t.id)}
                                  >
                                    删除
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {isOpen && t.unzip_task_id && (
                              <tr className="bvp-expand-row">
                                <td colSpan={5}>{renderExtractedFilesPanel(t.unzip_task_id)}</td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 区块二：本地上传解压任务（UnzipTask） */}
            <section className="bvp-dl-section">
              <div className="bvp-dl-sec-title">
                <h2>本地上传解压记录（/api/unzip/tasks）</h2>
                <span>共 {filteredUnzipTasks.length} 条</span>
              </div>

              <div className="bvp-table-card">
                <table className="bvp-table">
                  <thead>
                    <tr>
                      <th>压缩包文件名</th>
                      <th style={{ width: 155 }}>文件数 / 大小</th>
                      <th style={{ width: 155 }}>上传时间</th>
                      <th style={{ width: 115 }}>状态</th>
                      <th style={{ width: 300, textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUnzipTasks.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="bvp-td-center">
                          暂无本地上传解压记录，可点击右上角「导入本地压缩包」自动递归解压
                        </td>
                      </tr>
                    ) : (
                      filteredUnzipTasks.map((u) => {
                        const rowKey = `uz-${u.id}`;
                        const isOpen = expandedKey === rowKey;
                        return (
                          <React.Fragment key={rowKey}>
                            <tr>
                              <td>
                                <strong>{u.original_filename}</strong>
                                {u.error_msg && <div className="bvp-bucket-err">{u.error_msg}</div>}
                              </td>
                              <td className="bvp-mono">
                                {u.file_count} 份 · {u.archive_size}
                              </td>
                              <td className="bvp-mono">{u.upload_time}</td>
                              <td>
                                <span className={`bvp-status-pill ${downloadStatusBadgeClass(u.status)}`}>
                                  {u.status_text}
                                </span>
                              </td>
                              <td>
                                <div className="bvp-row-ops">
                                  {u.status === 'completed' && (
                                    <button
                                      type="button"
                                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                                      onClick={() => toggleExpand(rowKey, u.id)}
                                    >
                                      {isOpen ? '收起文件' : '展开文件'}
                                    </button>
                                  )}
                                  {u.status === 'completed' && (
                                    <a
                                      href={buildUnzipDownloadAllUrl(u.id)}
                                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                                    >
                                      打包下载
                                    </a>
                                  )}
                                  <button
                                    type="button"
                                    className="bvp-btn bvp-btn--primary bvp-btn--xs"
                                    onClick={() =>
                                      onOpenHandoff({
                                        unzip_task_id: u.id,
                                      })
                                    }
                                  >
                                    去投标 &rarr;
                                  </button>
                                  <button
                                    type="button"
                                    className="bvp-btn bvp-btn--danger-ghost bvp-btn--xs"
                                    onClick={() => void handleDeleteUnzipTask(u.id)}
                                  >
                                    删除
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {isOpen && (
                              <tr className="bvp-expand-row">
                                <td colSpan={5}>{renderExtractedFilesPanel(u.id)}</td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
};
