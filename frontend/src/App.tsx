import React, { useCallback, useEffect, useRef, useState } from 'react';
import { fetchPortalConfig, fetchPortalStats } from './api/portal';
import {
  createOfflineBidbotStatus,
  fetchBidbotStatus,
  fetchLocalDownloadTasks,
  getSavedUKeyDaemonUrl,
  getSavedWorkbenchUrl,
  openBidbotSettings,
  openLocalFolder,
  probeLocalUKey,
} from './api/ukey';
import { BidbotGateModal, type BidbotGateMode } from './components/BidbotGateModal';
import { DownloadBucketDrawer } from './components/DownloadBucketDrawer';
import { FilePreviewModal, type PreviewTarget } from './components/FilePreviewModal';
import { HandoffModal } from './components/HandoffModal';
import { Navbar } from './components/Navbar';
import { UKeyDownloadModal, type UKeyDownloadTarget } from './components/UKeyDownloadModal';
import { DownloadExtractPage } from './pages/DownloadExtractPage';
import { HomePage } from './pages/HomePage';
import { NoticeDetailPage } from './pages/NoticeDetailPage';
import { NoticesPage } from './pages/NoticesPage';
import { ProductPage } from './pages/ProductPage';
import { SupportPage } from './pages/SupportPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import type {
  BidbotBridgeStatus,
  LocalDownloadTask,
  NoticeSummary,
  PortalConfig,
  PortalRoute,
  PortalStats,
  UKeyProbeResult,
  WorkbenchHandoffRequest,
} from './types/api';

function parseHashRoute(): { route: PortalRoute; noticeId: number | null } {
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw) return { route: 'home', noticeId: null };
  if (raw.startsWith('notice_detail/')) {
    const id = Number(raw.slice('notice_detail/'.length));
    if (Number.isFinite(id) && id > 0) {
      return { route: 'notice_detail', noticeId: id };
    }
  }
  const valid: PortalRoute[] = [
    'home',
    'product',
    'notices',
    'download_extract',
    'support',
    'workbench',
  ];
  if (valid.includes(raw as PortalRoute)) {
    return { route: raw as PortalRoute, noticeId: null };
  }
  return { route: 'home', noticeId: null };
}

