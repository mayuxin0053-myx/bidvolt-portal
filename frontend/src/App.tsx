import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api/client';
import { fetchPortalConfig, requestWorkbenchHandoff } from './api/portal';
import {
  createOfflineBidbotStatus,
  fetchBidbotStatus,
  fetchLocalDownloadTasks,
  getSavedWorkbenchUrl,
  openBidbotSettings,
  openLocalFolder,
} from './api/ukey';
import { BidbotGateModal, type BidbotGateMode } from './components/BidbotGateModal';
import { FilePreviewModal, type PreviewTarget } from './components/FilePreviewModal';
import { HandoffModal } from './components/HandoffModal';
import { Navbar } from './components/Navbar';
import { UKeyDownloadModal, type UKeyDownloadTarget } from './components/UKeyDownloadModal';
import {
  buildWorkstationHandoffUrl,
  getWorkbenchSession,
  isPortalSignedOut,
  signOutPortalSession,
  isWorkbenchLoggedIn,
  normalizeWorkbenchUrl,
  openWorkstationUrl,
  type Handoff,
  type WorkbenchSession,
} from './lib/workbenchSession';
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

  const [session, setSession] = useState(getWorkbenchSession);
  const [portalSignedOut, setPortalSignedOut] = useState(isPortalSignedOut);
  const workbenchUrl = session?.workstationUrl || getSavedWorkbenchUrl(
    config?.workbench_default_url || import.meta.env.VITE_DEFAULT_WORKBENCH_URL || 'http://127.0.0.1:8000',
  );

  useEffect(() => {
    const sync = () => {
      setSession(getWorkbenchSession());
      setPortalSignedOut(isPortalSignedOut());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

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

  // 门户弹窗
  const [downloadTarget, setDownloadTarget] = useState<UKeyDownloadTarget | null>(null);
  const [handoff, setHandoff] = useState<Handoff | 'loading' | null>(null);
  const handoffSequence = useRef(0);
  const [handoffToast, setHandoffToast] = useState<{ url: string; project: string } | null>(null);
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

  useEffect(() => {
    if (!handoffToast) return;
    const timer = window.setTimeout(() => setHandoffToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [handoffToast]);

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
      handoffSequence.current++;
      setHandoff(null);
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

  // 点击右上角/设置按钮：直接唤起本机 bidbot 精简合一配置窗（未运行则引导下载启动）
  const handleOpenBidbotSettings = useCallback(async () => {
    const res = await openBidbotSettings();
    if (res.ok) {
      showToast('已打开弈举投标助手设置', 'success');
      void refreshBidbotStatus();
      return;
    }
    pendingActionRef.current = null;
    if (downloadTarget) {
      void refreshBidbotStatus();
      showToast('请先启动弈举投标助手', 'info');
      return;
    }
    setGateModal({
      open: true,
      mode: 'not_running',
      reasonText:
        '请下载并启动弈举投标助手，启动后将自动打开设置窗口。',
    });
  }, [downloadTarget, refreshBidbotStatus, showToast]);

  const handleOpenLocalRootFolder = useCallback(async () => {
    try {
      const res = await openLocalFolder({ open_root: true });
      showToast(`已打开本地招标文件保存目录：${res.path}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '打开本地保存目录失败', 'error');
    }
  }, [showToast]);

  // 点击「下载助手安装包」：只要后端已发布可用安装包，无论本机助手是否在运行都直接触发真实 .exe 下载
  const handleInstallOrConfigureBidbot = useCallback(async () => {
    const latest = config?.latest_client;
    const installerUrl = latest?.download_url || '';
    if (latest?.file_available && installerUrl) {
      const ver = latest.version || '1.0.4';
      const link = document.createElement('a');
      link.href = installerUrl;
      link.setAttribute('download', `BidCopilot_Setup_${ver}.exe`);
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      window.setTimeout(() => link.remove(), 1000);
      showToast(
        `正在下载弈举投标助手 v${ver} 安装包，双击安装后将自动启动并弹出配置窗口`,
        'success',
      );
      return;
    }

    showToast(
      '官网暂未发布可下载的安装包，请联系技术顾问获取最新版「弈举投标助手」安装包',
      'info',
    );
  }, [config, showToast]);

  // 本地任务重试前检查助手配置。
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
            '请先启动弈举投标助手并完成设置，即可下载和解压招标文件。',
        });
        return;
      }
      await openBidbotSettings();
      setGateModal({
        open: true,
        mode: 'not_configured',
        reasonText:
          '请在弈举投标助手中完成设置并保存，即可下载和解压招标文件。',
      });
    },
    [refreshBidbotStatus],
  );

  // 全站公开初始化：仅拉取公开 config，不调用登录态接口
  useEffect(() => {
    void (async () => {
      try {
        const cfg = await fetchPortalConfig();
        setConfig(cfg);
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
    if (!hasActiveLocalTasks && route !== 'download_extract') return;
    const intervalMs = hasActiveLocalTasks ? 2000 : 5000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshTasks();
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [bidbotStatus.reachable, hasActiveLocalTasks, route, refreshTasks]);

  const handleOpenBuy = useCallback(
    (model: 'both' | 'mini' | 'pro' = 'both', plan?: 'api' | 'local') => {
      if (window.BVBuyModal?.open) {
        window.BVBuyModal.open(model, plan);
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
      void refreshBidbotStatus();
      setDownloadTarget(target);
    },
    [refreshBidbotStatus],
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

  const closeHandoff = () => {
    handoffSequence.current++;
    setHandoff(null);
  };

  const handleSignOut = () => {
    signOutPortalSession();
    setSession(null);
    setPortalSignedOut(true);
    closeHandoff();
    setHandoffToast(null);
    showToast('已退出登录（本机助手配置已保留）', 'info');
  };

  const handleSessionChange = (nextSession: WorkbenchSession | null) => {
    setSession(nextSession);
    setPortalSignedOut(isPortalSignedOut());
  };

  const enterWorkbench = (login: WorkbenchSession, project: Handoff) => {
    const url = buildWorkstationHandoffUrl(login.workstationUrl, project);
    handleSessionChange(login);
    closeHandoff();
    openWorkstationUrl(url);
    setHandoffToast({ url, project: project.project_name || project.project_code || project.lot_name });
  };

  const openHandoff = async (payload: WorkbenchHandoffRequest) => {
    const sequence = ++handoffSequence.current;
    setHandoffToast(null);
    if (!isWorkbenchLoggedIn()) setHandoff('loading');
    try {
      const response = await requestWorkbenchHandoff({ ...payload, workbench_url: undefined });
      if (sequence !== handoffSequence.current) return;
      const project = response.handoff;
      if (!response.ok || !project?.handoff_url || !normalizeWorkbenchUrl(project.handoff_url)) {
        throw new Error('交接地址无效');
      }
      const login = getWorkbenchSession();
      if (login) {
        enterWorkbench(login, project);
        return;
      }
      // 门户未登录时，后端无法感知本机助手完成的解压任务。
      const ready = localTasks.some((task) =>
        task.status === 'completed' && project.notice_id && task.notice_id === project.notice_id &&
        (project.lot_code ? task.lot_code === project.lot_code : task.lot_name === project.lot_name) &&
        (!project.package_name || task.package_name === project.package_name ||
          task.packages?.includes(project.package_name)),
      );
      setHandoff({ ...project, download_ready: project.download_ready || ready });
    } catch (error) {
      if (sequence !== handoffSequence.current) return;
      setHandoff(null);
      showToast(error instanceof ApiError ? error.message : '生成投标交接参数失败，请重试', 'error');
    }
  };

  const openHandoffFromSummary = (n: NoticeSummary) => {
    void openHandoff({
      notice_id: n.notice_id,
      lot_id: n.first_lot?.id ?? null,
      lot_code: n.first_lot?.lot_code || '',
      lot_name: n.first_lot?.lot_name || '',
    });
  };

  return (
    <div className="copilot-portal-shell" data-active-route={route}>
      <Navbar
        currentRoute={route}
        bidbotStatus={bidbotStatus}
        workbenchSession={session}
        portalSignedOut={portalSignedOut}
        onSignOut={handleSignOut}
        onNavigate={navigate}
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
              onNavigate={navigate}
              onOpenDownloadModal={openDownloadTargetWithGate}
              onOpenHandoffModal={openHandoff}
              onOpenPreview={(target) => setPreviewTarget(target)}
            />
          )}

          {route === 'download_extract' && (
            <DownloadExtractPage
              config={config}
              bidbotStatus={bidbotStatus}
              localTasks={localTasks}
              downloadDir={localDownloadDir}
              loading={loadingTasks}
              onRefreshTasks={() => void refreshTasks()}
              onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
              onInstallOrConfigureBidbot={() => void handleInstallOrConfigureBidbot()}
              onEnsureBidbotConfigured={(cb) => void ensureBidbotConfigured(cb)}
              onOpenHandoff={openHandoff}
              onNavigate={navigate}
              onNotify={showToast}
            />
          )}

          {route === 'support' && (
            <SupportPage
              config={config}
              bidbotStatus={bidbotStatus}
              onInstallOrConfigureBidbot={() => void handleInstallOrConfigureBidbot()}
              onOpenBuy={handleOpenBuy}
              onNavigate={navigate}
              onNotify={showToast}
            />
          )}

          {route === 'workbench' && (
            <WorkbenchPage
              workbenchUrl={workbenchUrl}
              session={session}
              onSessionChange={handleSessionChange}
            />
          )}
        </div>
      </main>

      <UKeyDownloadModal
        open={Boolean(downloadTarget)}
        target={downloadTarget}
        config={config}
        bidbotStatus={bidbotStatus}
        onRefreshBidbotStatus={refreshBidbotStatus}
        onInstallBidbot={() => void handleInstallOrConfigureBidbot()}
        onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
        onClose={() => setDownloadTarget(null)}
        onCreated={(task) => {
          setDownloadTarget(null);
          showToast(
            `已推送至弈举投标助手（${task.project_code}），下载完成后将自动解压到本地文件夹`,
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
            `弈举投标助手已就绪（${st.enterprise_name || st.user_name}）`,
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

      {handoff && (
        <HandoffModal
          handoff={handoff}
          workbenchUrl={workbenchUrl}
          onLogin={enterWorkbench}
          onGoDownloadFirst={(nid) => navigate('notice_detail', { noticeId: nid })}
          onClose={closeHandoff}
        />
      )}

      {handoffToast && (
        <div className="bvp-handoff-toast" role="status">
          <span className="bvp-handoff-check" aria-hidden="true">✓</span>
          <div>
            <strong>已为您打开弈举投标工作台</strong>
            <span title={handoffToast.project}>{handoffToast.project}</span>
            <a href={handoffToast.url} target="_blank" rel="noopener noreferrer">未自动打开？点此直达</a>
          </div>
          <button className="bvp-handoff-close" type="button" aria-label="关闭提示"
            onClick={() => setHandoffToast(null)}>×</button>
        </div>
      )}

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
