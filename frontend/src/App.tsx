import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { fallbackInstaller, fetchClientInstaller } from './lib/clientInstaller';
import { buildQuery } from './api/client';
import { fetchNoticeLotsPublic, fetchPortalConfig } from './api/portal';
import {
  initFluidRubberBand,
  initFluidTactilePress,
  initLiquidGlassPointer,
  initLiquidGlassScrollEdge,
} from './lib/fluidPhysics';
import { resolveRouteDirection, scheduleIdlePortalWarmup } from './lib/routePrefetch';
import { smoothScrollToTop } from './lib/smoothScroll';
import { LotSelectModal, type LotSelection } from './components/LotSelectModal';
import {
  matchDownloads, NO_LOTS, noticeLots, selectionFields, summaryLots, supportsMultiLot, UPGRADE_BID,
} from './lib/lotSelection';
import { useDownloadRecords } from './lib/useDownloadRecords';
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
import { LiquidGlassFilterDefs } from './components/LiquidGlassFilterDefs';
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
  DownloadLot,
  HelperLoginResponse,
  LocalDownloadTask,
  NoticeSummary,
  PortalConfig,
  PortalRoute,
  SendBidJob,
  SendBidTarget,
} from './types/api';

function parseHashRoute(): { route: PortalRoute; noticeId: number | null; noticeQuery?: string } {
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw) return { route: 'home', noticeId: null };
  if (raw.startsWith('notices?')) {
    return { route: 'notices', noticeId: null, noticeQuery: raw.slice('notices'.length) };
  }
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
  highlight: number;
  alreadySubmitted: boolean;
  job: SendBidJob;
  target: SendBidTarget;
  title: string;
  session: WorkbenchSession;
  originRetried: boolean;
  autoOpenProjectOnSubmit?: boolean;
}

// 每次重复点击用新序号重挂卡片，轮询更新不会重置高亮计时器。
function SendJobFrame({ highlight, style, ...props }: React.HTMLAttributes<HTMLDivElement> & { highlight: number }) {
  const [active, setActive] = useState(Boolean(highlight));
  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setActive(false), 1800);
    return () => window.clearTimeout(timer);
  }, [highlight]);
  return <div {...props} style={{
    ...style,
    ...(active ? { border: '1px solid #0F766E', boxShadow: '0 0 0 4px #99F6E4, 0 12px 32px #0F766E40' } : {}),
    transition: 'border-color .2s, box-shadow .2s',
  }} />;
}