export const App: React.FC = () => {
  const initial = parseHashRoute();
  const [route, setRoute] = useState<PortalRoute>(initial.route);
  const [noticeId, setNoticeId] = useState<number | null>(initial.noticeId);
  const [noticeKeyword, setNoticeKeyword] = useState('');

  const [config, setConfig] = useState<PortalConfig | null>(null);
  const [stats, setStats] = useState<PortalStats | null>(null);

  const [ukeyDaemonUrl, setUKeyDaemonUrl] = useState<string>(() =>
    getSavedUKeyDaemonUrl(
      import.meta.env.VITE_UKEY_DAEMON_URL || 'http://127.0.0.1:58902/UTCDaemon/',
    ),
  );
  const [workbenchUrl, setWorkbenchUrl] = useState<string>(() =>
    getSavedWorkbenchUrl(
      import.meta.env.VITE_DEFAULT_WORKBENCH_URL || 'http://127.0.0.1:8000',
    ),
  );
  const [ukeyProbe, setUKeyProbe] = useState<UKeyProbeResult | null>(null);
  const [probingUKey, setProbingUKey] = useState(false);

  // 本机 bidbot 桌面端脱敏状态（仅来自 GET http://127.0.0.1:58910/status，全站免登录）
  const [bidbotStatus, setBidbotStatus] = useState<BidbotBridgeStatus>(
    createOfflineBidbotStatus,
  );
  const [gateModal, setGateModal] = useState<{
    open: boolean;
    mode: BidbotGateMode;
    reasonText: string;
  }>({ open: false, mode: 'not_running', reasonText: '' });
  const pendingActionRef = useRef<(() => void) | null>(null);

  const [localTasks, setLocalTasks] = useState<LocalDownloadTask[]>([]);
  const [localDownloadDir, setLocalDownloadDir] = useState<string>('');
  const [loadingTasks, setLoadingTasks] = useState(false);

  // Modals & Drawers（零登录弹窗）
  const [bucketOpen, setBucketOpen] = useState(false);
  const [downloadTarget, setDownloadTarget] = useState<UKeyDownloadTarget | null>(null);
  const [handoffPayload, setHandoffPayload] = useState<WorkbenchHandoffRequest | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'info' | 'error' } | null>(
    null,
  );

  const showToast = useCallback(
    (msg: string, type: 'success' | 'info' | 'error' = 'info') => {
      setToast({ msg, type });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(t);
  }, [toast]);

  const navigate = useCallback(
    (nextRoute: PortalRoute, params?: { q?: string; noticeId?: number }) => {
      if (params?.q !== undefined) {
        setNoticeKeyword(params.q);
      }
      if (nextRoute === 'notice_detail' && params?.noticeId) {
        setNoticeId(params.noticeId);
        window.location.hash = `notice_detail/${params.noticeId}`;
      } else {
        window.location.hash = nextRoute;
      }
      setRoute(nextRoute);
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    },
    [],
  );

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashRoute();
      setRoute(parsed.route);
      if (parsed.noticeId) setNoticeId(parsed.noticeId);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const refreshBidbotStatus = useCallback(async (): Promise<BidbotBridgeStatus> => {
    const st = await fetchBidbotStatus();
    setBidbotStatus(st);
    return st;
  }, []);

  // 启动时 + 窗口聚焦/可见时 + 5秒轻轮询同步本机 bidbot 脱敏状态
  useEffect(() => {
    void refreshBidbotStatus();
    const onFocus = () => {
      void refreshBidbotStatus();
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void refreshBidbotStatus();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVis);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshBidbotStatus();
      }
    }, 5000);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(timer);
    };
  }, [refreshBidbotStatus]);

  const refreshTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      const res = await fetchLocalDownloadTasks();
      if (res.ok) {
        setLocalTasks(res.tasks || []);
        if (res.download_dir) {
          setLocalDownloadDir(res.download_dir);
        }
      }
    } catch {
      // local bridge offline
    } finally {
      setLoadingTasks(false);
    }
  }, []);

  const runUKeyProbe = useCallback(
    async (overrideUrl?: string) => {
      setProbingUKey(true);
      try {
        const [res] = await Promise.all([
          probeLocalUKey(overrideUrl || ukeyDaemonUrl),
          refreshBidbotStatus(),
        ]);
        setUKeyProbe(res);
      } finally {
        setProbingUKey(false);
      }
    },
    [ukeyDaemonUrl, refreshBidbotStatus],
  );

  // 点击右上角/设置按钮：直接唤起本机 bidbot 精简合一配置窗（未运行则引导下载启动）
  const handleOpenBidbotSettings = useCallback(async () => {
    const res = await openBidbotSettings();
    if (res.ok) {
      showToast('已唤起本机「弈举标书助手」UKey 与企业结算配置窗口', 'success');
      void refreshBidbotStatus();
      return;
    }
    pendingActionRef.current = null;
    setGateModal({
      open: true,
      mode: 'not_running',
      reasonText:
        '未检测到运行中的本地投标助手，请先下载/启动投标助手，打开后将自动弹出配置窗口。',
    });
  }, [refreshBidbotStatus, showToast]);

  const handleOpenLocalRootFolder = useCallback(async () => {
    try {
      const res = await openLocalFolder({ open_root: true });
      showToast(`已打开本地标书保存目录：${res.path}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开本地保存目录失败', 'error');
    }
  }, [showToast]);

  // 点击「下载助手安装包」：若本机已运行直接唤起配置窗，否则触发下载或打开安装引导
  const handleInstallOrConfigureBidbot = useCallback(async () => {
    const st = await refreshBidbotStatus();
    if (st.reachable) {
      const wake = await openBidbotSettings();
      if (wake.ok) {
        showToast('已检测到本机投标助手正在运行，已为您唤起 UKey 与企业结算配置窗口', 'success');
        return;
      }
    }
    const installerUrl = config?.latest_client?.download_url || '';
    if (config?.latest_client?.file_available && installerUrl) {
      window.open(installerUrl, '_blank', 'noopener,noreferrer');
      showToast('正在下载弈举标书下载助手，安装并打开后将自动弹出配置窗口', 'info');
    } else {
      pendingActionRef.current = null;
      setGateModal({
        open: true,
        mode: 'not_running',
        reasonText:
          '未检测到运行中的本地投标助手，请先下载/启动投标助手，打开后将自动弹出配置窗口，保存后即可下载和解压标书。',
      });
    }
  }, [config, refreshBidbotStatus, showToast]);

  // 前置配置门禁：下载/解压标书前实时校验 bidbot 运行态与 configured 状态（绝不弹登录框）
  const ensureBidbotConfigured = useCallback(
    async (onReady: () => void) => {
      const st = await refreshBidbotStatus();
      if (st.reachable && st.configured) {
        onReady();
        return;
      }
      pendingActionRef.current = onReady;
      if (!st.reachable) {
        void openBidbotSettings();
        setGateModal({
          open: true,
          mode: 'not_running',
          reasonText:
            '未检测到运行中的本地投标助手，请先下载/启动投标助手并完成 UKey 与企业结算配置，保存后即可下载和解压标书。',
        });
        return;
      }
      await openBidbotSettings();
      setGateModal({
        open: true,
        mode: 'not_configured',
        reasonText:
          '请先在弹出的窗口中完成国网 ECP 与企业结算信息填写并保存，保存后即可下载和解压标书。',
      });
    },
    [refreshBidbotStatus],
  );

  // 全站公开初始化：仅拉取公开 config 与 stats，不调用登录态接口
  useEffect(() => {
    void (async () => {
      try {
        const [cfg, st] = await Promise.all([fetchPortalConfig(), fetchPortalStats()]);
        setConfig(cfg);
        setStats(st);
        if (cfg.workbench_default_url) {
          setWorkbenchUrl((prev) => getSavedWorkbenchUrl(cfg.workbench_default_url || prev));
        }
        if (cfg.ukey_daemon_url) {
          setUKeyDaemonUrl((prev) => getSavedUKeyDaemonUrl(cfg.ukey_daemon_url || prev));
        }
      } catch {
        // handled on individual views
      }
    })();
  }, []);

  // 同步本机直推任务列表（免登录）
  const hasActiveLocalTasks = localTasks.some(
    (t) => t.status === 'pending' || t.status === 'running',
  );

  useEffect(() => {
    if (bidbotStatus.reachable) {
      void refreshTasks();
      if (bidbotStatus.download_dir) {
        setLocalDownloadDir(bidbotStatus.download_dir);
      }
    } else {
      setLocalTasks([]);
    }
  }, [bidbotStatus.reachable, bidbotStatus.download_dir, refreshTasks]);

  useEffect(() => {
    if (!bidbotStatus.reachable) return;
    if (!hasActiveLocalTasks && route !== 'download_extract' && !bucketOpen) return;
    const intervalMs = hasActiveLocalTasks ? 2000 : 5000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshTasks();
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [bidbotStatus.reachable, hasActiveLocalTasks, route, bucketOpen, refreshTasks]);

  const handleOpenBuy = useCallback(
    (model: 'both' | 'mini' | 'pro' = 'both') => {
      if (window.BVBuyModal?.open) {
        window.BVBuyModal.open(model);
      } else {
        showToast('服务热线：15312065105（工作日 09:00–18:30）', 'info');
      }
    },
    [showToast],
  );

  const handleOpenVideo = useCallback(() => {
    if (window.BVVideoModal?.open) {
      window.BVVideoModal.open(0);
    } else {
      showToast('产品演示视频模块未就绪', 'info');
    }
  }, [showToast]);

  const openDownloadTargetWithGate = useCallback(
    (target: UKeyDownloadTarget) => {
      void ensureBidbotConfigured(() => {
        setDownloadTarget(target);
      });
    },
    [ensureBidbotConfigured],
  );

  const openDownloadFromSummary = useCallback(
    (n: NoticeSummary) => {
      openDownloadTargetWithGate({
        notice_id: n.notice_id,
        project_code: n.project_code,
        project_name: n.project_name,
        notice_type_name: n.notice_type_name,
        ended: n.ended,
        lot_id: n.first_lot?.id ?? null,
        lot_code: n.first_lot?.lot_code || '',
        lot_name: n.first_lot?.lot_name || '',
        batch_all_lots: !n.first_lot,
      });
    },
    [openDownloadTargetWithGate],
  );

  const openHandoffFromSummary = (n: NoticeSummary) => {
    setHandoffPayload({
      notice_id: n.notice_id,
      lot_id: n.first_lot?.id ?? null,
      lot_code: n.first_lot?.lot_code || '',
      lot_name: n.first_lot?.lot_name || '',
    });
  };

  const bucketCount = localTasks.length;

  return (
    <div className="copilot-portal-shell" data-active-route={route}>
      <Navbar
        currentRoute={route}
        bidbotStatus={bidbotStatus}
        bucketCount={bucketCount}
        onNavigate={(r) => navigate(r)}
        onOpenBucket={() => {
          setBucketOpen(true);
          void refreshTasks();
        }}
        onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
        onOpenLocalRootFolder={() => void handleOpenLocalRootFolder()}
      />

      <main>
        <div className="container" id="copilot-main-container">
          {route === 'home' && (
            <HomePage
              onNavigate={navigate}
              onOpenBuy={handleOpenBuy}
              onOpenVideo={handleOpenVideo}
              onTriggerDownload={openDownloadFromSummary}
              onTriggerBid={openHandoffFromSummary}
            />
          )}

          {route === 'product' && (
            <ProductPage onOpenBuy={handleOpenBuy} onOpenVideo={handleOpenVideo} />
          )}

          {route === 'notices' && (
            <NoticesPage
              initialKeyword={noticeKeyword}
              onNavigate={navigate}
              onTriggerDownload={openDownloadFromSummary}
              onTriggerBid={openHandoffFromSummary}
            />
          )}

          {route === 'notice_detail' && noticeId && (
            <NoticeDetailPage
              noticeId={noticeId}
              config={config}
              onNavigate={(r) => navigate(r)}
              onOpenDownloadModal={openDownloadTargetWithGate}
              onOpenHandoffModal={(payload) => setHandoffPayload(payload)}
              onOpenPreview={(target) => setPreviewTarget(target)}
            />
          )}

          {route === 'download_extract' && (
            <DownloadExtractPage
              config={config}
              ukeyProbe={ukeyProbe}
              bidbotStatus={bidbotStatus}
              probing={probingUKey}
              localTasks={localTasks}
              downloadDir={localDownloadDir}
              loading={loadingTasks}
              onRecheckUKey={() => void runUKeyProbe()}
              onRefreshTasks={() => void refreshTasks()}
              onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
              onInstallOrConfigureBidbot={() => void handleInstallOrConfigureBidbot()}
              onEnsureBidbotConfigured={(cb) => void ensureBidbotConfigured(cb)}
              onOpenHandoff={(payload) => setHandoffPayload(payload)}
              onNavigate={(r) => navigate(r)}
              onNotify={showToast}
            />
          )}

          {route === 'support' && (
            <SupportPage
              config={config}
              ukeyProbe={ukeyProbe}
              bidbotStatus={bidbotStatus}
              probing={probingUKey}
              onRecheckUKey={() => void runUKeyProbe()}
              onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
              onInstallOrConfigureBidbot={() => void handleInstallOrConfigureBidbot()}
              onOpenBuy={handleOpenBuy}
              onNavigate={(r) => navigate(r)}
              onNotify={showToast}
            />
          )}

          {route === 'workbench' && (
            <WorkbenchPage
              config={config}
              bidbotStatus={bidbotStatus}
              workbenchUrl={workbenchUrl}
              stats={stats}
              bidTaskCount={localTasks.length}
              onChangeWorkbenchUrl={setWorkbenchUrl}
              onNavigate={(r) => navigate(r)}
              onNotify={showToast}
            />
          )}
        </div>
      </main>

      <UKeyDownloadModal
        open={Boolean(downloadTarget)}
        target={downloadTarget}
        config={config}
        ukeyProbe={ukeyProbe}
        bidbotStatus={bidbotStatus}
        probing={probingUKey}
        onRecheckUKey={() => void runUKeyProbe()}
        onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
        onClose={() => setDownloadTarget(null)}
        onCreated={(task) => {
          setDownloadTarget(null);
          showToast(
            `已推送至本机投标助手（${task.project_code}），下载完成后将自动解压到本地文件夹`,
            'success',
          );
          void refreshTasks();
          navigate('download_extract');
        }}
      />

      <BidbotGateModal
        open={gateModal.open}
        mode={gateModal.mode}
        reasonText={gateModal.reasonText}
        config={config}
        bidbotStatus={bidbotStatus}
        onPollStatus={refreshBidbotStatus}
        onWakeSettings={() => void openBidbotSettings()}
        onConfiguredReady={(st) => {
          setBidbotStatus(st);
          setGateModal((prev) => ({ ...prev, open: false }));
          showToast(
            `UKey 与企业结算配置已就绪（${st.enterprise_name || st.user_name}）`,
            'success',
          );
          const pending = pendingActionRef.current;
          pendingActionRef.current = null;
          if (pending) pending();
        }}
        onClose={() => {
          pendingActionRef.current = null;
          setGateModal((prev) => ({ ...prev, open: false }));
        }}
      />

      <DownloadBucketDrawer
        open={bucketOpen}
        bidbotStatus={bidbotStatus}
        localTasks={localTasks}
        downloadDir={localDownloadDir}
        loading={loadingTasks}
        onRefresh={() => void refreshTasks()}
        onNavigateDownloads={() => navigate('download_extract')}
        onOpenUKeySettings={() => {
          setBucketOpen(false);
          void handleOpenBidbotSettings();
        }}
        onStartBidFromLocalTask={(t) =>
          setHandoffPayload({
            notice_id: t.notice_id,
            lot_code: t.lot_code,
            lot_name: t.lot_name,
            package_name: t.package_name,
          })
        }
        onNotify={showToast}
        onClose={() => setBucketOpen(false)}
      />

      <HandoffModal
        open={Boolean(handoffPayload)}
        requestPayload={handoffPayload}
        workbenchUrl={workbenchUrl}
        ukeyProbe={ukeyProbe}
        onChangeWorkbenchUrl={setWorkbenchUrl}
        onGoDownloadFirst={(nid) => navigate('notice_detail', { noticeId: nid })}
        onGoWorkbenchPage={() => navigate('workbench')}
        onClose={() => setHandoffPayload(null)}
      />

      <FilePreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />

      {toast && (
        <div className={`bvp-portal-toast is-${toast.type}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  );
};

export default App;
