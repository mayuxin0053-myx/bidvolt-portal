import React, { useCallback, useEffect, useRef, useState } from 'react';
import { fallbackInstaller, fetchClientInstaller } from './lib/clientInstaller';
import { fetchPortalConfig } from './api/portal';
import { syncDownloadRecordsToStorage } from './api/storage';
import {
  checkSigningClient,
  type SigningCheck,
  createOfflineBidbotStatus,
  fetchBidbotStatus,
  fetchHelperWorkbenchSession,
  fetchLocalDownloadTasks,
  getSavedWorkbenchUrl,
  helperGetSendBidJob,
  helperRequestSsoTicket,
  helperStartSendBid,
  helperWorkbenchLogout,
  LocalBridgeError,
  openBidbotSettings,
  openLocalFolder,
} from './api/ukey';
import { BidbotGateModal, type BidbotGateMode } from './components/BidbotGateModal';
import { FilePreviewModal, type PreviewTarget } from './components/FilePreviewModal';
import { HandoffModal, type HandoffModalMode } from './components/HandoffModal';
import { Navbar } from './components/Navbar';
import { UKeyDownloadModal, type UKeyDownloadTarget } from './components/UKeyDownloadModal';
import {
  WORKBENCH_WINDOW_NAME,
  buildWorkbenchDirectPathUrl,
  buildWorkbenchSsoUrl,
  isPortalSignedOut,
  normalizeWorkbenchOrigin,
  openWorkbenchTab,
  releasePendingBlankWorkbenchTab,
  rememberWorkbenchOrigin,
  reserveWorkbenchTab,
  releaseReservedWorkbenchTab,
  setPortalSignedOut as rememberPortalSignOut,
  type WorkbenchSession,
} from './lib/workbenchSession';
import {
  checkLoginCompany, isWorkbenchUnavailable, NETWORK_TIP, recoverWorkbenchOrigin,
  rememberLoginCompany, sameWorkbenchSession, type RecoveryLogin,
} from './lib/workbenchRecovery';
import { DownloadExtractPage } from './pages/DownloadExtractPage';
import { HomePage } from './pages/HomePage';
import { NoticeDetailPage, type NoticeBidPayload } from './pages/NoticeDetailPage';
import { NoticesPage } from './pages/NoticesPage';
import { ProductPage } from './pages/ProductPage';
import { SupportPage } from './pages/SupportPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import type {
  BidbotBridgeStatus,
  HelperLoginResponse,
  LocalDownloadTask,
  NoticeSummary,
  PortalConfig,
  PortalRoute,
  SendBidJob,
  SendBidTarget,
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

interface TrackedSendJob {
  job: SendBidJob;
  target: SendBidTarget;
  title: string;
  session: WorkbenchSession;
  originRetried: boolean;
  autoOpenProjectOnSubmit?: boolean;
}

function getReadyArchives(task: LocalDownloadTask) {
  return (task.archives || []).filter((a) => a && a.ready && a.archive_id);
}

function findMatchingLocalTask(
  tasks: LocalDownloadTask[],
  query: {
    local_task_id?: string;
    notice_id?: number | null;
    project_code?: string;
    lot_code?: string;
    lot_name?: string;
  },
): { matchedWithArchive: LocalDownloadTask | null; matchedWithoutArchive: LocalDownloadTask | null } {
  if (query.local_task_id) {
    const exact = tasks.find(
      (t) => t.task_id === query.local_task_id || t.local_task_id === query.local_task_id,
    );
    if (exact && exact.status === 'completed') {
      return getReadyArchives(exact).length > 0
        ? { matchedWithArchive: exact, matchedWithoutArchive: null }
        : { matchedWithArchive: null, matchedWithoutArchive: exact };
    }
    return { matchedWithArchive: null, matchedWithoutArchive: null };
  }

  let withoutArchive: LocalDownloadTask | null = null;
  for (const t of tasks) {
    if (t.status !== 'completed') continue;
    const noticeMatch =
      (query.notice_id != null && t.notice_id != null && Number(t.notice_id) === Number(query.notice_id))
      || (Boolean(query.project_code) && t.project_code === query.project_code);
    if (!noticeMatch) continue;
    const lotMatch =
      (!query.lot_code && !query.lot_name)
      || (query.lot_code && t.lot_code === query.lot_code)
      || (query.lot_name && t.lot_name === query.lot_name)
      || (!t.lot_code && !t.lot_name);
    if (!lotMatch) continue;
    if (getReadyArchives(t).length > 0) {
      return { matchedWithArchive: t, matchedWithoutArchive: null };
    }
    if (!withoutArchive) withoutArchive = t;
  }
  return { matchedWithArchive: null, matchedWithoutArchive: withoutArchive };
}

