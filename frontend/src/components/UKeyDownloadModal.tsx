import React, { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { createBidDownloadTask, createBidDownloadTasksBatch } from '../api/portal';
import { ProtoIcon } from './ProtoIcons';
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
  onCreated: (count: number, firstTask?: BidDownloadTask) => void;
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
  const [errorMsg, setErrorMsg] = useState('');
  const recheckRef = useRef(onRecheckUKey);
  recheckRef.current = onRecheckUKey;

  useEffect(() => {
    if (open) {
      setErrorMsg('');
      recheckRef.current();
    }
  }, [open]);

  if (!open || !target) return null;

  const version = config?.latest_client?.version || '1.0.4';
  const installerUrl = config?.latest_client?.download_url || '';
  const installerAvailable = Boolean(config?.latest_client?.file_available && installerUrl);
  const daemonOk = Boolean(ukeyProbe?.daemonReachable);
  const keyOk = Boolean(ukeyProbe?.ukeyDetected);
  const canCreate = Boolean(user) && !user?.is_super_admin;

  const handleSubmit = async () => {
    setErrorMsg('');
    if (!user) {
      onOpenLogin('创建国网标书下载任务前，请先登录企业账号');
      return;
    }
    if (user.is_super_admin) {
      setErrorMsg('系统管理员为只读视图，请切换企业账号创建标书下载任务');
      return;
    }

    setSubmitting(true);
    try {
      if (target.batch_all_lots && !target.lot_id && !target.lot_code) {
        const res = await createBidDownloadTasksBatch(target.notice_id);
        onCreated(res.count || res.task_ids?.length || 1);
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
      setErrorMsg(err instanceof ApiError ? err.message : '创建标书下载任务失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      id="bv261-ukey-modal-overlay"
      className="bv261-overlay is-open"
      onClick={onClose}
    >
      <div
        className="bv261-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bv261-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bv261-head">
          <div className="bv261-head-left">
            <span className="bv261-head-ic">
              <ProtoIcon name="key" size={18} />
            </span>
            <div>
              <h3 className="bv261-title" id="bv261-modal-title">
                电子钥匙（UKey）检测与标书下载派发
              </h3>
              <p className="bv261-sub">
                拉取国网招采加密采购文件前，仅通过只读 GetCertList 检测本机 UTCDaemon 与电子钥匙状态
              </p>
            </div>
          </div>
          <button type="button" className="bv261-close" title="关闭" onClick={onClose}>
            &times;
          </button>
        </div>

        <div className="bv261-body">
          <div className="bv261-target">
            <span className="bv261-target-name">
              {target.project_name}
              {target.lot_name ? ` · ${target.lot_name}` : ''}
              {target.package_name ? ` / ${target.package_name}` : ''}
            </span>
            <code className="bv-code-pill">{target.project_code || '-'}</code>
          </div>

          <div className="bv261-step">
            <div className="bv261-step-hd">
              <span className="bv261-step-title">
                <span className="bv261-step-num">步骤 1</span>
                环境与硬件只读检测（127.0.0.1:58902）
              </span>
            </div>

            <div className={`bv261-chk ${daemonOk ? 'is-ok' : 'is-warn'}`}>
              <div className="bv261-chk-main">
                <span className="bv261-chk-lbl">
                  <ProtoIcon name={daemonOk ? 'checkCircle' : 'alert'} size={14} />
                  <span>
                    弈举标书下载助手（Windows v{version}） ·{' '}
                    {probing
                      ? '正在检测本机 UTCDaemon…'
                      : daemonOk
                        ? '本机 UTCDaemon 服务已就绪'
                        : '未检测到本机 UTCDaemon 服务'}
                  </span>
                </span>
              </div>
              {!daemonOk && (
                <div className="bv261-chk-acts">
                  <button
                    type="button"
                    className="bv261-mini-btn"
                    onClick={() => {
                      if (installerAvailable) {
                        window.open(installerUrl, '_blank', 'noopener,noreferrer');
                      } else {
                        onOpenUKeySettings();
                      }
                    }}
                  >
                    <ProtoIcon name="download" size={12} />
                    <span>下载安装包 (.exe)</span>
                  </button>
                  <button
                    type="button"
                    className="bv261-mini-btn bv261-mini-btn--accent"
                    disabled={probing}
                    onClick={onRecheckUKey}
                  >
                    重新检测
                  </button>
                </div>
              )}
            </div>

            <div className={`bv261-chk ${keyOk ? 'is-ok' : 'is-missing'}`}>
              <div className="bv261-chk-main">
                <span className="bv261-chk-lbl">
                  <ProtoIcon name={keyOk ? 'checkCircle' : 'alert'} size={14} />
                  <span>
                    {keyOk
                      ? `已识别电子钥匙：${ukeyProbe?.certSubject || '国网数字证书'}`
                      : ukeyProbe?.message ||
                        '未检测到电子钥匙（UKey），请插入国网 UKey 后重新检测'}
                  </span>
                </span>
              </div>
              <div className="bv261-chk-acts">
                <button
                  type="button"
                  className="bv261-mini-btn bv261-mini-btn--accent"
                  disabled={probing}
                  onClick={onRecheckUKey}
                >
                  <ProtoIcon name="refresh" size={12} />
                  <span>{probing ? '检测中…' : '重新检测 UKey'}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="bv261-step">
            <div className="bv261-step-hd">
              <span className="bv261-step-title">
                <span className="bv261-step-num">步骤 2</span>
                安全派发至本机下载助手（网页不收集 PIN / 密码）
              </span>
            </div>
            <div className="bv-ukey-sec-note" style={{ marginTop: 4 }}>
              <ProtoIcon name="shieldCheck" size={16} />
              <span>
                为防止锁卡与口令泄露，网页端仅调用只读 <code>GetCertList</code> 并在后端创建待领任务；
                ECP 登录密码与 UKey PIN 码均仅在本机 <code>bidbot</code> 桌面助手内填写，由助手轮询领取、自动拉取并回传递归解压。
              </span>
            </div>
          </div>

          {!user && (
            <div className="bv261-alert is-show" role="alert">
              尚未登录企业账号，请先登录后再创建企业标书下载任务。
            </div>
          )}

          {errorMsg && (
            <div className="bv261-alert is-show" role="alert">
              {errorMsg}
            </div>
          )}
        </div>

        <div className="bv261-foot">
          <div className="bv261-presets">
            <button
              type="button"
              className="bv261-pill"
              onClick={onOpenUKeySettings}
            >
              配置助手与 UTCDaemon 地址
            </button>
          </div>
          <div className="bv261-foot-btns">
            <button
              type="button"
              className="bv260-btn bv260-btn--detail"
              onClick={onClose}
            >
              取消
            </button>
            {!user ? (
              <button
                type="button"
                className="bv260-btn bv260-btn--bid"
                style={{ padding: '0 14px' }}
                onClick={() =>
                  onOpenLogin('创建国网标书下载任务前，请先登录企业账号')
                }
              >
                去登录企业账号
              </button>
            ) : (
              <button
                type="button"
                className="bv260-btn bv260-btn--bid"
                id="bv261-submit-btn"
                style={{ padding: '0 14px' }}
                disabled={submitting || !canCreate}
                onClick={() => void handleSubmit()}
              >
                <ProtoIcon name="key" size={13} />
                <span>
                  {submitting
                    ? '正在创建任务…'
                    : keyOk
                      ? '创建下载任务并由助手自动解压'
                      : '仍先排队创建下载任务'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
