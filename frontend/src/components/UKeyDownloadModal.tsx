import React, { useEffect, useRef, useState } from 'react';
import { createLocalDownloadTask, LocalBridgeError } from '../api/ukey';
import { ProtoIcon } from './ProtoIcons';
import type {
  BidbotBridgeStatus,
  LocalDownloadTask,
  PortalConfig,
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
  packages?: string[];
  batch_all_lots?: boolean;
}

interface UKeyDownloadModalProps {
  open: boolean;
  target: UKeyDownloadTarget | null;
  config: PortalConfig | null;
  ukeyProbe: UKeyProbeResult | null;
  bidbotStatus: BidbotBridgeStatus;
  probing: boolean;
  onRecheckUKey: () => void;
  onOpenBidbotSettings: () => void;
  onClose: () => void;
  onCreated: (task: LocalDownloadTask) => void;
}

export const UKeyDownloadModal: React.FC<UKeyDownloadModalProps> = ({
  open,
  target,
  config,
  ukeyProbe,
  bidbotStatus,
  probing,
  onRecheckUKey,
  onOpenBidbotSettings,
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

  const version = bidbotStatus.version || config?.latest_client?.version || '1.0.4';
  const daemonOk = Boolean(ukeyProbe?.daemonReachable);
  const keyOk = Boolean(ukeyProbe?.ukeyDetected);
  const helperReady = bidbotStatus.reachable && bidbotStatus.configured;
  const saveDirText =
    bidbotStatus.download_dir || bidbotStatus.default_download_dir || '下载\\弈举招标文件';

  const handleSubmit = async () => {
    setErrorMsg('');
    if (!helperReady) {
      onOpenBidbotSettings();
      return;
    }

    setSubmitting(true);
    try {
      const task = await createLocalDownloadTask({
        notice_id: target.notice_id,
        project_code: target.project_code,
        notice_title: target.project_name,
        lot_code: target.lot_code || '',
        lot_name: target.lot_name || '',
        package_name: target.package_name || '',
        packages: target.packages || [],
      });
      onCreated(task);
    } catch (err) {
      if (err instanceof LocalBridgeError && err.code === 'NOT_CONFIGURED') {
        setErrorMsg('本机投标助手尚未完成 UKey 与企业结算配置，请先保存配置后再下载。');
        onOpenBidbotSettings();
      } else {
        setErrorMsg(err instanceof Error ? err.message : '推送本机下载任务失败');
      }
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
                本机 UKey 直连下载并自动解压
              </h3>
              <p className="bv261-sub">
                无需登录工作台、无需上传云端；拉取完成后自动递归解压到本地文件夹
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
                本机投标助手与硬件状态检测
              </span>
            </div>

            <div className={`bv261-chk ${helperReady ? 'is-ok' : 'is-warn'}`}>
              <div className="bv261-chk-main">
                <span className="bv261-chk-lbl">
                  <ProtoIcon name={helperReady ? 'checkCircle' : 'alert'} size={14} />
                  <span>
                    弈举标书下载助手（Windows v{version}） ·{' '}
                    {helperReady
                      ? `本机直连就绪（${bidbotStatus.enterprise_name || bidbotStatus.user_name}）`
                      : bidbotStatus.reachable
                        ? '已运行但尚未完成 UKey 与企业结算配置'
                        : '未检测到运行中的本地投标助手'}
                  </span>
                </span>
              </div>
              <div className="bv261-chk-acts">
                <button
                  type="button"
                  className="bv261-mini-btn bv261-mini-btn--accent"
                  onClick={onOpenBidbotSettings}
                >
                  <ProtoIcon name="settings" size={12} />
                  <span>{helperReady ? '重新配置 UKey 信息' : '打开配置窗口'}</span>
                </button>
              </div>
            </div>

            <div className={`bv261-chk ${keyOk ? 'is-ok' : daemonOk ? 'is-warn' : 'is-missing'}`}>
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
                本地保存与自动解压路径
              </span>
            </div>

            <div className="bv261-chk is-ok">
              <div className="bv261-chk-main">
                <span className="bv261-chk-lbl">
                  <ProtoIcon name="folder" size={14} />
                  <span style={{ wordBreak: 'break-all' }} title={saveDirText}>
                    保存路径：{saveDirText}
                  </span>
                </span>
              </div>
              <div className="bv261-chk-acts">
                <button
                  type="button"
                  className="bv261-mini-btn bv261-mini-btn--accent"
                  onClick={onOpenBidbotSettings}
                >
                  <ProtoIcon name="folder" size={12} />
                  <span>修改保存路径</span>
                </button>
              </div>
            </div>

            <div className="bv-ukey-sec-note" style={{ marginTop: 8 }}>
              <ProtoIcon name="shieldCheck" size={16} />
              <span>
                网页仅将项目编号下发至本机 <code>bidbot</code> 助手（127.0.0.1:58910），由助手在后台静默登录国网并直接递归解压到上方目录，无需配置 Web 服务、无需二次下载。
              </span>
            </div>
          </div>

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
              onClick={onOpenBidbotSettings}
            >
              修改 UKey / 保存路径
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
            <button
              type="button"
              className="bv260-btn bv260-btn--bid"
              id="bv261-submit-btn"
              style={{ padding: '0 14px' }}
              disabled={submitting || !helperReady}
              onClick={() => void handleSubmit()}
            >
              <ProtoIcon name="download" size={13} />
              <span>
                {submitting
                  ? '正在推送至本机助手…'
                  : keyOk
                    ? '立即下载并解压到本地'
                    : '仍立即推送至本机下载'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
