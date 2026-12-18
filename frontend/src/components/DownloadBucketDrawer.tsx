import React from 'react';
import {
  buildBidTaskExtractedZipUrl,
  buildBidTaskRawZipUrl,
  buildUnzipDownloadAllUrl,
} from '../api/portal';
import type { BidDownloadTask, PortalUser, UnzipTask } from '../types/api';
import { downloadStatusBadgeClass, formatBytes } from '../utils/format';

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
  if (!open) return null;

  return (
    <div className="bvp-drawer-overlay" role="dialog" aria-modal="true" aria-label="已下载招标文件">
      <div className="bvp-drawer">
        <div className="bvp-drawer-head">
          <div>
            <h3>已下载招标文件（自动解压）</h3>
            <p>实时同步后端企业下载任务（BidDownloadTask）与本地上传解压任务（UnzipTask）</p>
          </div>
          <button type="button" className="bvp-modal-close" onClick={onClose} aria-label="关闭">
            &times;
          </button>
        </div>

        <div className="bvp-drawer-toolbar">
          <button type="button" className="bvp-btn bvp-btn--secondary bvp-btn--xs" onClick={onRefresh} disabled={loading || !user}>
            {loading ? '刷新中…' : '刷新列表'}
          </button>
          <button type="button" className="bvp-btn bvp-btn--secondary bvp-btn--xs" onClick={onOpenUKeySettings}>
            UKey 与助手设置
          </button>
          <button
            type="button"
            className="bvp-btn bvp-btn--primary bvp-btn--xs"
            onClick={() => {
              onClose();
              onNavigateDownloads();
            }}
          >
            打开完整管理页 &rarr;
          </button>
        </div>

        <div className="bvp-drawer-body">
          {!user ? (
            <div className="bvp-empty-box">
              <h4>登录后查看企业下载与解压文件</h4>
              <p>下载任务按企业隔离（enterprise_id），请先登录企业账号查看实时队列与解压结果。</p>
              <button
                type="button"
                className="bvp-btn bvp-btn--primary"
                onClick={() => {
                  onClose();
                  onOpenLogin();
                }}
              >
                立即登录
              </button>
            </div>
          ) : bidTasks.length === 0 && unzipTasks.length === 0 ? (
            <div className="bvp-empty-box">
              <h4>暂无下载或解压记录</h4>
              <p>可在标讯大厅点击「下载并解压」向下载助手派单，或在「下载与解压」页直接上传本地招标压缩包。</p>
            </div>
          ) : (
            <div className="bvp-bucket-list">
              {bidTasks.map((task) => (
                <article key={`bd-${task.id}`} className="bvp-bucket-card">
                  <div className="bvp-bucket-card-top">
                    <strong>{task.project_name || task.project_code}</strong>
                    <span className={`bvp-status-pill ${downloadStatusBadgeClass(task.status)}`}>
                      {task.status_text}
                    </span>
                  </div>
                  <div className="bvp-bucket-meta">
                    <code>{task.project_code || '-'}</code>
                    {task.lot_name && <span>{task.lot_name}</span>}
                    {task.package_name && <span>{task.package_name}</span>}
                    <span>{task.request_time}</span>
                    {task.zip_size > 0 && <span>{formatBytes(task.zip_size)}</span>}
                  </div>
                  {task.error_msg && <div className="bvp-bucket-err">{task.error_msg}</div>}
                  <div className="bvp-bucket-actions">
                    {task.unzip_task_id && (
                      <a
                        href={buildBidTaskExtractedZipUrl(task.id)}
                        className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                      >
                        下载解压包
                      </a>
                    )}
                    {task.zip_filename && (
                      <a
                        href={buildBidTaskRawZipUrl(task.id)}
                        className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                      >
                        下载原 ZIP
                      </a>
                    )}
                    <button
                      type="button"
                      className="bvp-btn bvp-btn--primary bvp-btn--xs"
                      onClick={() => {
                        onClose();
                        onStartBidFromBidTask(task);
                      }}
                    >
                      去投标 &rarr;
                    </button>
                  </div>
                </article>
              ))}

              {unzipTasks.map((task) => (
                <article key={`uz-${task.id}`} className="bvp-bucket-card">
                  <div className="bvp-bucket-card-top">
                    <strong>{task.original_filename}</strong>
                    <span className={`bvp-status-pill ${downloadStatusBadgeClass(task.status)}`}>
                      {task.status_text}
                    </span>
                  </div>
                  <div className="bvp-bucket-meta">
                    <span>本地上传解压 #{task.id}</span>
                    <span>{task.archive_size}</span>
                    <span>{task.file_count} 份文件</span>
                    <span>{task.upload_time}</span>
                  </div>
                  {task.error_msg && <div className="bvp-bucket-err">{task.error_msg}</div>}
                  <div className="bvp-bucket-actions">
                    {task.status === 'completed' && (
                      <a
                        href={buildUnzipDownloadAllUrl(task.id)}
                        className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                      >
                        打包下载全部
                      </a>
                    )}
                    <button
                      type="button"
                      className="bvp-btn bvp-btn--primary bvp-btn--xs"
                      onClick={() => {
                        onClose();
                        onStartBidFromUnzipTask(task);
                      }}
                    >
                      去投标 &rarr;
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
