import type { ClientInstaller } from '../lib/clientInstaller';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  checkSigningClient,
  createLocalDownloadTask,
  fetchBidbotStatus,
  isNewerVersion,
  LocalBridgeError,
  type SigningCheck,
} from '../api/ukey';
import { ProtoIcon } from './ProtoIcons';
import { NO_LOTS, packageCount, supportsMultiLot, UPGRADE_DOWNLOAD } from '../lib/lotSelection';
import type { BidbotBridgeStatus, DownloadLot, LocalDownloadTask } from '../types/api';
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
  package_count?: number;
  lots?: DownloadLot[];
}

interface UKeyDownloadModalProps {
  open: boolean;
  target: UKeyDownloadTarget | null;
  initialSigning?: Promise<SigningCheck> | null;
  installer: ClientInstaller;
  bidbotStatus: BidbotBridgeStatus;
  onRefreshBidbotStatus?: () => Promise<BidbotBridgeStatus>;
  onInstallBidbot: () => void;
  onOpenBidbotSettings: () => void;
  onClose: () => void;
  onCreated: (task: LocalDownloadTask) => void;
}

const SIGN_DOWNLOAD_URL = 'https://sign.utcsoft.com/utcbpc/service/download.html?q=ecp20';

// 严格保留老板原生样式与 2 项布局，同时精准区分 1.0.9 签章与电子钥匙状态：
// 状态 A（未运行/未安装/启动失败）-> danger 红叉
// 状态 B（已启动但明确未检测到电子钥匙）-> warning 黄三角「未检测到电子钥匙」
// 状态 C（证书检测异常 / 通信超时 / 状态未知 / 待助手启动后检测 / 需手动启动 / 版本过旧）-> warning 黄三角，明确与无钥匙/未运行区分
// 状态 D（优泰已启动且检测到有效证书）-> success 绿勾「已就绪」
const checks = {
  checking: { icon: 'refresh', label: '检测中…', tone: 'neutral' },
  starting: { icon: 'refresh', label: '正在启动…', tone: 'neutral' },
  ready: { icon: 'checkCircle', label: '已就绪', tone: 'success' },
  configure: { icon: 'alert', label: '待完成配置', tone: 'warning' },
  missingKey: { icon: 'alert', label: '未检测到电子钥匙', tone: 'warning' },
  certificateError: { icon: 'alert', label: '证书检测异常', tone: 'warning' },
  timeout: { icon: 'alert', label: '签章通信超时', tone: 'warning' },
  unknown: { icon: 'alert', label: '签章检测异常', tone: 'warning' },
  blocked: { icon: 'alert', label: '当前页面无法检测', tone: 'warning' },
  pending: { icon: 'alert', label: '待助手启动后检测', tone: 'warning' },
  restricted: { icon: 'alert', label: '需手动启动', tone: 'warning' },
  unsupported: { icon: 'alert', label: '助手版本过旧', tone: 'warning' },
  offline: { icon: 'close', label: '未检测到运行', tone: 'danger' },
  notFound: { icon: 'close', label: '未检测到运行', tone: 'danger' },
  failed: { icon: 'close', label: '启动失败', tone: 'danger' },
} as const;
type CheckState = keyof typeof checks;

function helperStateOf(s: BidbotBridgeStatus): CheckState {
  if (!s.reachable || !s.running) return 'offline';
  return s.configured && s.local_ready ? 'ready' : 'configure';
}

function sameHelper(a: BidbotBridgeStatus, b: BidbotBridgeStatus): boolean {
  return helperStateOf(a) === helperStateOf(b) && a.version === b.version &&
    a.enterprise_name === b.enterprise_name && a.user_name === b.user_name &&
    a.credit_code_masked === b.credit_code_masked;
}

function CheckRow({ name, state, children }: {
  name: string;
  state: CheckState;
  children?: React.ReactNode;
}) {
  const { icon, label, tone } = checks[state];
  return (
    <div className={`download-check is-${tone}`} data-state={state}>
      <div className="download-check-heading">
        <ProtoIcon name={icon} size={17} />
        <strong>{name}</strong>
        <span className="download-check-badge" role="status">{label}</span>
      </div>
      {children}
    </div>
  );
}

export const UKeyDownloadModal: React.FC<UKeyDownloadModalProps> = (props) => {
  if (!props.open || !props.target) return null;
  return <DownloadPrecheck {...props} target={props.target} />;
};

