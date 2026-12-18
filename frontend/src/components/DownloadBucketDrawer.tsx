import React, { useState } from 'react';
import { openLocalFolder } from '../api/ukey';
import { ProtoIcon } from './ProtoIcons';
import type { BidbotBridgeStatus, LocalDownloadTask } from '../types/api';

interface DownloadBucketDrawerProps {
  open: boolean;
  bidbotStatus: BidbotBridgeStatus;
  localTasks: LocalDownloadTask[];
  downloadDir: string;
  loading: boolean;
  onRefresh: () => void;
  onNavigateDownloads: () => void;
  onOpenUKeySettings: () => void;
  onStartBidFromLocalTask: (task: LocalDownloadTask) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
  onClose: () => void;
}

export const DownloadBucketDrawer: React.FC<DownloadBucketDrawerProps> = ({
  open,
  bidbotStatus,
  localTasks,
  downloadDir,
  loading,
  onRefresh,
  onNavigateDownloads,
  onOpenUKeySettings,
  onStartBidFromLocalTask,
  onNotify,
  onClose,
}) => {
  const [openingId, setOpeningId] = useState<string | null>(null);
  const totalCount = localTasks.length;
  const effectiveDir =
    downloadDir ||
    bidbotStatus.download_dir ||
    bidbotStatus.default_download_dir ||
    '下载\\弈举招标文件';

  const handleOpenFolder = async (params: { task_id?: string; open_root?: boolean }, key: string) => {
    setOpeningId(key);
    try {
      const res = await openLocalFolder(params);
      onNotify(`已打开本地文件夹：${res.path}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '打开本地文件夹失败', 'error');
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <div
      id="bv-download-bucket-overlay"
      className={`bv-bucket-drawer-overlay${open ? ' is-open' : ''}`}
      aria-hidden={!open}
      onClick={onClose}
    >
      <aside
        className="bv-bucket-drawer"
        id="bv-download-bucket-drawer"
        role="dialog"
        aria-label="已下载招标文件（自动解压到本地）"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bv-bucket-drawer-header">
          <div className="bv-bucket-head-left">
            <span className="bv-bucket-head-icon">
              <ProtoIcon name="inbox" size={18} />
            </span>
            <div>
              <div className="bv-bucket-head-title-row">
                <h3 className="bv-bucket-head-title">已下载招标文件（自动解压）</h3>
                <span className="bv-bucket-head-badge" id="bv-bucket-drawer-count">
                  {totalCount}
                </span>
              </div>
              <p className="bv-aux-meta" title={effectiveDir}>
                保存路径：{effectiveDir}
              </p>
            </div>
          </div>

          <div className="bv-bucket-head-right">
            <button
              type="button"
              className="bv-bucket-cfg-btn"
              id="bucket-open-settings-btn"
              title="修改 UKey 信息与标书保存路径"
              onClick={onOpenUKeySettings}
            >
              <ProtoIcon name="settings" size={13} />
              <span>路径与 UKey 设置</span>
            </button>
            <button
              type="button"
              className="bv-bucket-close-btn"
              id="bucket-close-btn"
              title="关闭已下载招标文件抽屉"
              onClick={onClose}
            >
              <ProtoIcon name="close" size={16} />
            </button>
          </div>
        </div>

        <div className="bv-bucket-drawer-body" id="bv-bucket-drawer-body">
          {!bidbotStatus.reachable ? (
            <div className="bv-bucket-empty">
              <ProtoIcon name="inbox" size={26} />
              <div className="bv-bucket-empty-title">未检测到运行中的本地投标助手</div>
              <p className="bv-aux-meta">请启动本机「弈举标书下载助手」后查看自动解压到本地的招标文件</p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ marginTop: 12 }}
                onClick={onOpenUKeySettings}
              >
                唤起 / 配置投标助手
              </button>
            </div>
          ) : loading && totalCount === 0 ? (
            <div className="bv-bucket-empty">
              <p className="bv-aux-meta">正在读取本机下载记录…</p>
            </div>
          ) : totalCount === 0 ? (
            <div className="bv-bucket-empty">
              <ProtoIcon name="inbox" size={26} />
              <div className="bv-bucket-empty-title">本机暂无已下载招标文件</div>
              <p className="bv-aux-meta">在标讯大厅点击「免费下载并解压」，助手会自动解压到本地目录</p>
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleOpenFolder({ open_root: true }, '__root__')}
                >
                  打开保存目录
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    onClose();
                    onNavigateDownloads();
                  }}
                >
                  进入下载与解压页
                </button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onRefresh}
                  >
                    <ProtoIcon name="refresh" size={13} />
                    <span>刷新</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={openingId === '__root__'}
                    onClick={() => void handleOpenFolder({ open_root: true }, '__root__')}
                  >
                    <ProtoIcon name="folder" size={13} />
                    <span>打开保存目录</span>
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    onClose();
                    onNavigateDownloads();
                  }}
                >
                  进入完整管理页 →
                </button>
              </div>

              {localTasks.map((t) => {
                const isDone = t.status === 'completed';
                const statusLabel =
                  t.status === 'completed'
                    ? `已解压 ${t.file_count} 份`
                    : t.status === 'running'
                      ? '下载解压中…'
                      : t.status === 'pending'
                        ? '排队中'
                        : '下载失败';
                return (
                  <article className="bv-bucket-card" key={t.task_id}>
                    <div className="bv-bucket-card-top">
                      <div className="bv-bucket-card-title">{t.notice_title || t.project_code}</div>
                      <span className="bv-bucket-status-pill">
                        <ProtoIcon name={isDone ? 'checkCircle' : 'clock'} size={12} />
                        <span>{statusLabel}</span>
                      </span>
                    </div>
                    <div className="bv-bucket-card-meta">
                      <code className="bv-code-pill">{t.project_code || '-'}</code>
                      {(t.lot_name || t.package_name) && (
                        <span className="bv-bucket-lot-txt">
                          {[t.lot_name, t.package_name].filter(Boolean).join(' / ')}
                        </span>
                      )}
                      <span className="bv-aux-meta">
                        {isDone ? `${t.total_size_text} · ` : ''}
                        {t.completed_at || t.created_at}
                      </span>
                    </div>
                    <div className="bv-bucket-card-actions">
                      {isDone && t.output_dir && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={openingId === t.task_id}
                          onClick={() => void handleOpenFolder({ task_id: t.task_id }, t.task_id)}
                        >
                          <ProtoIcon name="folder" size={14} />
                          <span>{openingId === t.task_id ? '打开中…' : '打开本地文件夹'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          onClose();
                          onStartBidFromLocalTask(t);
                        }}
                      >
                        <span>去弈举工作台写标书</span>
                        <ProtoIcon name="external" size={13} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </>
          )}
        </div>
      </aside>
    </div>
  );
};
