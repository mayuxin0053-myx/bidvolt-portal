import React, { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { createBidDownloadTask, createBidDownloadTasksBatch } from '../api/portal';
import type {
  BidDownloadTask,
  PortalConfig,
  PortalUser,
  UKeyProbeResult,
} from '../types/api';

export interface UKeyDownloadTarget {
  notice_id: number;
  project_code: string;
  project_name: string;
  notice_type_name?: string;
  ended?: boolean;
  lot_id?: number | null;
  lot_code?: string;
  lot_name?: string;
  package_name?: string;
  batch_all_lots?: boolean;
}

interface UKeyDownloadModalProps {
  open: boolean;
  target: UKeyDownloadTarget | null;
  user: PortalUser | null;
  config: PortalConfig | null;
  ukeyProbe: UKeyProbeResult | null;
  probing: boolean;
  onRecheckUKey: () => void;
  onOpenLogin: (hint: string) => void;
  onOpenUKeySettings: () => void;
  onClose: () => void;
  onCreated: (tasksCount: number, firstTask?: BidDownloadTask) => void;
}

export const UKeyDownloadModal: React.FC<UKeyDownloadModalProps> = ({
  open,
  target,
  user,
  config,
  ukeyProbe,
  probing,
  onRecheckUKey,
  onOpenLogin,
  onOpenUKeySettings,
  onClose,
  onCreated,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setError('');
      onRecheckUKey();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open || !target) return null;

  const isBidNotice = !target.notice_type_name || target.notice_type_name.trim() === '招标公告';
  const isSuperAdmin = Boolean(user?.is_super_admin);
  const latestClient = config?.latest_client;

  const handleDispatchTask = async () => {
    setError('');
    if (!user) {
      onOpenLogin('创建 UKey 标书下载任务需要先登录企业账号（与桌面下载助手 bidbot 共用同一企业队列）。');
      return;
    }
    if (isSuperAdmin) {
      setError('系统管理员账号不参与投标，请切换企业管理员或企业成员账号后发起下载任务。');
      return;
    }
    if (!isBidNotice) {
      setError('当前后端规则仅「招标公告」支持创建 UKey 标书下载任务。');
      return;
    }
    if (target.ended) {
      setError('该公告招标文件获取时间已截止，无法创建下载任务。');
      return;
    }

    setSubmitting(true);
    try {
      if (target.batch_all_lots) {
        const res = await createBidDownloadTasksBatch(target.notice_id);
        onCreated(res.count);
      } else {
        const res = await createBidDownloadTask(target.notice_id, {
          lot_id: target.lot_id ?? undefined,
          lot_code: target.lot_code || '',
          lot_name: target.lot_name || '',
          package_name: target.package_name || '',
        });
        onCreated(1, res.task);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('派发标书下载任务失败，请检查网络连接');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bvp-modal-overlay" role="dialog" aria-modal="true" aria-label="电子钥匙检测与下载解压">
      <div className="bvp-modal">
        <div className="bvp-modal-head">
          <div className="bvp-modal-title-group">
            <span className="bvp-modal-ic">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4" />
              </svg>
            </span>
            <div>
              <h3>电子钥匙（UKey）检测与标书下载派单</h3>
              <p>通过本机 UTCDaemon 安全预检证书状态，并向企业下载队列下发真实下载任务供 bidbot 拉取回传与自动解压</p>
            </div>
          </div>
          <button type="button" className="bvp-modal-close" onClick={onClose} aria-label="关闭">
            &times;
          </button>
        </div>

        <div className="bvp-modal-body">
          <div className="bvp-target-box">
            <div>
              <strong>{target.project_name}</strong>
              <div className="bvp-target-sub">
                <span>项目编号：{target.project_code || '-'}</span>
                {target.lot_name && <span>分标：{target.lot_code ? `${target.lot_code} ` : ''}{target.lot_name}</span>}
                {target.package_name && <span>分包：{target.package_name}</span>}
                {target.batch_all_lots && <span>模式：按公告全部分标批量派单</span>}
              </div>
            </div>
          </div>

          <div className="bvp-step-card">
            <div className="bvp-step-head">
              <span className="bvp-step-tag">步骤 1</span>
              <strong>本机国网 UKey 中间件（UTCDaemon）实时检测</strong>
              <button
                type="button"
                className="bvp-link-btn"
                onClick={onRecheckUKey}
                disabled={probing}
              >
                {probing ? '检测中…' : '重新检测'}
              </button>
            </div>

            <div className={`bvp-check-row ${ukeyProbe?.ukeyDetected ? 'is-ok' : 'is-warn'}`}>
              <div className="bvp-check-main">
                <strong>
                  {probing
                    ? '正在请求本机 UTCDaemon GetCertList（不消耗 PIN 尝试次数）…'
                    : ukeyProbe?.ukeyDetected
                    ? '已检测到国网 UKey 电子钥匙'
                    : ukeyProbe?.daemonReachable
                    ? 'UTCDaemon 在线，但未检测到 UKey 证书'
                    : '未检测到本机 UTCDaemon 服务'}
                </strong>
                <p>{ukeyProbe?.message || '请确认已插入国网电子钥匙并启动优泰中间件与弈举下载助手。'}</p>
                {ukeyProbe?.certSubject && (
                  <div className="bvp-cert-pill">证书主体：{ukeyProbe.certSubject}</div>
                )}
              </div>
              <div className="bvp-check-acts">
                {latestClient && latestClient.file_available ? (
                  <a
                    href={latestClient.download_url}
                    className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                  >
                    下载助手 v{latestClient.version}
                  </a>
                ) : (
                  <button
                    type="button"
                    className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                    onClick={onOpenUKeySettings}
                  >
                    配置助手 / 导出 config.toml
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="bvp-step-card">
            <div className="bvp-step-head">
              <span className="bvp-step-tag">步骤 2</span>
              <strong>派发下载任务至企业队列（后端真实入库）</strong>
            </div>
            <p className="bvp-muted">
              点击下方按钮后，系统将调用后端 <code>POST /api/notices/{target.notice_id}/bid-download-tasks{target.batch_all_lots ? '/batch' : ''}</code> 创建 <code>pending</code> 状态任务。
              办公电脑上运行的 <code>bidbot</code> 下载助手会自动轮询领取、使用本地 UKey 登录国网 ECP 拉取加密招标包并回传，服务端随即自动递归解压。
            </p>
            {!ukeyProbe?.ukeyDetected && (
              <div className="bvp-banner bvp-banner--warn">
                提示：当前浏览器本机未检测到 UKey。如电子钥匙插在团队专用的下载电脑（已运行 <code>bidbot</code>）上，您仍可先提交任务排队，待该电脑自动领单下载。
              </div>
            )}
            {!user && (
              <div className="bvp-banner bvp-banner--info">
                当前为访客模式，创建下载任务前请先登录企业账号。
              </div>
            )}
            {error && (
              <div className="bvp-banner bvp-banner--error" role="alert">
                {error}
              </div>
            )}
          </div>
        </div>

        <div className="bvp-modal-foot">
          <button type="button" className="bvp-btn bvp-btn--secondary" onClick={onOpenUKeySettings}>
            UKey 与助手设置
          </button>
          <div className="bvp-modal-foot-right">
            <button type="button" className="bvp-btn bvp-btn--secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bvp-btn bvp-btn--primary"
              onClick={handleDispatchTask}
              disabled={submitting}
            >
              {submitting
                ? '正在提交任务…'
                : !user
                ? '登录并创建下载任务'
                : '创建下载任务并前往查看'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