function DownloadPrecheck({
  target,
  initialSigning,
  installer,
  bidbotStatus,
  onRefreshBidbotStatus,
  onInstallBidbot,
  onOpenBidbotSettings,
  onClose,
  onCreated,
}: UKeyDownloadModalProps & { target: UKeyDownloadTarget }) {
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [result, setResult] = useState<SigningCheck | null>(null);
  const [checking, setChecking] = useState(true);
  const firstCheck = useRef<Promise<SigningCheck> | null>(initialSigning ?? null);
  const active = useRef(false);
  const pending = useRef<Promise<SigningCheck> | null>(null);
  const sending = useRef(false);
  const currentHelper = useRef(bidbotStatus);
  currentHelper.current = bidbotStatus;

  // 同一轮同步检测助手和签章（含电子钥匙），避免把不同时间的结果拼成全绿。
  // 打开弹窗时仅执行 1 次初始检测（沿用真实点击触发的检查，允许自动拉起优泰）；
  // 检测完成后稳定停留在结果页，仅在用户人工点击「重新检测」时触发下一次检测。
  const refresh = useCallback(async () => {
    if (pending.current || sending.current || !active.current) return;
    setChecking(true);
    pending.current = firstCheck.current ?? checkSigningClient(false, onRefreshBidbotStatus ?? fetchBidbotStatus);
    firstCheck.current = null;
    try {
      const next = await pending.current;
      if (active.current) setResult(next);
    } catch {
      if (active.current) {
        setResult({
          helper: currentHelper.current,
          state: 'unknown',
          message: '暂时无法确认签章服务与电子钥匙状态，请检查优泰客户端后重新检测。',
        });
      }
    } finally {
      pending.current = null;
      if (active.current && !sending.current) setChecking(false);
    }
  }, [onRefreshBidbotStatus]);

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
    };
  }, [refresh]);

  const blocked = result?.state === 'blocked';
  const helperState = blocked ? 'blocked' : helperStateOf(bidbotStatus);
  const version = bidbotStatus.reachable && bidbotStatus.version;
  const signing = result && (blocked || sameHelper(result.helper, bidbotStatus)) ? result : null;

  const signingState: CheckState =
    helperState === 'offline'
      ? 'pending'
      : checking
        ? 'checking'
        : signing
          ? signing.state
          : 'unknown';

  const lots = target.lots || [];
  const multi = lots.length > 1;
  const needsUpgrade = multi && bidbotStatus.reachable && bidbotStatus.running &&
    !supportsMultiLot(bidbotStatus, 'multi_lot_download');
  const validSelection = multi ? lots.every(lot => lot.lot_name.trim()) : Boolean(target.lot_name?.trim());
  const allReady = validSelection && !needsUpgrade && helperState === 'ready' && signingState === 'ready';
  const project = [target.project_name, target.lot_name, target.package_name].filter(Boolean).join(' · ');
  const offerUpgrade = signingState === 'unknown' && Boolean(version) &&
    isNewerVersion(version as string, '1.0.9') && isNewerVersion(version as string, installer.version);

  useEffect(() => {
    setErrorMsg('');
  }, [helperState]);

  const recheck = () => {
    setErrorMsg('');
    void refresh();
  };

  const handleSubmit = async () => {
    if (!allReady || sending.current) return;
    sending.current = true;
    setErrorMsg('');
    setSubmitting(true);
    try {
      // 提交前强制即时复核，任何旧绿灯都不能绕过实时校验。
      setChecking(true);
      if (pending.current) await pending.current;
      if (!active.current) return;
      const fresh = await checkSigningClient(false, onRefreshBidbotStatus ?? fetchBidbotStatus);
      if (!active.current) return;
      setResult(fresh);
      setChecking(false);
      if (fresh.state !== 'ready' || helperStateOf(fresh.helper) !== 'ready') return;
      if (!sameHelper(fresh.helper, bidbotStatus) || !sameHelper(fresh.helper, currentHelper.current)) {
        setErrorMsg('助手状态已变化，请重新确认后再下载。');
        return;
      }
      if (multi && !supportsMultiLot(fresh.helper, 'multi_lot_download')) {
        setErrorMsg(UPGRADE_DOWNLOAD);
        return;
      }
      const task = await createLocalDownloadTask({
        notice_id: target.notice_id,
        project_code: target.project_code,
        notice_title: target.project_name,
        ...(multi ? { lots } : {
          // v1.1.1 的下载请求白名单中没有 lot_id。
          ...(supportsMultiLot(fresh.helper, 'multi_lot_download') ? { lot_id: target.lot_id } : {}),
          lot_code: target.lot_code || '',
          lot_name: target.lot_name!.trim(),
          package_name: target.package_name || '',
          packages: target.packages || [],
          expected_package_count: target.package_count,
        }),
      });
      if (active.current) onCreated(task);
    } catch (err) {
      if (!active.current) return;
      setResult(null);
      if (err instanceof LocalBridgeError && err.code === 'NOT_CONFIGURED') {
        onOpenBidbotSettings();
      } else if (err instanceof LocalBridgeError && err.code === 'OFFLINE') {
        void onRefreshBidbotStatus?.();
      } else {
        setErrorMsg(err instanceof LocalBridgeError ? err.message : '提交下载任务失败，请确认本机环境后重试。');
      }
    } finally {
      sending.current = false;
      setChecking(false);
      setSubmitting(false);
    }
  };

  const renderSigningDescription = (): string => {
    switch (signingState) {
      case 'offline':
        return '下载国网招标文件需先安装并启动国网官方「优泰 Office 签章客户端」。';
      case 'notFound':
        return signing?.message || '下载国网招标文件需先安装并启动国网官方「优泰 Office 签章客户端」。';
      case 'failed':
        return signing?.message || '自动启动国网优泰 Office 签章客户端失败，请手动启动后重新检测。';
      case 'missingKey':
        return '客户端服务已启动，尚未读取到国网数字证书，请插入企业电子钥匙后重试。';
      case 'certificateError':
        return signing?.message || '客户端服务已启动，但读取数字证书异常（并非未插电子钥匙）。请检查电子钥匙连接，并在优泰客户端中确认证书可读后重试。';
      case 'timeout':
        return signing?.message || '等待签章服务响应超时，无法确认电子钥匙状态。请检查优泰客户端响应后重新检测。';
      case 'pending':
        return '需先启动弈举投标助手，启动后点击「重新检测」确认优泰签章客户端与电子钥匙状态。';
      case 'restricted':
        return signing?.message || '请手动打开国网优泰 Office 签章客户端后重新检测。';
      case 'unsupported':
        return signing?.message || '当前助手版本不支持签章检测，请升级投标助手后重新检测。';
      case 'starting':
        return signing?.message || '正在启动国网优泰 Office 签章客户端，启动完成后请点击「重新检测」。';
      default:
        if (!signing && result) {
          return '本机助手状态已更新，请点击「重新检测」确认优泰签章客户端与电子钥匙状态。';
        }
        return signing?.message || '暂时无法确认签章服务与电子钥匙状态，请检查优泰客户端后重新检测。';
    }
  };

  const showSigningDetails = signingState !== 'ready' && signingState !== 'checking';
  const showSigningDownload = signingState === 'offline' || signingState === 'notFound' || signingState === 'failed' || signingState === 'restricted';
  const showSigningUpgrade = signingState === 'unsupported' || offerUpgrade;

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
        {multi && (
          <div style={{ marginTop: 10, color: '#0F766E', fontSize: 13 }}>
            <strong>已选 {lots.length} 个分标，共 {packageCount(lots)} 个包</strong>
            <div style={{ maxHeight: 86, overflowY: 'auto', overflowWrap: 'anywhere', marginTop: 4 }}>
              {lots.map(lot => [lot.lot_code, lot.lot_name].filter(Boolean).join(' ')).join('、')}
            </div>
          </div>
        )}
        {!validSelection && <p className="download-precheck-error" role="alert">{NO_LOTS}</p>}
        <div className="download-precheck-summary">
          <strong>下载前环境确认（2 项）</strong>
          <span role="status">
            {needsUpgrade ? '请升级投标助手' : checking ? '正在检测...' : allReady ? '本机两项环境均正常' : '请手动点击重新检测'}
          </span>
        </div>

        <div className="download-checks">
          <CheckRow name={`弈举投标助手${version ? `（v${version}）` : ''}`} state={needsUpgrade ? 'unsupported' : helperState}>
            {needsUpgrade && (
              <>
                <p role="alert">{UPGRADE_DOWNLOAD}</p>
                <div className="download-check-actions">
                  <button type="button" onClick={onInstallBidbot}>下载新版助手</button>
                </div>
              </>
            )}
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
                  <button type="button" onClick={onInstallBidbot}>下载弈举投标助手安装包</button>
                  <button type="button" onClick={() => {
                    onOpenBidbotSettings();
                    recheck();
                  }}>启动 / 重新检测</button>
                </div>
              </>
            )}
          </CheckRow>
          <CheckRow name="国网优泰 Office 签章客户端" state={signingState}>
            {showSigningDetails && (
              <>
                <p>{renderSigningDescription()}</p>
                <div className="download-check-actions">
                  {showSigningUpgrade && (
                    <button type="button" onClick={onInstallBidbot}>升级投标助手</button>
                  )}
                  {showSigningDownload && (
                    <a href={SIGN_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                      前往国网优泰下载页 <ProtoIcon name="external" size={13} />
                    </a>
                  )}
                  <button type="button" onClick={recheck}>重新检测</button>
                </div>
              </>
            )}
          </CheckRow>
        </div>
        {errorMsg && <p className="download-precheck-error" role="alert">{errorMsg}</p>}

        <div className="download-precheck-footer">
          <span>{allReady ? '确认后立即自动下载并逐层解压' : '两项均就绪后自动解锁'}</span>
          <div>
            <button type="button" disabled={!allReady && checking} onClick={allReady ? onClose : recheck}>
              {allReady ? '取消' : checking ? '检测中…' : '重新检测'}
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
