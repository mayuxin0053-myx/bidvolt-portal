import React from 'react';
import {
  buildBidTaskExtractedZipUrl,
  buildBidTaskRawZipUrl,
  buildUnzipDownloadAllUrl,
} from '../api/portal';
import { ProtoIcon } from './ProtoIcons';
import type { BidDownloadTask, PortalUser, UnzipTask } from '../types/api';

interface DownloadBucketDrawerProps {
  open: boolean;
  user: PortalUser | null;
  bidTasks: BidDownloadTask[];
  unzipTasks: UnzipTask[];
  loading: boolean;
  onRefresh: () => void;
  onOpenLogin: () => void;
  onNavigateDownloads: () => void;
  onOpenUKeySettings: () => void;
  onStartBidFromBidTask: (task: BidDownloadTask) => void;
  onStartBidFromUnzipTask: (task: UnzipTask) => void;
  onClose: () => void;
}

export const DownloadBucketDrawer: React.FC<DownloadBucketDrawerProps> = ({
  open,
  user,
  bidTasks,
  unzipTasks,
  loading,
  onRefresh,
  onOpenLogin,
  onNavigateDownloads,
  onOpenUKeySettings,
  onStartBidFromBidTask,
  onStartBidFromUnzipTask,
  onClose,
}) => {
  const totalCount = bidTasks.length + unzipTasks.length;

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
        aria-label="已下载招标文件（自动解压）"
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
              <p className="bv-aux-meta">下载助手已逐层解压采购文件包</p>
            </div>
          </div>

          <div className="bv-bucket-head-right">
            <button
              type="button"
              className="bv-bucket-cfg-btn"
              id="bucket-open-settings-btn"
              title="ECP 账号与 UKey 检测设置"
              onClick={onOpenUKeySettings}
            >
              <ProtoIcon name="settings" size={13} />
              <span>账号与 PIN 设置</span>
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
          {!user ? (
            <div className="bv-bucket-empty">
              <ProtoIcon name="inbox" size={26} />
              <div className="bv-bucket-empty-title">请先登录企业账号</div>
              <p className="bv-aux-meta">登录后可查看本企业通过 UKey 下载和本地上传解压的招标文件</p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ marginTop: 12 }}
                onClick={() => {
                  onClose();
                  onOpenLogin();
                }}
              >
                去登录
              </button>
            </div>
          ) : loading && totalCount === 0 ? (
            <div className="bv-bucket-empty">
              <p className="bv-aux-meta">正在加载已下载文件…</p>
            </div>
          ) : totalCount === 0 ? (
            <div className="bv-bucket-empty">
              <ProtoIcon name="inbox" size={26} />
              <div className="bv-bucket-empty-title">暂无已下载招标文件</div>
              <p className="bv-aux-meta">可前往招标公告下载或导入本地压缩包</p>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 10 }}
                onClick={() => {
                  onClose();
                  onNavigateDownloads();
                }}
              >
                前往下载与解压页
              </button>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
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
                  onClick={() => {
                    onClose();
                    onNavigateDownloads();
                  }}
                >
                  进入完整管理页 →
                </button>
              </div>

              {bidTasks.map((t) => (
                <article className="bv-bucket-card" key={`bid-${t.id}`}>
                  <div className="bv-bucket-card-top">
                    <div className="bv-bucket-card-title">
                      {t.project_name || t.zip_filename || `下载任务 #${t.id}`}
                    </div>
                    <span className="bv-bucket-status-pill">
                      <ProtoIcon name="checkCircle" size={12} />
                      <span>{t.status_text || t.status}</span>
                    </span>
                  </div>
                  <div className="bv-bucket-card-meta">
                    <code className="bv-code-pill">{t.project_code || '-'}</code>
                    {(t.lot_name || t.package_name) && (
                      <span className="bv-bucket-lot-txt">
                        {[t.lot_name, t.package_name].filter(Boolean).join(' / ')}
                      </span>
                    )}
                    <span className="bv-aux-meta">{t.complete_time || t.request_time}</span>
                  </div>
                  <div className="bv-bucket-card-actions">
                    {(t.status === 'completed' ||
                      t.status === 'partial_success' ||
                      t.status === 'completed_no_unzip') && (
                      <a
                        className="btn btn-secondary btn-sm"
                        href={
                          t.unzip_task_id
                            ? buildBidTaskExtractedZipUrl(t.id)
                            : buildBidTaskRawZipUrl(t.id)
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ProtoIcon name="download" size={14} />
                        <span>下载文件包</span>
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        onClose();
                        onStartBidFromBidTask(t);
                      }}
                    >
                      <span>去投标 &middot; 进入工作台</span>
                      <ProtoIcon name="external" size={13} />
                    </button>
                  </div>
                </article>
              ))}

              {unzipTasks.map((u) => (
                <article className="bv-bucket-card" key={`unzip-${u.id}`}>
                  <div className="bv-bucket-card-top">
                    <div className="bv-bucket-card-title">{u.original_filename}</div>
                    <span className="bv-bucket-status-pill">
                      <ProtoIcon name="checkCircle" size={12} />
                      <span>{u.status_text || u.status}</span>
                    </span>
                  </div>
                  <div className="bv-bucket-card-meta">
                    <code className="bv-code-pill">LOCAL</code>
                    <span className="bv-aux-meta">
                      {u.file_count} 份文件 &middot; {u.archive_size || '—'} &middot;{' '}
                      {u.complete_time || u.upload_time}
                    </span>
                  </div>
                  <div className="bv-bucket-card-actions">
                    {u.status === 'completed' && (
                      <a
                        className="btn btn-secondary btn-sm"
                        href={buildUnzipDownloadAllUrl(u.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ProtoIcon name="download" size={14} />
                        <span>下载解压后文件包</span>
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        onClose();
                        onStartBidFromUnzipTask(u);
                      }}
                    >
                      <span>去投标 &middot; 进入工作台</span>
                      <ProtoIcon name="external" size={13} />
                    </button>
                  </div>
                </article>
              ))}
            </>
          )}
        </div>
      </aside>
    </div>
  );
};
