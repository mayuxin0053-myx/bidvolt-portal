import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  createLocalDownloadTask,
  createOfflineBidbotStatus,
  fetchBidbotStatus,
  getSavedUKeyDaemonUrl,
  LocalBridgeError,
  probeLocalUKey,
} from '../api/ukey';
import { ProtoIcon } from './ProtoIcons';
import type { BidbotBridgeStatus, LocalDownloadTask, PortalConfig } from '../types/api';
import '../styles/download-precheck-modal.css';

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
  bidbotStatus: BidbotBridgeStatus;
  onRefreshBidbotStatus?: () => Promise<BidbotBridgeStatus>;
  onInstallBidbot?: () => void;
  onOpenBidbotSettings: () => void;
  onClose: () => void;
  onCreated: (task: LocalDownloadTask) => void;
}

const SIGN_DOWNLOAD_URL = 'https://sign.utcsoft.com/utcbpc/service/download.html?q=ecp20';
const POLL_MS = 2500;

const checks = {
  checking: { icon: 'refresh', label: '检测中…', tone: 'neutral' },
  ready: { icon: 'checkCircle', label: '已就绪', tone: 'success' },
  configure: { icon: 'alert', label: '待完成配置', tone: 'warning' },
  missingKey: { icon: 'alert', label: '未检测到电子钥匙', tone: 'warning' },
  offline: { icon: 'close', label: '未检测到运行', tone: 'danger' },
} as const;
type CheckState = keyof typeof checks;

async function checkSigningClient(): Promise<CheckState> {
  const result = await probeLocalUKey(getSavedUKeyDaemonUrl());
  if (!result.daemonReachable) return 'offline';
  return result.ukeyDetected ? 'ready' : 'missingKey';
}

// 两项独立计时，手动复检和定时复检共用各自的请求锁。
function usePrecheck<T>(
  initial: T,
  probe: () => Promise<T>,
  isReady: (value: T) => boolean,
  offline: () => T,
) {
  const [value, setValue] = useState(initial);
  const probeRef = useRef(probe);
  const pending = useRef(false);
  const cancelled = useRef(false);
  const ready = isReady(value);

  useEffect(() => {
    probeRef.current = probe;
  }, [probe]);

  useEffect(() => {
    setValue(initial);
  }, [initial]);

  useEffect(() => {
    cancelled.current = false;
    return () => { cancelled.current = true; };
  }, []);

  const refresh = useCallback(async () => {
    if (pending.current || cancelled.current || ready) return;
    pending.current = true;
    try {
      const next = await probeRef.current();
      if (!cancelled.current) setValue(next);
    } catch {
      if (!cancelled.current) setValue(offline());
    } finally {
      pending.current = false;
    }
  }, [ready, offline]);

  useEffect(() => {
    if (ready) return;
    void refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    return () => window.clearInterval(timer);
  }, [ready, refresh]);

  return { value, setValue, ready, refresh };
}

function CheckRow({ name, state, children }: {
  name: string;
  state: CheckState;
  children?: React.ReactNode;
}) {
  const { icon, label, tone } = checks[state];
  return (
    <div className={`download-check is-${tone}`}>
      <div className="download-check-heading">
        <ProtoIcon name={icon} size={17} />
        <strong>{name}</strong>
        <span className="download-check-badge" role="status">{label}</span>
      </div>
      {children}
    </div>
  );
}

const signingOffline = (): CheckState => 'offline';

export const UKeyDownloadModal: React.FC<UKeyDownloadModalProps> = (props) => {
  if (!props.open || !props.target) return null;
  return <DownloadPrecheck {...props} target={props.target} />;
};