export const App: React.FC = () => {
  const initial = parseHashRoute();
  const [route, setRoute] = useState<PortalRoute>(initial.route);
  const [noticeId, setNoticeId] = useState<number | null>(initial.noticeId);
  // 在详情页保留大厅最后一次的查询串，普通导航则从空条件或首页搜索词开始。
  const [noticeQuery, setNoticeQuery] = useState(initial.noticeQuery ?? '');
  const [noticesTheme, setNoticesTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('bv.notices.theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const handleChangeNoticesTheme = (next: 'light' | 'dark') => {
    setNoticesTheme(next);
    try {
      localStorage.setItem('bv.notices.theme', next);
    } catch {
      // Storage may be disabled. Keep the selection for this session.
    }
  };
  const isThemeSwitchableRoute =
    route === 'product'
    || route === 'notices'
    || route === 'notice_detail'
    || route === 'download_extract'
    || route === 'support'
    || route === 'workbench';
  const darkHeader = route === 'home' || (isThemeSwitchableRoute && noticesTheme === 'dark');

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

  const [gateModal, setGateModal] = useState<{
    open: boolean;
    mode: BidbotGateMode;
    reasonText: string;
  }>({ open: false, mode: 'not_running', reasonText: '' });
  const pendingActionRef = useRef<((helper: BidbotBridgeStatus) => void) | null>(null);

  const [localTasks, setLocalTasks] = useState<LocalDownloadTask[]>([]);
  const [localDownloadDir, setLocalDownloadDir] = useState<string>('');
  const [loadingTasks, setLoadingTasks] = useState(false);
  const records = useDownloadRecords(config?.download_recording_enabled === true, bidbotStatus, localTasks);

  // 门户弹窗与送标状态
  const [selection, setSelection] = useState<LotSelection | null>(null);
  const selectionRequest = useRef(0);
  const highlightSeq = useRef(0);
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
  const toastSeq = useRef(0);
  const [toast, setToast] = useState<{ seq: number; msg: string; type: 'success' | 'info' | 'error' } | null>(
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
      setToast({ msg, type, seq: ++toastSeq.current });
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

  const routeRef = useRef<PortalRoute>(route);
  routeRef.current = route;
  const noticeIdRef = useRef<number | null>(noticeId);
  noticeIdRef.current = noticeId;
  const shellRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const mainContainerRef = useRef<HTMLDivElement>(null);
  const activeStageAnimRef = useRef<Animation | null>(null);
  const activeGhostViewportRef = useRef<HTMLDivElement | null>(null);
  const activeGhostAnimRef = useRef<Animation | null>(null);
  const activeGhostTimerRef = useRef<number | null>(null);
  const pendingStageGlideRef = useRef<{ dir: 1 | -1; sectionId?: string } | null>(null);
  const [homeKeepAlive, setHomeKeepAlive] = useState<boolean>(() => initial.route === 'home');
  const [productTargetSection, setProductTargetSection] = useState<{ id: string; seq: number } | null>(null);

  useEffect(() => {
    if (route === 'home' && !homeKeepAlive) {
      setHomeKeepAlive(true);
    }
  }, [route, homeKeepAlive]);

  useEffect(() => {
    const cleanGlass = initLiquidGlassPointer();
    const cleanRubber = initFluidRubberBand();
    const cleanScrollEdge = initLiquidGlassScrollEdge();
    const cleanTactilePress = initFluidTactilePress();
    const cleanWarmup = scheduleIdlePortalWarmup();
    return () => {
      cleanGlass();
      cleanRubber();
      cleanScrollEdge();
      cleanTactilePress();
      cleanWarmup();
      if (activeGhostTimerRef.current !== null) {
        window.clearTimeout(activeGhostTimerRef.current);
      }
      if (activeGhostAnimRef.current) {
        activeGhostAnimRef.current.cancel();
      }
      if (activeGhostViewportRef.current) {
        activeGhostViewportRef.current.remove();
      }
    };
  }, []);

  const clearOutgoingGhost = useCallback(() => {
    if (activeGhostTimerRef.current !== null) {
      window.clearTimeout(activeGhostTimerRef.current);
      activeGhostTimerRef.current = null;
    }
    if (activeGhostAnimRef.current) {
      const anim = activeGhostAnimRef.current;
      activeGhostAnimRef.current = null;
      anim.cancel();
    }
    if (activeGhostViewportRef.current) {
      activeGhostViewportRef.current.remove();
      activeGhostViewportRef.current = null;
    }
  }, []);

  const spawnOutgoingGhost = useCallback(
    (fromRoute: PortalRoute, dir: 1 | -1) => {
      const shellEl = shellRef.current;
      const containerEl = mainContainerRef.current;
      const mainEl = mainRef.current;
      if (!shellEl || !containerEl) return;

      let startOpacity = 1;
      if (activeStageAnimRef.current && mainEl) {
        const computedOp = Number.parseFloat(window.getComputedStyle(mainEl).opacity);
        if (Number.isFinite(computedOp)) {
          startOpacity = Math.min(1, Math.max(0.16, computedOp));
        }
        activeStageAnimRef.current.cancel();
        activeStageAnimRef.current = null;
      }

      clearOutgoingGhost();

      const sourceEl =
        fromRoute === 'home'
          ? containerEl.querySelector<HTMLElement>('.bvp-hv2-root:not(.is-keepalive-hidden)')
          : (Array.from(containerEl.children).find(
              (el): el is HTMLElement =>
                el instanceof HTMLElement && !el.classList.contains('bvp-hv2-root'),
            ) ?? null);

      if (!sourceEl) return;
      const rect = sourceEl.getBoundingClientRect();
      const vh = window.innerHeight;
      if (rect.width < 12 || rect.bottom <= 0 || rect.top >= vh) return;

      const clone = sourceEl.cloneNode(true) as HTMLElement;
      clone.removeAttribute('id');
      clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
      clone
        .querySelectorAll('a, button, input, select, textarea, [tabindex]')
        .forEach((node) => node.setAttribute('tabindex', '-1'));

      const srcCanvases = sourceEl.querySelectorAll('canvas');
      const dstCanvases = clone.querySelectorAll('canvas');
      for (let i = 0; i < srcCanvases.length && i < dstCanvases.length; i++) {
        const sc = srcCanvases[i];
        const dc = dstCanvases[i];
        if (sc.width <= 0 || sc.height <= 0) continue;
        const cr = sc.getBoundingClientRect();
        if (cr.bottom <= -40 || cr.top >= vh + 40) continue;
        try {
          dc.width = sc.width;
          dc.height = sc.height;
          dc.getContext('2d')?.drawImage(sc, 0, 0);
        } catch {
          // Ignore non-2D or cross-origin canvases safely
        }
      }

      const ghostViewport = document.createElement('div');
      ghostViewport.className = 'bvp-route-ghost-viewport';
      ghostViewport.setAttribute('aria-hidden', 'true');

      const ghostLayer = document.createElement('div');
      ghostLayer.className = 'bvp-route-ghost-layer';
      ghostLayer.style.left = `${rect.left}px`;
      ghostLayer.style.top = `${rect.top}px`;
      ghostLayer.style.width = `${rect.width}px`;
      ghostLayer.appendChild(clone);
      ghostViewport.appendChild(ghostLayer);
      shellEl.appendChild(ghostViewport);
      activeGhostViewportRef.current = ghostViewport;

      if (typeof ghostLayer.animate === 'function') {
        const anim = ghostLayer.animate(
          [
            { opacity: startOpacity, transform: 'translate3d(0, 0, 0)' },
            { opacity: 0, transform: `translate3d(${-dir * 14}px, 0, 0)` },
          ],
          {
            duration: 245,
            easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
            fill: 'forwards',
          },
        );
        activeGhostAnimRef.current = anim;
        const cleanup = () => {
          if (activeGhostViewportRef.current === ghostViewport) {
            clearOutgoingGhost();
          } else {
            ghostViewport.remove();
          }
        };
        anim.onfinish = cleanup;
        anim.oncancel = cleanup;
        activeGhostTimerRef.current = window.setTimeout(cleanup, 300);
      } else {
        ghostViewport.remove();
        activeGhostViewportRef.current = null;
      }
    },
    [clearOutgoingGhost],
  );

  useLayoutEffect(() => {
    const pending = pendingStageGlideRef.current;
    if (!pending) return;
    pendingStageGlideRef.current = null;

    if (!pending.sectionId) {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    } else {
      const targetEl = document.getElementById(pending.sectionId);
      if (targetEl) {
        const top = targetEl.getBoundingClientRect().top + window.scrollY - 82;
        window.scrollTo({ top: Math.max(0, top), behavior: 'instant' as ScrollBehavior });
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      }
    }

    const stageEl = mainRef.current;
    if (stageEl && typeof stageEl.animate === 'function') {
      if (activeStageAnimRef.current) {
        activeStageAnimRef.current.cancel();
        activeStageAnimRef.current = null;
      }
      const anim = stageEl.animate(
        [
          { opacity: 0, transform: `translate3d(${pending.dir * 15}px, 0, 0)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        {
          duration: 285,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
      );
      activeStageAnimRef.current = anim;
      const clear = () => {
        if (activeStageAnimRef.current === anim) {
          activeStageAnimRef.current = null;
        }
      };
      anim.onfinish = clear;
      anim.oncancel = clear;
    }
  }, [route, noticeId]);

  const navigate = useCallback(
    (
      nextRoute: PortalRoute,
      params?: {
        q?: string;
        noticeId?: number;
        noticeQuery?: string;
        section?: string;
        sharedFromEl?: HTMLElement | null;
      },
    ) => {
      const prevRoute = routeRef.current;
      const resolvedNoticeQuery =
        nextRoute === 'notices'
          ? (params?.noticeQuery ?? buildQuery({ q: params?.q }))
          : undefined;
      const targetHash =
        nextRoute === 'notices'
          ? `notices${resolvedNoticeQuery ?? ''}`
          : nextRoute === 'notice_detail' && params?.noticeId
            ? `notice_detail/${params.noticeId}`
            : nextRoute;
      const isSamePage =
        nextRoute === prevRoute
        && (nextRoute !== 'notice_detail' || !params?.noticeId || params.noticeId === noticeIdRef.current);

      if (isSamePage && params?.q === undefined && params?.noticeQuery === undefined && !params?.section) {
        smoothScrollToTop();
        return;
      }

      const targetSectionPayload =
        nextRoute === 'product' && params?.section
          ? { id: params.section, seq: Date.now() }
          : null;

      const scrollToTargetSectionInstant = (sectionId?: string) => {
        if (!sectionId) {
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
          return;
        }
        const el = document.getElementById(sectionId);
        if (el) {
          const top = el.getBoundingClientRect().top + window.scrollY - 82;
          window.scrollTo({ top: Math.max(0, top), behavior: 'instant' as ScrollBehavior });
        } else {
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        }
      };

      const applyRouteChange = (skipInstantScroll = false) => {
        if (nextRoute === 'home') {
          setHomeKeepAlive(true);
        }
        if (nextRoute === 'notices' && resolvedNoticeQuery !== undefined) {
          setNoticeQuery(resolvedNoticeQuery);
        }
        if (nextRoute === 'notice_detail' && params?.noticeId) {
          setNoticeId(params.noticeId);
        }
        setProductTargetSection(targetSectionPayload);
        setRoute(nextRoute);
        if (!skipInstantScroll) {
          scrollToTargetSectionInstant(targetSectionPayload?.id);
        }
      };

      const prefersReduced =
        typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const hasOpenDialog = Boolean(document.querySelector('dialog[open]'));
      const docWithVT = document as Document & {
        startViewTransition?: (cb: () => void) => { finished: Promise<void> };
      };

      if (
        !isSamePage
        && nextRoute === 'product'
        && targetSectionPayload
        && params?.sharedFromEl
        && !prefersReduced
        && !hasOpenDialog
        && typeof docWithVT.startViewTransition === 'function'
      ) {
        clearOutgoingGhost();
        if (activeStageAnimRef.current) {
          activeStageAnimRef.current.cancel();
          activeStageAnimRef.current = null;
        }
        const sourceCard = params.sharedFromEl;
        document.documentElement.dataset.vtSharedCard = 'true';
        const innerEl = sourceCard.querySelector<HTMLElement>('.bvp-nh-promo-inner, .bvp-de-promo-inner');
        const morphSource =
          innerEl && sourceCard.offsetHeight > window.innerHeight * 1.18 ? innerEl : sourceCard;
        morphSource.style.viewTransitionName = 'bvp-shared-station-card';
        try {
          const vt = docWithVT.startViewTransition(() => {
            morphSource.style.viewTransitionName = '';
            window.history.pushState(null, '', `#${targetHash}`);
            flushSync(() => {
              setProductTargetSection(targetSectionPayload);
              setRoute(nextRoute);
            });
            scrollToTargetSectionInstant(targetSectionPayload.id);
          });
          void vt.finished.finally(() => {
            morphSource.style.viewTransitionName = '';
            delete document.documentElement.dataset.vtSharedCard;
          });
          return;
        } catch {
          morphSource.style.viewTransitionName = '';
          delete document.documentElement.dataset.vtSharedCard;
        }
      }

      if (!isSamePage && !prefersReduced && !hasOpenDialog) {
        const dir = resolveRouteDirection(prevRoute, nextRoute) || 1;
        spawnOutgoingGhost(prevRoute, dir);
        pendingStageGlideRef.current = {
          dir,
          sectionId: targetSectionPayload?.id,
        };
        window.history.pushState(null, '', `#${targetHash}`);
        applyRouteChange(true);
      } else {
        clearOutgoingGhost();
        window.location.hash = targetHash;
        applyRouteChange(false);
      }
    },
    [clearOutgoingGhost, spawnOutgoingGhost],
  );

  useEffect(() => {
    const onHashChange = () => {
      releasePendingBlankWorkbenchTab();
      const parsed = parseHashRoute();
      const prevRoute = routeRef.current;
      const changed =
        parsed.route !== prevRoute
        || (parsed.route === 'notice_detail' && parsed.noticeId !== noticeIdRef.current);
      const prefersReduced =
        typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (changed && !prefersReduced && !document.querySelector('dialog[open]')) {
        const dir = resolveRouteDirection(prevRoute, parsed.route) || -1;
        spawnOutgoingGhost(prevRoute, dir);
        pendingStageGlideRef.current = { dir };
      }
      if (parsed.route === 'home') {
        setHomeKeepAlive(true);
      }
      setRoute(parsed.route);
      if (parsed.route === 'notices') setNoticeQuery(parsed.noticeQuery ?? '');
      if (parsed.noticeId) setNoticeId(parsed.noticeId);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [spawnOutgoingGhost]);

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
      // 弹窗固定展示本轮检测结果，直至人工复检或提交前复核。
      if (!signingCheck.current) void refreshBidbotStatus();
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

  const refreshTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      const res = await fetchLocalDownloadTasks();
      if (res.ok) {
        const nextTasks = res.tasks || [];
        setLocalTasks(nextTasks);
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
    async (onReady: (helper: BidbotBridgeStatus) => void) => {
      const st = await refreshBidbotStatus();
      if (st.reachable && st.configured) {
        onReady(st);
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
        showToast('请前往产品支持页联系专属技术顾问', 'info');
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
      if (target.lots?.length ? target.lots.some(lot => !lot.lot_name.trim()) : !target.lot_name?.trim()) {
        showToast(NO_LOTS, 'info');
        return;
      }
      signingCheck.current = checkSigningClient(navigator.userActivation?.isActive === true, refreshBidbotStatus);
      setDownloadTarget(target);
    },
    [refreshBidbotStatus, showToast],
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
        // 可能经过重登、改密或换址，发给助手前再次确认当前运行版本。
        if (target.lots?.length && !supportsMultiLot(await refreshBidbotStatus(), 'multi_lot_send_bid')) {
          showToast(UPGRADE_BID, 'info');
          return;
        }
        const start = () => helperStartSendBid({
          notice_id: target.notice_id != null ? String(target.notice_id) : '',
          ...(target.lots?.length ? { lots: target.lots, source_task_ids: target.source_task_ids } : {
            lot_code: target.lot_code || '',
            lot_name: target.lot_name || '',
          }),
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
        const alreadySubmitted = started.reuse_reason === 'already_submitted' || started.status === 'submitted';
        const previous = trackedJobsRef.current[started.job_id];
        const uploading = !alreadySubmitted && (started.reuse_reason === 'in_progress' || started.reused === true ||
          (started.reused == null && (Boolean(previous) || ['uploading', 'creating'].includes(started.status))));
        if (alreadySubmitted) {
          showToast('该项目已在工作台标书撰写列表中，无需重复提交，可点右下角「去查看」直达', 'info');
        } else if (uploading) {
          showToast('该项目正在后台送标中，无需重复点击', 'info');
        }
        const highlight = alreadySubmitted || uploading ? ++highlightSeq.current : 0;
        const initialJob: SendBidJob = {
          job_id: started.job_id,
          status: alreadySubmitted ? 'submitted' : (started.status as SendBidJob['status']) || 'queued',
          progress: alreadySubmitted ? 100 : 0,
          project_id: null,
          project_name: title,
          project_url: null,
          run_id: null,
          parse_status: 'pending',
          project_count: 1,
          completed_count: alreadySubmitted ? 1 : 0,
          archive_count: target.archive_ids.length,
          uploaded_count: alreadySubmitted ? target.archive_ids.length : 0,
          archives: [],
          error: null,
          workbench_url: activeSess.workbench_url,
        };
        const jobId = started.job_id;
        setTrackedJobs(prev => {
          const jobs = { ...prev };
          const current = jobs[jobId];
          delete jobs[jobId]; // 重新插入末尾，即浮层中最新的可见位置
          jobs[jobId] = {
            job: current && (uploading || current.job.status === 'submitted') ? current.job : initialJob,
            highlight, alreadySubmitted, target, title, session: activeSess,
            originRetried: originRetried || Boolean(current?.originRetried),
            autoOpenProjectOnSubmit: current?.autoOpenProjectOnSubmit || Boolean(options?.autoOpenProjectOnSubmit),
          };
          return jobs;
        });
        if (alreadySubmitted) {
          // 先让卡片重浮，再异步补全直达路径；关闭后或重复点击后不接受上一次的迟到结果。
          const job = await helperGetSendBidJob(jobId).catch(() => null);
          if (!job) return;
          setTrackedJobs(prev => prev[jobId]?.highlight === highlight
            ? { ...prev, [jobId]: { ...prev[jobId], job, autoOpenProjectOnSubmit: false } }
            : prev);
          if (options?.autoOpenProjectOnSubmit && job.project_id) {
            void openWorkbenchPathWithSso(job.project_url || `/projects/${job.project_id}/tender`,
              job.workbench_url || activeSess.workbench_url);
          }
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
    [openWorkbenchPathWithSso, recoverAddress, refreshBidbotStatus, showToast],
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
              (p) => p.target.archive_ids.join(',') === entry.target.archive_ids.join(','),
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
      lots?: DownloadLot[];
      packages?: string[];
      package_count?: number;
    }) => {
      const taskListRes = await fetchLocalDownloadTasks(2500);
      const freshTasks = taskListRes.ok ? (taskListRes.tasks || []) : [];
      if (taskListRes.ok) setLocalTasks(freshTasks);

      const multi = (params.lots?.length || 0) > 1;
      const { sources, missing, missingArchive } = matchDownloads(freshTasks, params);
      if (!sources.length) {
        if (!taskListRes.ok) {
          showToast('暂时无法读取本机原包，请检查弈举投标助手是否已启动', 'info');
        } else if (multi) {
          showToast(`所选分标中还有 ${missing} 个尚未下载，先为您拉齐所选分标`, 'info');
        } else if (missingArchive) {
          showToast('该历史记录未保留原始压缩包，请重新下载原包或手动选择本地压缩包', 'info');
        }
        if (params.notice_id && params.project_code) {
          openDownloadTargetWithGate({
            ...params,
            notice_id: params.notice_id,
            project_code: params.project_code,
            project_name: params.notice_title || params.project_code,
          });
        } else {
          showToast('未找到可发送的原始招标压缩包，请先前往标讯智能展厅重新下载原包', 'info');
        }
        return;
      }

      if (multi && !supportsMultiLot(await refreshBidbotStatus(), 'multi_lot_send_bid')) {
        showToast(UPGRADE_BID, 'info');
        return;
      }
      const source = sources[0];
      const readyArchives = sources.flatMap(task => task.archives || []);
      const sendTarget: SendBidTarget = {
        notice_id: params.notice_id ?? source.notice_id,
        project_code: params.project_code || source.project_code,
        notice_title: params.notice_title || source.notice_title,
        ...(multi ? {
          lots: params.lots,
          source_task_ids: sources.map(task => task.local_task_id || task.task_id),
        } : {
          lot_id: params.lot_id ?? null,
          lot_code: params.lot_code || source.lot_code,
          lot_name: params.lot_name || source.lot_name,
          package_name: params.package_name || source.package_name,
        }),
        local_task_id: source.local_task_id || source.task_id,
        archive_ids: readyArchives.map(a => a.archive_id),
        archive_names: readyArchives.map(a => a.archive_name),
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
    [dispatchSilentSendBid, openDownloadTargetWithGate, refreshBidbotStatus, refreshWorkbenchSession, showToast],
  );

  const closeSelection = useCallback(() => {
    selectionRequest.current++;
    setSelection(null);
  }, []);

  const applySelection = useCallback((notice: UKeyDownloadTarget, intent: LotSelection['intent'], lots: DownloadLot[]) => {
    closeSelection();
    if (!lots.length) {
      showToast(NO_LOTS, 'info');
      return;
    }
    const target = { ...notice, ...selectionFields(lots) };
    if (intent === 'download') openDownloadTargetWithGate(target);
    else void triggerBidFlow({ ...target, notice_title: notice.project_name });
  }, [closeSelection, openDownloadTargetWithGate, showToast, triggerBidFlow]);

  const chooseLots = useCallback(async ({ notice, intent, lots }: LotSelection) => {
    const request = ++selectionRequest.current;
    if (!lots) {
      setSelection({ notice, intent, lots: null });
      try {
        const response = await fetchNoticeLotsPublic(notice.notice_id);
        if (selectionRequest.current !== request) return;
        lots = noticeLots(response.lots);
      } catch {
        if (selectionRequest.current === request) setSelection({ notice, intent, lots: null, failed: true });
        return;
      }
    }
    if (lots.length < 2) applySelection(notice, intent, lots);
    else setSelection({ notice, intent, lots });
  }, [applySelection]);

  const chooseFromSummary = useCallback((n: NoticeSummary, intent: LotSelection['intent']) => {
    const { notice_id, project_code, project_name, notice_type_name, ended } = n;
    void chooseLots({
      notice: { notice_id, project_code, project_name, notice_type_name, ended },
      intent, lots: summaryLots(n),
    });
  }, [chooseLots]);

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
        lots: task.lots,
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
    <div
      ref={shellRef}
      className="copilot-portal-shell"
      data-active-route={route}
      data-dark-header={darkHeader || undefined}
      data-notices-theme={route === 'home' ? 'dark' : isThemeSwitchableRoute ? noticesTheme : undefined}
    >
      <LiquidGlassFilterDefs activeRoute={route} />
      <Navbar
        currentRoute={route}
        darkHeader={darkHeader}
        showThemeSwitch={isThemeSwitchableRoute}
        theme={noticesTheme}
        onThemeChange={handleChangeNoticesTheme}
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

      <main ref={mainRef}>
        <div className="container" id="copilot-main-container" ref={mainContainerRef}>
          {(homeKeepAlive || route === 'home') && (
            <HomePage
              theme="dark"
              active={route === 'home'}
              onNavigate={navigate}
              onOpenBuy={handleOpenBuy}
              onOpenVideo={handleOpenVideo}
              onTriggerDownload={n => chooseFromSummary(n, 'download')}
              onTriggerBid={n => chooseFromSummary(n, 'bid')}
            />
          )}

          {route === 'product' && (
            <ProductPage
              theme={noticesTheme}
              initialSection={productTargetSection}
              onNavigate={navigate}
              onOpenBuy={handleOpenBuy}
              onOpenVideo={handleOpenVideo}
            />
          )}

          {route === 'notices' && (
            <NoticesPage
              query={noticeQuery}
              onQueryChange={setNoticeQuery}
              theme={noticesTheme}
              onThemeChange={handleChangeNoticesTheme}
              onOpenBuy={handleOpenBuy}
              onOpenVideo={handleOpenVideo}
              onNavigate={navigate}
              onTriggerDownload={n => chooseFromSummary(n, 'download')}
              onTriggerBid={n => chooseFromSummary(n, 'bid')}
            />
          )}

          {route === 'notice_detail' && noticeId && (
            <NoticeDetailPage
              key={noticeId}
              theme={noticesTheme}
              onThemeChange={handleChangeNoticesTheme}
              onOpenBuy={handleOpenBuy}
              noticeId={noticeId}
              config={config}
              onNavigate={(nextR, params) =>
                navigate(
                  nextR,
                  nextR === 'notices' && params?.q === undefined ? { ...params, noticeQuery } : params,
                )
              }
              onOpenDownloadModal={openDownloadTargetWithGate}
              onChooseDownloadLots={(notice, lots) => void chooseLots({ notice, intent: 'download', lots })}
              onChooseBidLots={(notice, lots) => void chooseLots({ notice, intent: 'bid', lots })}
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
              records={records}
              theme={noticesTheme}
              onThemeChange={handleChangeNoticesTheme}
              onRefreshTasks={() => void refreshTasks()}
              onOpenBidbotSettings={() => void handleOpenBidbotSettings()}
              onInstallOrConfigureBidbot={() => void handleInstallOrConfigureBidbot()}
              onEnsureBidbotConfigured={(cb) => void ensureBidbotConfigured(cb)}
              onOpenBidFromLocalTask={openBidFromLocalTask}
              onOpenBuy={handleOpenBuy}
              onOpenVideo={handleOpenVideo}
              onNavigate={navigate}
              onNotify={showToast}
            />
          )}

          {route === 'support' && (
            <SupportPage
              installer={installer}
              bidbotStatus={bidbotStatus}
              theme={noticesTheme}
              onThemeChange={handleChangeNoticesTheme}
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
              bidbotStatus={bidbotStatus}
              theme={noticesTheme}
              onThemeChange={handleChangeNoticesTheme}
              onLoginSuccess={(res) => {
                handleHelperLoginCommon(res);
              }}
              onOpenWorkbenchHome={() => void openWorkbenchPathWithSso('/home')}
              onSignOut={() => void handleSignOut()}
              onInstallBidbot={() => void handleInstallOrConfigureBidbot()}
              onOpenBuy={handleOpenBuy}
            />
          )}
        </div>
      </main>

      {selection && (
        <LotSelectModal {...selection} onClose={closeSelection}
          onRetry={() => void chooseLots(selection)}
          onConfirm={lots => applySelection(selection.notice, selection.intent, lots)} />
      )}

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
          signingCheck.current = null;
          setDownloadTarget(null);
          records.track(task, bidbotStatus);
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
          if (pending) pending(st);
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
          {visibleJobs.map(({ job, title, session, highlight, alreadySubmitted }) => {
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
              <SendJobFrame
                key={`${job.job_id}-${highlight}`}
                highlight={highlight}
                className={`bvp-send-bid-card${isFailed ? ' is-failed' : ''}`}
                data-send-bid-job={job.job_id}
                data-send-bid-status={job.status}
                data-project-count="1"
                data-archive-count={archiveCount}
                data-project-id={job.project_id || ''}
                data-target-path={targetPath}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong
                    className="bvp-send-bid-title"
                    title={displayName}
                  >
                    {isDone
                      ? alreadySubmitted ? '✓ 已在标书撰写列表（无需重复提交）'
                        : (isMultiArchive ? `✓ 已加入标书撰写列表（含 ${archiveCount} 个包）` : '✓ 已加入标书撰写列表')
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
                    className="bvp-send-bid-close"
                  >
                    ×
                  </button>
                </div>

                <div
                  className="bvp-send-bid-project"
                  title={displayName}
                >
                  {displayName}
                </div>

                {!isDone && !isFailed && (
                  <div className="bvp-send-bid-progress">
                    <div
                      style={{
                        width: `${Math.max(8, Math.min(100, job.progress))}%`,
                        height: '100%',
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                )}

                {isDone && (
                  <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span className="bvp-send-bid-done-meta">
                      {isMultiArchive ? `已加入 1 个写标项目（含 ${archiveCount} 个原包）` : '已加入标书撰写列表'}
                    </span>
                    <button
                      type="button"
                      data-send-bid-view={job.job_id}
                      onClick={() => void openWorkbenchPathWithSso(targetPath, job.workbench_url || session.workbench_url)}
                      className="bvp-send-bid-view"
                    >
                      去查看 →
                    </button>
                  </div>
                )}

                {isFailed && job.error?.message && (
                  <div className="bvp-send-bid-error">
                    {job.error.message}
                  </div>
                )}
              </SendJobFrame>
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
        <div key={toast.seq} style={downloadTarget ? { zIndex: 2200 } : undefined} className={`bvp-portal-toast is-${toast.type}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  );
};

export default App;
