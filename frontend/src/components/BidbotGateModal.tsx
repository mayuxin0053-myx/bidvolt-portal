import React, { useEffect, useRef } from 'react';
import { ProtoIcon } from './ProtoIcons';
import type { BidbotBridgeStatus, PortalConfig } from '../types/api';

export type BidbotGateMode = 'not_running' | 'not_configured';

interface BidbotGateModalProps {
  open: boolean;
  mode: BidbotGateMode;
  reasonText: string;
  config: PortalConfig | null;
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

  const version = config?.latest_client?.version || '1.0.4';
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
              <ProtoIcon name="key" size={18} />
            </span>
            <div>
              <h3 className="bv261-title" id="bv261-gate-title">
                {isWaitingConfig
                  ? '请先完成 UKey 与企业结算配置'
                  : '未检测到运行中的本地投标助手'}
              </h3>
              <p className="bv261-sub">
                {isWaitingConfig
                  ? '凭据仅保存在本机投标助手，不上传云端'
                  : `弈举标书下载助手（Windows v${version}）`}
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
                  {isWaitingConfig
                    ? reasonText ||
                      '请先在弹出的窗口中完成国网 ECP 与企业结算信息填写并保存，保存后即可下载和解压标书。'
                    : reasonText ||
                      '未检测到运行中的本地投标助手，请先下载/启动投标助手，打开后将自动弹出配置窗口。'}
                </span>
              </span>
            </div>
          </div>

          <div className="bv-ukey-sec-note" style={{ marginTop: 12 }}>
            <ProtoIcon name="shieldCheck" size={16} />
            <span>
              {isWaitingConfig
                ? '无需配置 Web 服务或服务器地址；在弹窗中填写国网 ECP 账号、UKey PIN、企业结算信息并确认标书保存路径（默认「下载\\弈举招标文件」，可随时修改），保存后网页会自动放行并直推本机下载解压。'
                : '首次安装并启动「弈举标书下载助手」后会自动弹出配置窗口，填写国网 ECP 账号、UKey PIN、企业结算信息并确认标书保存路径（默认「下载\\弈举招标文件」）后即可本机直连下载，无需配置 Web 服务。'}
            </span>
          </div>
        </div>

        <div className="bv261-foot">
          <div className="bv261-presets">
            {!isWaitingConfig && installerAvailable && (
              <a
                href={installerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="bv261-mini-btn"
                style={{ textDecoration: 'none' }}
              >
                <ProtoIcon name="download" size={12} />
                <span>下载助手安装包 (.exe)</span>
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
              <ProtoIcon name={isWaitingConfig ? 'key' : 'refresh'} size={13} />
              <span>{isWaitingConfig ? '再次置顶配置窗口' : '重新检测 / 唤起助手'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