function DownloadPrecheck({
  target,
  config,
  bidbotStatus,
  onRefreshBidbotStatus,
  onInstallBidbot,
  onOpenBidbotSettings,
  onClose,
  onCreated,
}: UKeyDownloadModalProps & { target: UKeyDownloadTarget }) {
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const helper = usePrecheck(
    bidbotStatus,
    onRefreshBidbotStatus ?? fetchBidbotStatus,
    (status) => status.reachable && status.configured,
    createOfflineBidbotStatus,
  );
  const signing = usePrecheck<CheckState>(
    'checking', checkSigningClient, (state) => state === 'ready', signingOffline,
  );
  const allReady = helper.ready && signing.ready;
  const helperState = helper.ready ? 'ready' : helper.value.reachable ? 'configure' : 'offline';
  const version = helper.value.reachable && helper.value.version;
  const project = [target.project_name, target.lot_name, target.package_name].filter(Boolean).join(' · ');
  const installerUrl = config?.latest_client?.download_url;

  useEffect(() => {
    setErrorMsg('');
  }, [helperState]);

  const installHelper = () => {
    if (onInstallBidbot) return onInstallBidbot();
    if (!installerUrl) {
      setErrorMsg('暂未提供助手安装包，请稍后重试。');
      return;
    }
    const link = document.createElement('a');
    link.href = installerUrl;
    link.download = '';
    link.click();
  };

  const recheck = () => {
    setErrorMsg('');
    void helper.refresh();
    void signing.refresh();
  };

  const handleSubmit = async () => {
    if (!allReady || submitting) return;
    setErrorMsg('');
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
        helper.setValue({ ...helper.value, configured: false });
        onOpenBidbotSettings();
      } else if (err instanceof LocalBridgeError && err.code === 'OFFLINE') {
        helper.setValue(createOfflineBidbotStatus());
      } else {
        setErrorMsg('提交下载任务失败，请确认本机环境后重试。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div id="bv261-ukey-modal-overlay" className="bv261-overlay is-open" onClick={onClose}>
      <div
        className="download-precheck"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bv261-modal-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}
      >
        <div className="download-precheck-header">
          <span className="download-precheck-icon"><ProtoIcon name="download" size={20} /></span>
          <div>
            <h3 id="bv261-modal-title">下载招标文件并自动解压</h3>
            <p>确认本机下载环境就绪后，将自动拉取并逐层解压</p>
          </div>
          <button type="button" className="download-precheck-close" aria-label="关闭" autoFocus onClick={onClose}>
            <ProtoIcon name="close" size={18} />
          </button>
        </div>

        <div className="download-precheck-project">
          <strong title={project}>{project}</strong>
          <code title={target.project_code}>{target.project_code || '—'}</code>
        </div>
        <div className="download-precheck-summary">
          <strong>下载前环境确认（2 项）</strong>
          <span>{allReady ? '本机两项环境均正常' : '每 2.5 秒自动复检…'}</span>
        </div>

        <div className="download-checks">
          <CheckRow name={`弈举投标助手${version ? `（v${version}）` : ''}`} state={helperState}>
            {helperState === 'configure' && (
              <>
                <p>助手已启动，请先在助手窗口中完成国网账号、保存路径与企业结算信息保存。</p>
                <div className="download-check-actions">
                  <button type="button" onClick={onOpenBidbotSettings}>打开弈举投标助手配置</button>
                </div>
              </>
            )}
            {helperState === 'offline' && (
              <>
                <p>首次使用请先下载并安装（安装后可设置保存目录）；已安装请从桌面或开始菜单启动。</p>
                <div className="download-check-actions">
                  <button type="button" onClick={installHelper}>下载弈举投标助手安装包</button>
                  <button type="button" onClick={() => {
                    onOpenBidbotSettings();
                    void helper.refresh();
                  }}>启动 / 重新检测</button>
                </div>
              </>
            )}
          </CheckRow>
          <CheckRow name="国网优泰 Office 签章客户端" state={signing.value}>
            {(signing.value === 'offline' || signing.value === 'missingKey') && (
              <>
                <p>{signing.value === 'offline'
                  ? '下载国网招标文件需先安装并启动国网官方「优泰 Office 签章客户端」。'
                  : '客户端服务已启动，尚未读取到国网数字证书，请插入企业电子钥匙后重试。'}</p>
                <div className="download-check-actions">
                  {signing.value === 'offline' && (
                    <a href={SIGN_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                      前往国网优泰下载页 <ProtoIcon name="external" size={13} />
                    </a>
                  )}
                  <button type="button" onClick={() => void signing.refresh()}>重新检测</button>
                </div>
              </>
            )}
          </CheckRow>
        </div>
        {errorMsg && <p className="download-precheck-error" role="alert">{errorMsg}</p>}

        <div className="download-precheck-footer">
          <span>{allReady ? '确认后立即自动下载并逐层解压' : '两项均就绪后自动解锁'}</span>
          <div>
            <button type="button" onClick={allReady ? onClose : recheck}>
              {allReady ? '取消' : '重新检测'}
            </button>
            <button
              type="button"
              id="bv261-submit-btn"
              className="download-precheck-submit"
              disabled={submitting || !allReady}
              onClick={() => void handleSubmit()}
            >
              {submitting ? '正在提交…' : '立即下载并解压'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
