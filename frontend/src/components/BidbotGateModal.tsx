import React, { useEffect, useRef } from 'react';
import { ProtoIcon } from './ProtoIcons';
import type { BidbotBridgeStatus, PortalConfig } from '../types/api';

export type BidbotGateMode = 'not_running' | 'not_configured';

interface BidbotGateModalProps {
  open: boolean;
  mode: BidbotGateMode;
  reasonText: string;
  config: PortalConfig | null;
  onInstallBidbot: () => void;
  bidbotStatus: BidbotBridgeStatus;
  onPollStatus: () => Promise<BidbotBridgeStatus>;
  onWakeSettings: () => void;
  onConfiguredReady: (status: BidbotBridgeStatus) => void;
  onClose: () => void;
}

export const BidbotGateModal: React.FC<BidbotGateModalProps> = ({
  open,
  mode,
  reasonText,
  config,
  onInstallBidbot,
  bidbotStatus,
  onPollStatus,
  onWakeSettings,
  onConfiguredReady,
  onClose,
}) => {
  const pollRef = useRef(onPollStatus);
  const readyRef = useRef(onConfiguredReady);
  pollRef.current = onPollStatus;
  readyRef.current = onConfiguredReady;

  // 打开引导/门禁弹窗时轻轮询 127.0.0.1:58910/status，一旦启动并保存完成立刻自动放行
  useEffect(() => {
    if (!open) return;
    let active = true;
    const intervalMs = mode === 'not_configured' ? 1500 : 2200;
    const timer = window.setInterval(async () => {
      const st = await pollRef.current();
      if (!active) return;
      if (st.reachable && st.configured) {
        readyRef.current(st);
      }
    }, intervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, mode]);

  if (!open) return null;

  const version = config?.latest_client?.version;
  const installerUrl = config?.latest_client?.download_url || '';
  const installerAvailable = Boolean(config?.latest_client?.file_available && installerUrl);
  const isWaitingConfig = mode === 'not_configured' || (bidbotStatus.reachable && !bidbotStatus.configured);

  return (
    <div
      id="bv261-bidbot-gate-overlay"
      className="bv261-overlay is-open"
      onClick={onClose}
    >
      <div
        className="bv261-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bv261-gate-title"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bv261-head">
          <div className="bv261-head-left">
            <span className="bv261-head-ic">
              <ProtoIcon name="download" size={18} />
            </span>
            <div>
              <h3 className="bv261-title" id="bv261-gate-title">
                {isWaitingConfig
                  ? '请完成弈举投标助手的本机配置'
                  : '请安装或启动弈举投标助手'}
              </h3>
              <p className="bv261-sub">
                {isWaitingConfig
                  ? '在配置窗口中确认保存路径并保存设置'
                  : `弈举投标助手（Windows${version ? ` v${version}` : ''}）`}
              </p>
            </div>
          </div>
          <button type="button" className="bv261-close" title="关闭" onClick={onClose}>
            &times;
          </button>
        </div>

        <div className="bv261-body">
          <div className={`bv261-chk ${isWaitingConfig ? 'is-warn' : 'is-missing'}`}>
            <div className="bv261-chk-main">
              <span className="bv261-chk-lbl">
                <ProtoIcon name="alert" size={14} />
                <span>
                  {reasonText || (isWaitingConfig
                    ? '请在配置窗口中填写国网 ECP 账号和企业结算信息。'
                    : '首次使用请下载安装包并安装。已安装时，直接启动弈举投标助手即可。')}
                </span>
              </span>
            </div>
          </div>

          <div className="bv-ukey-sec-note" style={{ marginTop: 12 }}>
            <ProtoIcon name="shieldCheck" size={16} />
            <span>
              完成本机配置后，弈举投标助手会自动下载招标文件并解压至本地保存目录。
            </span>
          </div>
        </div>

        <div className="bv261-foot">
          <div className="bv261-presets">
            {!isWaitingConfig && installerAvailable && (
              <a
                href={installerUrl}
                onClick={(e) => { e.preventDefault(); onInstallBidbot(); }}
                download={version ? `BidCopilot_Setup_${version}.exe` : ''}
                className="bv261-mini-btn"
                style={{ textDecoration: 'none' }}
              >
                <ProtoIcon name="download" size={12} />
                <span>下载弈举投标助手</span>
              </a>
            )}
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
              style={{ padding: '0 14px' }}
              onClick={async () => {
                if (isWaitingConfig) {
                  onWakeSettings();
                } else {
                  const st = await onPollStatus();
                  if (st.reachable && st.configured) {
                    onConfiguredReady(st);
                  } else if (st.reachable) {
                    onWakeSettings();
                  } else {
                    onWakeSettings();
                  }
                }
              }}
            >
              <ProtoIcon name={isWaitingConfig ? 'settings' : 'refresh'} size={13} />
              <span>{isWaitingConfig ? '打开配置窗口' : '重新检测'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