export const App: React.FC = () => {
  const initial = parseHashRoute();
  const [route, setRoute] = useState<PortalRoute>(initial.route);
  const [noticeId, setNoticeId] = useState<number | null>(initial.noticeId);
  const [noticeKeyword, setNoticeKeyword] = useState('');

  const [installer, setInstaller] = useState(fallbackInstaller);
  const [config, setConfig] = useState<PortalConfig | null>(null);

  // 工作台登录态完全以助手 GET /workbench/session 实时会话为准，绝不读 localStorage 假登录
  const [wbSession, setWbSession] = useState<WorkbenchSession | null>(null);
  const wbSessionRef = useRef<WorkbenchSession | null>(null);
  wbSessionRef.current = wbSession;

  const [portalSignedOut, setPortalSignedOut] = useState(isPortalSignedOut);
  const workbenchUrl = wbSession?.workbench_url || getSavedWorkbenchUrl('');

  const sessionRevision = useRef(0);

  // 本机 bidbot 桌面端脱敏状态
  const [bidbotStatus, setBidbotStatus] = useState<BidbotBridgeStatus>(
    createOfflineBidbotStatus,
  );
  const bidbotStatusRef = useRef<BidbotBridgeStatus>(bidbotStatus);
  bidbotStatusRef.current = bidbotStatus;

  const [gateModal, setGateModal] = useState<{
    open: boolean;
    mode: BidbotGateMode;
    reasonText: string;
  }>({ open: false, mode: 'not_running', reasonText: '' });
  const pendingActionRef = useRef<(() => void) | null>(null);

  const [localTasks, setLocalTasks] = useState<LocalDownloadTask[]>([]);
  const localTasksRef = useRef<LocalDownloadTask[]>(localTasks);
  localTasksRef.current = localTasks;
  const [localDownloadDir, setLocalDownloadDir] = useState<string>('');
  const [loadingTasks, setLoadingTasks] = useState(false);

  // 门户弹窗与送标状态
  const [downloadTarget, setDownloadTarget] = useState<UKeyDownloadTarget | null>(null);
  const signingCheck = useRef<Promise<SigningCheck> | null>(null);
  const [handoffModal, setHandoffModal] = useState<{
    mode: HandoffModalMode;
    target: SendBidTarget | null;
    reloginReason?: string;
    recovery?: RecoveryLogin;
    targetPath?: string;
  } | null>(null);
  const [handoffToast, setHandoffToast] = useState<{ url: string; project: string; label?: string } | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'info' | 'error' } | null>(
    null,
  );

  // 静默送标任务跟踪表（按 job_id 独立轮询，支持连续送多个不同标）
  const [trackedJobs, setTrackedJobs] = useState<Record<string, TrackedSendJob>>({});
  const trackedJobsRef = useRef<Record<string, TrackedSendJob>>({});
  const pollingJobs = useRef(new Set<string>());
  trackedJobsRef.current = trackedJobs;
  // 因 401 暂停、等待同账号同站重登后自动续传的任务集合
  const paused401TargetsRef = useRef<Array<{
    target: SendBidTarget;
    oldUser: string;
    oldWorkbenchUrl: string;
    oldUserId?: string | number;
    originRetried?: boolean;
  }>>([]);
  // 首登强制改密期间暂存的待送标目标
  const pendingAfterPwdChangeRef = useRef<{
    target: SendBidTarget;
    username: string;
    workbenchUrl: string;
    originRetried?: boolean;
  } | null>(null);

  const showToast = useCallback(
    (msg: string, type: 'success' | 'info' | 'error' = 'info') => {
      setToast({ msg, type });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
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
      releasePendingBlankWorkbenchTab();
      const parsed = parseHashRoute();
      setRoute(parsed.route);
      if (parsed.noticeId) setNoticeId(parsed.noticeId);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const refreshWorkbenchSession = useCallback(
    async (expectedWorkbenchOrigin?: string): Promise<WorkbenchSession | null> => {
      const rev = sessionRevision.current;
      const sess = await fetchHelperWorkbenchSession(2000);
      if (rev !== sessionRevision.current) return wbSessionRef.current;
      if (sess) checkLoginCompany(sess);
      if (sess && sess.authenticated && sess.user?.username) {
        if (
          expectedWorkbenchOrigin
          && normalizeWorkbenchOrigin(sess.workbench_url) !== expectedWorkbenchOrigin
        ) {
          // 即使工作站不完全一致，若助手有效也以助手实时会话为准，但仅在匹配时清除退出隐藏标记
          setWbSession(sess);
          return sess;
        }
        rememberWorkbenchOrigin(sess.workbench_url);
        rememberPortalSignOut(false);
        setPortalSignedOut(false);
        setWbSession(sess);
        return sess;
      }
      setWbSession(null);
      return null;
    },
    [],
  );

  // 入口读取 ?workbench=<origin>：立即用 history.replaceState 清除 workbench 参数（保留其他参数与锚点），并向助手核验实时会话
  useEffect(() => {
    const currentUrl = new URL(window.location.href);
    const rawWb = currentUrl.searchParams.get('workbench');
    if (rawWb !== null) {
      const normalizedOrigin = normalizeWorkbenchOrigin(rawWb);
      currentUrl.searchParams.delete('workbench');
      const cleanPath =
        currentUrl.pathname
        + (currentUrl.searchParams.toString() ? `?${currentUrl.searchParams.toString()}` : '')
        + currentUrl.hash;
      window.history.replaceState(null, '', cleanPath);
      if (normalizedOrigin) {
        void refreshWorkbenchSession(normalizedOrigin);
      } else {
        void refreshWorkbenchSession();
      }
    } else {
      void refreshWorkbenchSession();
    }
  }, [refreshWorkbenchSession]);

  const latestStatus = useRef<Promise<BidbotBridgeStatus> | null>(null);
  const refreshBidbotStatus = useCallback(async (): Promise<BidbotBridgeStatus> => {
    let req = (latestStatus.current = fetchBidbotStatus());
    let st = await req;
    while (req !== latestStatus.current) {
      req = latestStatus.current;
      st = await req;
    }
    setBidbotStatus(st);
    return st;
  }, []);

  // 启动 + 聚焦 + 可见 + 5 秒轻轮询同步助手状态与工作台实时会话
  useEffect(() => {
    void refreshBidbotStatus();
    const syncBoth = () => {
      void refreshBidbotStatus();
      void refreshWorkbenchSession();
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') syncBoth();
    };
    window.addEventListener('focus', syncBoth);
    document.addEventListener('visibilitychange', onVis);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') syncBoth();
    }, 5000);
    return () => {
      window.removeEventListener('focus', syncBoth);
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(timer);
    };
  }, [refreshBidbotStatus, refreshWorkbenchSession]);

  const refreshTasks = useCallback(async (opts?: { forceSync?: boolean }) => {
    setLoadingTasks(true);
    try {
      const res = await fetchLocalDownloadTasks();
      if (res.ok) {
        const nextTasks = res.tasks || [];
        setLocalTasks(nextTasks);
        if (res.download_dir) {
          setLocalDownloadDir(res.download_dir);
        }
        if (nextTasks.length > 0) {
          void syncDownloadRecordsToStorage(nextTasks, bidbotStatusRef.current, {
            sourceTrigger: opts?.forceSync ? 'manual_refresh' : 'sync_task_list',
            force: Boolean(opts?.forceSync),
          });
        }
      }
    } catch {
      // local bridge offline
    } finally {
      setLoadingTasks(false);
    }
  }, []);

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
      reasonText: '请下载并启动弈举投标助手，启动后将自动打开设置窗口。',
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

  const handleInstallOrConfigureBidbot = useCallback(async () => {
    const latest = await fetchClientInstaller();
    setInstaller(latest);
    if (latest === fallbackInstaller) {
      // 未登记或文件缺失时，避免直接跳转到 404 页面。
      try {
        const probe = await fetch(latest.url, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(4000) });
        if (probe.status === 404 || probe.status === 410) {
          showToast('官网暂未发布可下载的安装包，请联系技术顾问获取最新版「弈举投标助手」安装包', 'info');
          return;
        }
      } catch {
        // 部分代理不支持 HEAD，仍可尝试正常下载。
      }
    }
    const link = document.createElement('a');
    link.href = latest.url;
    link.download = latest.filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => link.remove(), 1000);
    showToast(`已请求下载弈举投标助手 v${latest.version} 安装包，首次启动时请完成配置`, 'success');
  }, [showToast]);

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
          reasonText: '请先启动弈举投标助手并完成设置，即可下载和解压招标文件。',
        });
        return;
      }
      await openBidbotSettings();
      setGateModal({
        open: true,
        mode: 'not_configured',
        reasonText: '请在弈举投标助手中完成设置并保存，即可下载和解压招标文件。',
      });
    },
    [refreshBidbotStatus],
  );

  useEffect(() => {
    void (async () => {
      try {
        const cfg = await fetchPortalConfig();
        setConfig(cfg);
      } catch {
        // ignore
      }
    })();
  }, []);

  useEffect(() => {
    let active = true;
    void fetchClientInstaller().then((latest) => {
      if (active) setInstaller((current) => current === fallbackInstaller ? latest : current);
    });
    return () => { active = false; };
  }, []);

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
        const hotline = window.BVBoxAssets?.hotline;
        showToast(hotline ? `服务热线：${hotline}（工作日 09:00–18:30）` : '请前往支持页联系技术顾问', 'info');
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
      if (signingCheck.current) return;
      signingCheck.current = checkSigningClient(navigator.userActivation?.isActive === true);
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

  // 同一会话并发失败共享一次查址。退出或重新登录后丢弃迟到的结果。
  const resolving = useRef<{
    session: WorkbenchSession;
    revision: number;
    request: ReturnType<typeof recoverWorkbenchOrigin>;
  } | null>(null);
  const recoverAddress = useCallback(async (
    session: WorkbenchSession, target: SendBidTarget | null, targetPath?: string,
  ): Promise<WorkbenchSession | null> => {
    const revision = sessionRevision.current;
    const isCurrent = () => revision === sessionRevision.current && sameWorkbenchSession(wbSessionRef.current, session);
    if (!isCurrent()) {
      showToast('工作台登录状态已变化，请确认当前账号后重试。', 'info');
      return null;
    }
    let pending = resolving.current;
    if (!pending || pending.revision !== revision || !sameWorkbenchSession(pending.session, session)) {
      pending = { session, revision, request: recoverWorkbenchOrigin(session, isCurrent) };
      resolving.current = pending;
    }
    const result = await pending.request;
    if (resolving.current === pending) resolving.current = null;
    if (revision !== sessionRevision.current) {
      return 'session' in result && wbSessionRef.current === result.session ? result.session : null;
    }
    if ('session' in result) {
      if (!isCurrent() && !sameWorkbenchSession(wbSessionRef.current, result.session)) return null;
      sessionRevision.current++;
      rememberWorkbenchOrigin(result.session.workbench_url);
      rememberLoginCompany(result.session, result.companyName);
      wbSessionRef.current = result.session;
      setWbSession(result.session);
      return result.session;
    }
    const login = result.login;
    if (!login) {
      showToast(result.message, 'error');
      return null;
    }
    if (wbSessionRef.current && !isCurrent()) return null;
    if (login.updatedOrigin) {
      sessionRevision.current++;
      rememberWorkbenchOrigin(login.updatedOrigin);
      rememberLoginCompany();
      wbSessionRef.current = null;
      setWbSession(null);
      if (target) {
        paused401TargetsRef.current.push({
          target, oldUser: login.username, oldUserId: session.user?.id,
          oldWorkbenchUrl: login.updatedOrigin, originRetried: true,
        });
      }
    }
    setHandoffModal({
      mode: login.updatedOrigin ? 'relogin_resume' : 'login_and_bid',
      target, targetPath, recovery: login, reloginReason: result.message,
    });
    return null;
  }, [showToast]);

  // ── 打开工作台指定站内路径（优先补票免登，复用 bidvolt_workbench_window 同标签页） ──
  const openWorkbenchPathWithSso = useCallback(
    async (targetPath: string, fallbackOrigin?: string) => {
      const activeSess = wbSessionRef.current;
      let origin = normalizeWorkbenchOrigin(activeSess?.workbench_url || fallbackOrigin || '');
      if (!origin) {
        navigate('workbench');
        return;
      }
      const reserved = reserveWorkbenchTab();
      let retried = false;
      try {
        let ticketRes;
        try {
          ticketRes = await helperRequestSsoTicket();
        } catch (err) {
          if (!activeSess?.authenticated || !isWorkbenchUnavailable(err)) throw err;
          const next = await recoverAddress(activeSess, null, targetPath);
          if (!next) {
            releaseReservedWorkbenchTab(reserved);
            return;
          }
          retried = true;
          origin = next.workbench_url;
          ticketRes = await helperRequestSsoTicket();
        }
        const url = buildWorkbenchSsoUrl(ticketRes.workbench_url || origin, ticketRes.sso_ticket, targetPath);
        const ok = openWorkbenchTab(url, reserved);
        if (!ok) {
          setHandoffToast({ url, project: '点击直达弈举投标工作台' });
        }
      } catch (err) {
        if (err instanceof LocalBridgeError && err.status === 401) {
          releaseReservedWorkbenchTab(reserved);
          setWbSession(null);
          showToast('工作台会话已失效，请重新登录', 'info');
          navigate('workbench');
          return;
        }
        if (retried || isWorkbenchUnavailable(err)) {
          releaseReservedWorkbenchTab(reserved);
          showToast(isWorkbenchUnavailable(err) ? NETWORK_TIP : '工作台免登失败，请稍后重试。', 'error');
          return;
        }
        const directUrl = buildWorkbenchDirectPathUrl(origin, targetPath);
        const ok = openWorkbenchTab(directUrl, reserved);
        if (!ok) {
          setHandoffToast({ url: directUrl, project: '点击直达弈举投标工作台' });
        }
      }
    },
    [navigate, recoverAddress, showToast],
  );

  const handleOpenWorkbenchNav = useCallback(() => {
    const active = wbSessionRef.current;
    if (active?.authenticated && active.user?.username && active.workbench_url) {
      void openWorkbenchPathWithSso('/home', active.workbench_url);
      return;
    }
    navigate('workbench');
  }, [navigate, openWorkbenchPathWithSso]);

  const handleSignOut = useCallback(async () => {
    sessionRevision.current++;
    rememberLoginCompany();
    wbSessionRef.current = null;
    setWbSession(null);
    await helperWorkbenchLogout();
    rememberPortalSignOut(true);
    setPortalSignedOut(true);
    setHandoffModal(null);
    setHandoffToast(null);
    paused401TargetsRef.current = [];
    pendingAfterPwdChangeRef.current = null;
    showToast('已退出登录（本机助手配置已保留）', 'info');
  }, [showToast]);

  const restoreAssistant = useCallback(async () => {
    const revision = sessionRevision.current;
    const st = await refreshBidbotStatus();
    if (revision !== sessionRevision.current) return;
    if (!st.reachable || !st.running || !st.configured || !st.local_ready) {
      showToast('本机助手尚未就绪，请稍后重试', 'info');
      return;
    }
    rememberPortalSignOut(false);
    setPortalSignedOut(false);
  }, [refreshBidbotStatus, showToast]);

  // ── 发起一次静默送标任务并纳入进度跟踪（一击一项目，同分标多原包合并传进这 1 个写标项目） ──
  const dispatchSilentSendBid = useCallback(
    async (
      target: SendBidTarget,
      activeSess: WorkbenchSession,
      options?: { autoOpenProjectOnSubmit?: boolean; originRetried?: boolean },
    ) => {
      let originRetried = Boolean(options?.originRetried);
      try {
        const start = () => helperStartSendBid({
          notice_id: target.notice_id != null ? String(target.notice_id) : '',
          lot_code: target.lot_code || '',
          lot_name: target.lot_name || '',
          notice_title: target.notice_title || '',
          project_code: target.project_code || '',
          package_name: target.package_name || '',
          local_task_id: target.local_task_id,
          archive_ids: target.archive_ids,
        });
        let started;
        try {
          started = await start();
        } catch (err) {
          if (originRetried || !isWorkbenchUnavailable(err)) throw err;
          const next = await recoverAddress(activeSess, target);
          if (!next) return;
          activeSess = next;
          originRetried = true;
          started = await start();
        }
        const title = target.notice_title || target.lot_name || target.project_code || '当前标书项目';
        let initialJob: SendBidJob = {
          job_id: started.job_id,
          status: started.status === 'failed' ? 'queued' : (started.status as SendBidJob['status']) || 'queued',
          progress: started.status === 'submitted' ? 100 : 0,
          project_id: null,
          project_name: title,
          project_url: null,
          run_id: null,
          parse_status: 'pending',
          project_count: 1,
          completed_count: started.status === 'submitted' ? 1 : 0,
          archive_count: target.archive_ids.length,
          uploaded_count: started.status === 'submitted' ? target.archive_ids.length : 0,
          archives: [],
          error: null,
          workbench_url: activeSess.workbench_url,
        };
        if (started.status === 'submitted') {
          try {
            initialJob = await helperGetSendBidJob(started.job_id);
          } catch {
            // keep initial fallback
          }
        }
        const shouldAutoOpenNow = Boolean(
          options?.autoOpenProjectOnSubmit && initialJob.status === 'submitted' && initialJob.project_id,
        );
        setTrackedJobs((prev) => ({
          ...prev,
          [started.job_id]: {
            job: initialJob,
            target,
            title,
            session: activeSess,
            originRetried,
            autoOpenProjectOnSubmit: shouldAutoOpenNow ? false : Boolean(options?.autoOpenProjectOnSubmit),
          },
        }));
        if (shouldAutoOpenNow && initialJob.project_id) {
          const targetPath = initialJob.project_url || `/projects/${initialJob.project_id}/tender`;
          void openWorkbenchPathWithSso(targetPath, initialJob.workbench_url || activeSess.workbench_url);
        }
      } catch (err) {
        if (err instanceof LocalBridgeError) {
          if (err.status === 401 || err.code === 'SESSION_REVOKED') {
            setWbSession(null);
            paused401TargetsRef.current.push({
              target,
              oldUser: activeSess.user?.username || '',
              oldWorkbenchUrl: activeSess.workbench_url,
              originRetried,
            });
            setHandoffModal({
              mode: 'relogin_resume',
              target,
              reloginReason: '工作台会话已失效，请重新登录以继续送标',
            });
            return;
          }
          if (err.code === 'PASSWORD_CHANGE_REQUIRED') {
            pendingAfterPwdChangeRef.current = {
              target,
              username: activeSess.user?.username || '',
              workbenchUrl: activeSess.workbench_url,
              originRetried,
            };
            showToast('首次登录需先在工作台修改初始密码，改密完成后将自动继续送标', 'info');
            void openWorkbenchPathWithSso('/write-list', activeSess.workbench_url);
            return;
          }
          showToast(isWorkbenchUnavailable(err) ? NETWORK_TIP : err.message, 'error');
          return;
        }
        showToast('静默送标启动失败，请确认本机助手运行正常', 'error');
      }
    },
    [openWorkbenchPathWithSso, recoverAddress, showToast],
  );

  // 首登改密完成后，助手静默同步会话且 must_change_password 变为 false 时，自动恢复暂停的送标任务
  useEffect(() => {
    const pending = pendingAfterPwdChangeRef.current;
    if (!pending) return;
    if (
      wbSession?.authenticated
      && !wbSession.must_change_password
      && wbSession.user?.username === pending.username
      && normalizeWorkbenchOrigin(wbSession.workbench_url) === normalizeWorkbenchOrigin(pending.workbenchUrl)
    ) {
      pendingAfterPwdChangeRef.current = null;
      void dispatchSilentSendBid(pending.target, wbSession, { originRetried: pending.originRetried });
    }
  }, [wbSession, dispatchSilentSendBid]);

  // 每 1.5 秒独立轮询所有在途送标任务，终态停止
  const activeSendJobIds = Object.values(trackedJobs)
    .filter((item) => item.job.status === 'queued' || item.job.status === 'creating' || item.job.status === 'uploading')
    .map((item) => item.job.job_id);

  useEffect(() => {
    if (activeSendJobIds.length === 0) return;
    const pollOnce = async () => {
      for (const jid of activeSendJobIds) {
        const entry = trackedJobsRef.current[jid];
        if (!entry || pollingJobs.current.has(jid) || ['submitted', 'failed'].includes(entry.job.status)) continue;
        pollingJobs.current.add(jid);
        try {
          let latest: SendBidJob;
          try {
            latest = await helperGetSendBidJob(jid);
          } catch (err) {
            if (!(err instanceof LocalBridgeError) || !isWorkbenchUnavailable(err)) continue;
            latest = { ...entry.job, status: 'failed', error: { http_status: err.status, code: err.code } };
          }
          if (trackedJobsRef.current[jid] !== entry) continue;
          // 启动和轮询共享同一次重试额度，不能因为助手返回新 job_id 而重新计数。
          if (latest.status === 'failed' && latest.error && isWorkbenchUnavailable(latest.error)) {
            if (!entry.originRetried) {
              const next = await recoverAddress(entry.session, entry.target);
              // 本轮失败由换址后的任务、登录框或提示接管，不残留旧地址的失败卡片。
              setTrackedJobs((prev) => {
                const jobs = { ...prev };
                delete jobs[jid];
                return jobs;
              });
              if (next) {
                await dispatchSilentSendBid(entry.target, next, {
                  autoOpenProjectOnSubmit: entry.autoOpenProjectOnSubmit, originRetried: true,
                });
              }
              continue;
            }
            latest = { ...latest, error: { ...latest.error, message: NETWORK_TIP } };
          }
          const shouldAutoOpen = Boolean(
            entry.autoOpenProjectOnSubmit && latest.status === 'submitted' && latest.project_id,
          );
          setTrackedJobs((prev) => {
            const cur = prev[jid];
            if (!cur) return prev;
            return {
              ...prev,
              [jid]: {
                ...cur,
                job: latest,
                autoOpenProjectOnSubmit: shouldAutoOpen ? false : cur.autoOpenProjectOnSubmit,
              },
            };
          });
          if (shouldAutoOpen && latest.project_id) {
            const targetPath = latest.project_url || `/projects/${latest.project_id}/tender`;
            void openWorkbenchPathWithSso(targetPath, latest.workbench_url || entry.session.workbench_url);
          }
          if (latest.status === 'failed' && latest.error?.http_status === 401) {
            setWbSession(null);
            const alreadyPaused = paused401TargetsRef.current.some(
              (p) => p.target.local_task_id === entry.target.local_task_id,
            );
            if (!alreadyPaused) {
              paused401TargetsRef.current.push({
                target: entry.target,
                oldUser: entry.session.user?.username || '',
                oldWorkbenchUrl: entry.session.workbench_url,
                originRetried: entry.originRetried,
              });
            }
            setHandoffModal((cur) => cur ?? {
              mode: 'relogin_resume',
              target: entry.target,
              reloginReason: '上传过程中会话已失效，请重新登录以续传未完成分片',
            });
          } else if (latest.status === 'failed' && latest.error?.code === 'PASSWORD_CHANGE_REQUIRED') {
            pendingAfterPwdChangeRef.current = {
              target: entry.target,
              username: entry.session.user?.username || '',
              workbenchUrl: entry.session.workbench_url,
              originRetried: entry.originRetried,
            };
            showToast('首次登录需先在工作台修改初始密码，改密完成后将自动续传剩余标书原包', 'info');
            void openWorkbenchPathWithSso('/write-list', entry.session.workbench_url);
          }
        } catch {
          // transient poll failure, retry next tick
        } finally {
          pollingJobs.current.delete(jid);
        }
      }
    };
    const timer = window.setInterval(() => {
      void pollOnce();
    }, 1500);
    void pollOnce();
    return () => window.clearInterval(timer);
  }, [activeSendJobIds.join(','), dispatchSilentSendBid, openWorkbenchPathWithSso, recoverAddress, showToast]);

  // ── 统一「去投标」入口：先查原包就绪度 → 缺包弹 2 项下载确认；就绪则未登录弹双字段框 / 已登录留页静默送标 ──
  const triggerBidFlow = useCallback(
    async (params: {
      notice_id?: number | null;
      project_code?: string;
      notice_title?: string;
      notice_type_name?: string;
      ended?: boolean;
      lot_id?: number | null;
      lot_code?: string;
      lot_name?: string;
      package_name?: string;
      local_task_id?: string;
    }) => {
      const taskListRes = await fetchLocalDownloadTasks(2500);
      const freshTasks = taskListRes.ok ? (taskListRes.tasks || []) : localTasksRef.current;
      if (taskListRes.ok) {
        setLocalTasks(freshTasks);
      }

      const { matchedWithArchive, matchedWithoutArchive } = findMatchingLocalTask(freshTasks, {
        local_task_id: params.local_task_id,
        notice_id: params.notice_id,
        project_code: params.project_code,
        lot_code: params.lot_code,
        lot_name: params.lot_name,
      });

      if (!matchedWithArchive) {
        if (matchedWithoutArchive) {
          showToast('该历史记录未保留原始压缩包，请重新下载原包或手动选择本地压缩包', 'info');
        }
        if (params.notice_id && params.project_code) {
          openDownloadTargetWithGate({
            notice_id: params.notice_id,
            project_code: params.project_code,
            project_name: params.notice_title || params.project_code,
            notice_type_name: params.notice_type_name,
            ended: params.ended,
            lot_id: params.lot_id ?? null,
            lot_code: params.lot_code || '',
            lot_name: params.lot_name || '',
            package_name: params.package_name || '',
            batch_all_lots: !params.lot_code && !params.lot_name,
          });
        } else {
          showToast('未找到可发送的原始招标压缩包，请先前往国网标讯大厅重新下载原包', 'info');
        }
        return;
      }

      // 官网不弹选包框：一击一项目，同分标多原包全部静默传进同 1 个写标项目后统一触发 1 次解析
      const readyArchives = getReadyArchives(matchedWithArchive);
      const sendTarget: SendBidTarget = {
        notice_id: params.notice_id ?? matchedWithArchive.notice_id,
        project_code: params.project_code || matchedWithArchive.project_code,
        notice_title: params.notice_title || matchedWithArchive.notice_title,
        lot_id: params.lot_id ?? null,
        lot_code: params.lot_code || matchedWithArchive.lot_code,
        lot_name: params.lot_name || matchedWithArchive.lot_name,
        package_name: params.package_name || matchedWithArchive.package_name,
        local_task_id: matchedWithArchive.local_task_id || matchedWithArchive.task_id,
        archive_ids: readyArchives.map((a) => a.archive_id),
        archive_names: readyArchives.map((a) => a.archive_name),
      };

      const activeSess = await refreshWorkbenchSession();
      if (!activeSess || !activeSess.authenticated || !activeSess.user?.username) {
        // 未登录去投标：原地弹双字段登录框（按钮「登录并去投标」）
        setHandoffModal({ mode: 'login_and_bid', target: sendTarget });
        return;
      }

      // 已登录去投标：留在官网不跳页、不自动开标签，后台静默送标！
      await dispatchSilentSendBid(sendTarget, activeSess);
    },
    [dispatchSilentSendBid, openDownloadTargetWithGate, refreshWorkbenchSession, showToast],
  );

  const openBidFromSummary = useCallback(
    (n: NoticeSummary) => {
      void triggerBidFlow({
        notice_id: n.notice_id,
        project_code: n.project_code,
        notice_title: n.project_name,
        notice_type_name: n.notice_type_name,
        ended: n.ended,
        lot_id: n.first_lot?.id ?? null,
        lot_code: n.first_lot?.lot_code || '',
        lot_name: n.first_lot?.lot_name || '',
      });
    },
    [triggerBidFlow],
  );

  const openBidFromDetail = useCallback(
    (payload: NoticeBidPayload) => {
      void triggerBidFlow({
        notice_id: payload.notice_id,
        project_code: payload.project_code,
        notice_title: payload.project_name,
        notice_type_name: payload.notice_type_name,
        ended: payload.ended,
        lot_id: payload.lot_id ?? null,
        lot_code: payload.lot_code || '',
        lot_name: payload.lot_name || '',
        package_name: payload.package_name || '',
      });
    },
    [triggerBidFlow],
  );

  const openBidFromLocalTask = useCallback(
    (task: LocalDownloadTask) => {
      void triggerBidFlow({
        local_task_id: task.local_task_id || task.task_id,
        notice_id: task.notice_id,
        project_code: task.project_code,
        notice_title: task.notice_title,
        lot_code: task.lot_code,
        lot_name: task.lot_name,
        package_name: task.package_name,
      });
    },
    [triggerBidFlow],
  );

  const handleHelperLoginCommon = useCallback((res: HelperLoginResponse) => {
    sessionRevision.current++;
    rememberWorkbenchOrigin(res.workbench_url);
    rememberPortalSignOut(false);
    setPortalSignedOut(false);
    const nextSess: WorkbenchSession = {
      authenticated: true,
      workbench_url: res.workbench_url,
      user: res.user,
      must_change_password: res.must_change_password,
      expires_at: res.expires_at,
    };
    wbSessionRef.current = nextSess;
    setWbSession(nextSess);
    return nextSess;
  }, []);

  // 弹窗登录成功回调（区分：未登录去投标 vs 401 重登续传）
  const handleModalLoginSuccess = useCallback(
    (res: HelperLoginResponse) => {
      const currentModal = handoffModal;
      const nextSess = handleHelperLoginCommon(res);
      setHandoffModal(null);

      if (currentModal?.recovery && !currentModal.target) {
        const path = currentModal.targetPath || '/home';
        const url = res.sso_ticket
          ? buildWorkbenchSsoUrl(res.workbench_url, res.sso_ticket, path)
          : buildWorkbenchDirectPathUrl(res.workbench_url, path);
        if (!openWorkbenchTab(url)) setHandoffToast({ url, project: '点击直达弈举投标工作台' });
        return;
      }

      if (currentModal?.mode === 'relogin_resume') {
        // 401 重登续传：留在官网，仅自动恢复同账号同站暂停的任务
        const paused = paused401TargetsRef.current;
        paused401TargetsRef.current = [];
        const newUser = nextSess.user?.username || '';
        const newOrigin = normalizeWorkbenchOrigin(nextSess.workbench_url);
        let resumed = 0;
        for (const item of paused) {
          if (
            item.oldUser === newUser
            && (item.oldUserId == null || nextSess.user?.id == null || String(item.oldUserId) === String(nextSess.user.id))
            && normalizeWorkbenchOrigin(item.oldWorkbenchUrl) === newOrigin
          ) {
            resumed++;
            void dispatchSilentSendBid(item.target, nextSess, { originRetried: item.originRetried });
          }
        }
        if (resumed > 0) {
          showToast(`已重新登录，正在续传 ${resumed} 个未完成的标书原包`, 'success');
        } else {
          showToast('已切换工作台账号，请重新点击需要投标的项目', 'info');
        }
        return;
      }

      // 未登录点「去投标」成功：后台送标建 1 个项目传齐全部原包，同时先免登打开工作台并在送标落项后自动跳往 /projects/{project_id}/tender
      const target = currentModal?.target;
      if (target) {
        if (res.must_change_password) {
          pendingAfterPwdChangeRef.current = {
            target,
            username: nextSess.user?.username || '',
            workbenchUrl: nextSess.workbench_url,
            originRetried: Boolean(currentModal?.recovery),
          };
          showToast('首次登录需先在工作台修改密码，改密完成后将自动发送标书原包', 'info');
        } else {
          void dispatchSilentSendBid(target, nextSess, {
            autoOpenProjectOnSubmit: true, originRetried: Boolean(currentModal?.recovery),
          });
        }
      }
      const ssoUrl = res.sso_ticket
        ? buildWorkbenchSsoUrl(res.workbench_url, res.sso_ticket, '/write-list')
        : buildWorkbenchDirectPathUrl(res.workbench_url, '/write-list');
      if (ssoUrl) {
        openWorkbenchTab(ssoUrl);
        setHandoffToast({
          url: ssoUrl,
          project: target?.notice_title || target?.project_code || '弈举投标工作台',
        });
      }
    },
    [dispatchSilentSendBid, handleHelperLoginCommon, handoffModal, showToast],
  );

  const visibleJobs = Object.values(trackedJobs);

  return (
    <div className="copilot-portal-shell" data-active-route={route}>
      <Navbar
        currentRoute={route}
        bidbotStatus={bidbotStatus}
        workbenchSession={wbSession}
        portalSignedOut={portalSignedOut}
        onSignOut={() => void handleSignOut()}
        onRestoreAssistant={() => void restoreAssistant()}
        onNavigate={navigate}
        onOpenWorkbenchNav={handleOpenWorkbenchNav}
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
              onTriggerBid={openBidFromSummary}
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
              onTriggerBid={openBidFromSummary}
            />
          )}

          {route === 'notice_detail' && noticeId && (
            <NoticeDetailPage
              noticeId={noticeId}
              config={config}
              onNavigate={navigate}
              onOpenDownloadModal={openDownloadTargetWithGate}
              onOpenHandoffModal={openBidFromDetail}
              onOpenPreview={(target) => setPreviewTarget(target)}
            />
          )}

          {route === 'download_extract' && (
            <DownloadExtractPage
              installer={installer}
              bidbotStatus={bidbotStatus}
              localTasks={localTasks}
              downloadDir={localDownloadDir}
              loading={loadingTasks}
              onRefreshTasks={() => void refreshTasks({ forceSync: true })}
              onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
              onInstallOrConfigureBidbot={() => void handleInstallOrConfigureBidbot()}
              onEnsureBidbotConfigured={(cb) => void ensureBidbotConfigured(cb)}
              onOpenBidFromLocalTask={openBidFromLocalTask}
              onNavigate={navigate}
              onNotify={showToast}
            />
          )}

          {route === 'support' && (
            <SupportPage
              installer={installer}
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
              session={wbSession}
              onLoginSuccess={(res) => {
                handleHelperLoginCommon(res);
              }}
              onOpenWorkbenchHome={() => void openWorkbenchPathWithSso('/home')}
              onSignOut={() => void handleSignOut()}
              onInstallBidbot={() => void handleInstallOrConfigureBidbot()}
            />
          )}
        </div>
      </main>

      <UKeyDownloadModal
        open={Boolean(downloadTarget)}
        target={downloadTarget}
        initialSigning={signingCheck.current}
        installer={installer}
        bidbotStatus={bidbotStatus}
        onRefreshBidbotStatus={refreshBidbotStatus}
        onInstallBidbot={() => void handleInstallOrConfigureBidbot()}
        onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
        onClose={() => { signingCheck.current = null; setDownloadTarget(null); }}
        onCreated={(task) => {
          const createdTarget = downloadTarget;
          signingCheck.current = null;
          setDownloadTarget(null);
          void syncDownloadRecordsToStorage(
            [
              {
                ...task,
                lot_id: createdTarget?.lot_id ?? '',
                batch_all_lots:
                  typeof createdTarget?.batch_all_lots === 'boolean'
                    ? createdTarget.batch_all_lots
                    : null,
              },
            ],
            bidbotStatusRef.current,
            { sourceTrigger: 'create_local_task', force: true },
          );
          showToast(
            `已推送至弈举投标助手（${task.project_code}），下载完成后将自动归档原包并解压到本地文件夹`,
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
        installer={installer}
        onInstallBidbot={() => void handleInstallOrConfigureBidbot()}
        bidbotStatus={bidbotStatus}
        onPollStatus={refreshBidbotStatus}
        onWakeSettings={() => void openBidbotSettings()}
        onConfiguredReady={(st) => {
          setBidbotStatus(st);
          setGateModal((prev) => ({ ...prev, open: false }));
          showToast(`弈举投标助手已就绪（${st.enterprise_name || st.user_name}）`, 'success');
          const pending = pendingActionRef.current;
          pendingActionRef.current = null;
          if (pending) pending();
        }}
        onClose={() => {
          pendingActionRef.current = null;
          setGateModal((prev) => ({ ...prev, open: false }));
        }}
      />

      {handoffModal && (
        <HandoffModal
          mode={handoffModal.mode}
          target={handoffModal.target}
          workbenchUrl={workbenchUrl}
          reloginReason={handoffModal.reloginReason}
          recovery={handoffModal.recovery}
          onLoginSuccess={handleModalLoginSuccess}
          onInstallBidbot={() => void handleInstallOrConfigureBidbot()}
          onClose={() => setHandoffModal(null)}
        />
      )}

      {/* 后台静默送标轻量进度与「已加入标书撰写列表 · 去查看」轻提示（纯行内样式，零修改原版 CSS） */}
      {visibleJobs.length > 0 && (
        <div
          id="bvp-send-bid-stack"
          role="status"
          style={{
            position: 'fixed',
            right: 22,
            bottom: handoffToast ? 112 : 24,
            zIndex: 1050,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            width: 340,
            maxWidth: 'calc(100vw - 32px)',
          }}
        >
          {visibleJobs.map(({ job, title, session }) => {
            const isDone = job.status === 'submitted';
            const isFailed = job.status === 'failed';
            const archiveCount = Math.max(
              1,
              Number(job.archive_count ?? job.archives?.length ?? 1),
            );
            const uploadedCount = Number(job.uploaded_count ?? (isDone ? archiveCount : 0));
            const isMultiArchive = archiveCount > 1;
            const displayName = job.project_name || title;
            const targetPath = job.project_url || (job.project_id ? `/projects/${job.project_id}/tender` : '/write-list');
            return (
              <div
                key={job.job_id}
                data-send-bid-job={job.job_id}
                data-send-bid-status={job.status}
                data-project-count="1"
                data-archive-count={archiveCount}
                data-project-id={job.project_id || ''}
                data-target-path={targetPath}
                style={{
                  background: '#FFFFFF',
                  border: isFailed ? '1px solid #FECACA' : '1px solid #C8DDD8',
                  borderRadius: 12,
                  padding: '12px 14px',
                  boxShadow: '0 8px 24px rgba(15, 45, 40, 0.14)',
                  fontSize: 13,
                  color: '#142120',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong
                    title={displayName}
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 13,
                      color: isFailed ? '#B91C1C' : '#0B5D4B',
                    }}
                  >
                    {isDone
                      ? (isMultiArchive ? `✓ 已加入标书撰写列表（含 ${archiveCount} 个包）` : '✓ 已加入标书撰写列表')
                      : isFailed
                        ? (job.error?.http_status === 401 ? '会话已失效，请重新登录' : '送标未完成')
                        : (isMultiArchive
                          ? `正在后台送标（已传 ${uploadedCount}/${archiveCount} 个包）${job.progress}%`
                          : `正在后台送标 ${job.progress}%`)}
                  </strong>
                  <button
                    type="button"
                    aria-label="关闭送标提示"
                    onClick={() =>
                      setTrackedJobs((prev) => {
                        const next = { ...prev };
                        delete next[job.job_id];
                        return next;
                      })
                    }
                    style={{
                      background: 'none',
                      border: 0,
                      color: '#7C8D8B',
                      cursor: 'pointer',
                      fontSize: 16,
                      lineHeight: 1,
                      padding: 0,
                    }}
                  >
                    ×
                  </button>
                </div>

                <div
                  style={{
                    marginTop: 4,
                    fontSize: 12,
                    color: '#4E605E',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={displayName}
                >
                  {displayName}
                </div>

                {!isDone && !isFailed && (
                  <div
                    style={{
                      marginTop: 8,
                      height: 5,
                      borderRadius: 999,
                      background: '#E6F0EE',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.max(8, Math.min(100, job.progress))}%`,
                        height: '100%',
                        background: '#0F766E',
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                )}

                {isDone && (
                  <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 12, color: '#5B6E72' }}>
                      {isMultiArchive ? `已加入 1 个写标项目（含 ${archiveCount} 个原包）` : '已加入标书撰写列表'}
                    </span>
                    <button
                      type="button"
                      data-send-bid-view={job.job_id}
                      onClick={() => void openWorkbenchPathWithSso(targetPath, job.workbench_url || session.workbench_url)}
                      style={{
                        background: 'none',
                        border: 0,
                        padding: 0,
                        color: '#0F766E',
                        fontWeight: 600,
                        fontSize: 12,
                        cursor: 'pointer',
                        textDecoration: 'underline',
                      }}
                    >
                      去查看 →
                    </button>
                  </div>
                )}

                {isFailed && job.error?.message && (
                  <div style={{ marginTop: 6, fontSize: 12, color: '#B91C1C' }}>
                    {job.error.message}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {handoffToast && (
        <div className="bvp-handoff-toast" role="status">
          <span className="bvp-handoff-check" aria-hidden="true">✓</span>
          <div>
            <strong>已为您打开弈举投标工作台</strong>
            <span title={handoffToast.project}>{handoffToast.project}</span>
            <a
              href={handoffToast.url}
              target={WORKBENCH_WINDOW_NAME}
              onClick={(event) => {
                event.preventDefault();
                openWorkbenchTab(handoffToast.url);
              }}
            >未自动打开？点此直达</a>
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
