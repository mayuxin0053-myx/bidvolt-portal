import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchBidDownloadTasks,
  fetchPortalConfig,
  fetchPortalSession,
  fetchPortalStats,
  fetchUnzipTasks,
  logoutPortal,
} from './api/portal';
import {
  getSavedUKeyDaemonUrl,
  getSavedWorkbenchUrl,
  probeLocalUKey,
} from './api/ukey';
import { DownloadBucketDrawer } from './components/DownloadBucketDrawer';
import { FilePreviewModal, type PreviewTarget } from './components/FilePreviewModal';
import { HandoffModal } from './components/HandoffModal';
import { LoginModal } from './components/LoginModal';
import { Navbar } from './components/Navbar';
import { UKeyDownloadModal, type UKeyDownloadTarget } from './components/UKeyDownloadModal';
import { UKeySettingsDrawer } from './components/UKeySettingsDrawer';
import { DownloadExtractPage } from './pages/DownloadExtractPage';
import { HomePage } from './pages/HomePage';
import { NoticeDetailPage } from './pages/NoticeDetailPage';
import { NoticesPage } from './pages/NoticesPage';
import { ProductPage } from './pages/ProductPage';
import { SupportPage } from './pages/SupportPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import type {
  BidDownloadTask,
  Enterprise,
  NoticeSummary,
  PortalConfig,
  PortalRoute,
  PortalStats,
  PortalUser,
  UKeyProbeResult,
  UnzipTask,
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
  const [user, setUser] = useState<PortalUser | null>(null);
  const [enterprise, setEnterprise] = useState<Enterprise | null>(null);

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

  const [bidTasks, setBidTasks] = useState<BidDownloadTask[]>([]);
  const [unzipTasks, setUnzipTasks] = useState<UnzipTask[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);

  // Modals & Drawers
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginHint, setLoginHint] = useState('');
  const [bucketOpen, setBucketOpen] = useState(false);
  const [ukeySettingsOpen, setUKeySettingsOpen] = useState(false);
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

  const refreshTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      const [bdRes, uzRes] = await Promise.all([
        fetchBidDownloadTasks({ page: 1, per_page: 50 }),
        fetchUnzipTasks(),
      ]);
      setBidTasks(bdRes.tasks || []);
      setUnzipTasks(uzRes.tasks || []);
    } catch {
      // unauthenticated or network error
    } finally {
      setLoadingTasks(false);
    }
  }, []);

  const runUKeyProbe = useCallback(
    async (overrideUrl?: string) => {
      setProbingUKey(true);
      try {
        const res = await probeLocalUKey(overrideUrl || ukeyDaemonUrl);
        setUKeyProbe(res);
      } finally {
        setProbingUKey(false);
      }
    },
    [ukeyDaemonUrl],
  );

  useEffect(() => {
    void (async () => {
      try {
        const [cfg, sess, st] = await Promise.all([
          fetchPortalConfig(),
          fetchPortalSession(),
          fetchPortalStats(),
        ]);
        setConfig(cfg);
        setStats(st);
        if (cfg.workbench_default_url) {
          setWorkbenchUrl((prev) => getSavedWorkbenchUrl(cfg.workbench_default_url || prev));
        }
        if (cfg.ukey_daemon_url) {
          setUKeyDaemonUrl((prev) => getSavedUKeyDaemonUrl(cfg.ukey_daemon_url || prev));
        }
        if (sess.authenticated && sess.user) {
          setUser(sess.user);
          setEnterprise(sess.enterprise);
        }
      } catch {
        // handled on individual views
      }
    })();
  }, []);

  useEffect(() => {
    if (user) {
      void refreshTasks();
    } else {
      setBidTasks([]);
      setUnzipTasks([]);
    }
  }, [user, refreshTasks]);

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

  const handleLoginSuccess = (loggedUser: PortalUser, loggedEnterprise: Enterprise | null) => {
    setUser(loggedUser);
    setEnterprise(loggedEnterprise);
    setLoginOpen(false);
    setLoginHint('');
    showToast(`欢迎回来，${loggedUser.display_name || loggedUser.username}`, 'success');
  };

  const handleLogout = async () => {
    try {
      await logoutPortal();
    } catch {
      // ignore
    }
    setUser(null);
    setEnterprise(null);
    setBidTasks([]);
    setUnzipTasks([]);
    showToast('已安全退出登录，当前为访客模式', 'info');
  };

  const openDownloadFromSummary = (n: NoticeSummary) => {
    setDownloadTarget({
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
  };

  const openHandoffFromSummary = (n: NoticeSummary) => {
    setHandoffPayload({
      notice_id: n.notice_id,
      lot_id: n.first_lot?.id ?? null,
      lot_code: n.first_lot?.lot_code || '',
      lot_name: n.first_lot?.lot_name || '',
    });
  };

  const bucketCount = bidTasks.length + unzipTasks.length;

  return (
    <div className="copilot-portal-shell" data-active-route={route}>
      <Navbar
        currentRoute={route}
        user={user}
        enterprise={enterprise}
        bucketCount={bucketCount}
        onNavigate={(r) => navigate(r)}
        onOpenBucket={() => {
          setBucketOpen(true);
          if (user) void refreshTasks();
        }}
        onOpenLogin={() => {
          setLoginHint('');
          setLoginOpen(true);
        }}
        onOpenUKeySettings={() => {
          setUKeySettingsOpen(true);
          void runUKeyProbe();
        }}
        onLogout={() => void handleLogout()}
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
              user={user}
              config={config}
              onNavigate={(r) => navigate(r)}
              onOpenDownloadModal={(target) => setDownloadTarget(target)}
              onOpenHandoffModal={(payload) => setHandoffPayload(payload)}
              onOpenPreview={(target) => setPreviewTarget(target)}
            />
          )}

          {route === 'download_extract' && (
            <DownloadExtractPage
              user={user}
              config={config}
              ukeyProbe={ukeyProbe}
              probing={probingUKey}
              bidTasks={bidTasks}
              unzipTasks={unzipTasks}
              loading={loadingTasks}
              onRecheckUKey={() => void runUKeyProbe()}
              onRefreshTasks={() => void refreshTasks()}
              onOpenLogin={() => {
                setLoginHint('');
                setLoginOpen(true);
              }}
              onOpenUKeySettings={() => setUKeySettingsOpen(true)}
              onOpenHandoff={(payload) => setHandoffPayload(payload)}
              onOpenPreview={(target) => setPreviewTarget(target)}
              onNotify={showToast}
            />
          )}

          {route === 'support' && (
            <SupportPage
              config={config}
              ukeyProbe={ukeyProbe}
              probing={probingUKey}
              onRecheckUKey={() => void runUKeyProbe()}
              onOpenUKeySettings={() => setUKeySettingsOpen(true)}
              onOpenBuy={handleOpenBuy}
              onNavigate={(r) => navigate(r)}
              onNotify={showToast}
            />
          )}

          {route === 'workbench' && (
            <WorkbenchPage
              user={user}
              enterprise={enterprise}
              config={config}
              workbenchUrl={workbenchUrl}
              stats={stats}
              bidTaskCount={bidTasks.length}
              onChangeWorkbenchUrl={setWorkbenchUrl}
              onLoginSuccess={handleLoginSuccess}
              onLogout={() => void handleLogout()}
              onNavigate={(r) => navigate(r)}
              onNotify={showToast}
            />
          )}
        </div>
      </main>

      <LoginModal
        open={loginOpen}
        config={config}
        hint={loginHint}
        onClose={() => setLoginOpen(false)}
        onSuccess={handleLoginSuccess}
      />

      <UKeyDownloadModal
        open={Boolean(downloadTarget)}
        target={downloadTarget}
        user={user}
        config={config}
        ukeyProbe={ukeyProbe}
        probing={probingUKey}
        onRecheckUKey={() => void runUKeyProbe()}
        onOpenLogin={(hint) => {
          setLoginHint(hint);
          setLoginOpen(true);
        }}
        onOpenUKeySettings={() => setUKeySettingsOpen(true)}
        onClose={() => setDownloadTarget(null)}
        onCreated={(count, firstTask) => {
          setDownloadTarget(null);
          showToast(
            firstTask
              ? `已创建标书下载任务 #${firstTask.id}（待 bidbot 领取），正在跳转下载与解压页`
              : `已批量创建 ${count} 条标书下载任务，正在跳转下载与解压页`,
            'success',
          );
          void refreshTasks();
          navigate('download_extract');
        }}
      />

      <UKeySettingsDrawer
        open={ukeySettingsOpen}
        ukeyDaemonUrl={ukeyDaemonUrl}
        ukeyProbe={ukeyProbe}
        probing={probingUKey}
        user={user}
        enterprise={enterprise}
        config={config}
        onChangeDaemonUrl={setUKeyDaemonUrl}
        onRecheck={(url) => void runUKeyProbe(url)}
        onClose={() => setUKeySettingsOpen(false)}
        onNotify={showToast}
      />

      <DownloadBucketDrawer
        open={bucketOpen}
        user={user}
        bidTasks={bidTasks}
        unzipTasks={unzipTasks}
        loading={loadingTasks}
        onRefresh={() => void refreshTasks()}
        onOpenLogin={() => {
          setLoginHint('');
          setLoginOpen(true);
        }}
        onNavigateDownloads={() => navigate('download_extract')}
        onOpenUKeySettings={() => {
          setBucketOpen(false);
          setUKeySettingsOpen(true);
        }}
        onStartBidFromBidTask={(t) =>
          setHandoffPayload({
            notice_id: t.notice_id,
            lot_code: t.lot_code,
            lot_name: t.lot_name,
            package_name: t.package_name,
            bid_download_task_id: t.id,
            unzip_task_id: t.unzip_task_id,
          })
        }
        onStartBidFromUnzipTask={(u) => setHandoffPayload({ unzip_task_id: u.id })}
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
