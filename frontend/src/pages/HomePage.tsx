import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HomeGlobeStream } from '../components/home/HomeGlobeStream';
import { HomeDocStream } from '../components/home/HomeDocStream';
import { HomeHeroHeadline } from '../components/home/HomeHeroHeadline';
import { HomePointerDotField } from '../components/home/HomePointerDotField';
import { PortalDarkFooter } from '../components/NoticeControls';
import { ProtoIcon } from '../components/ProtoIcons';
import { fetchPortalStats } from '../api/portal';
import { useFluidMagneticButton } from '../lib/fluidPhysics';
import { fetchNoticesWithSWR } from '../lib/routePrefetch';
import type { NoticeSummary, PortalRoute } from '../types/api';

interface HomePageProps {
  theme: 'light' | 'dark';
  active?: boolean;
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onOpenVideo: () => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  theme,
  active = true,
  onNavigate,
  onOpenBuy,
  onOpenVideo,
}) => {
  const [query, setQuery] = useState('');
  const [zoomedSlot, setZoomedSlot] = useState<'mini' | 'pro' | null>(null);
  const [returningSlot, setReturningSlot] = useState<'mini' | 'pro' | null>(null);
  const [hoveredSlot, setHoveredSlot] = useState<'mini' | 'pro' | null>(null);
  const [guideHidden, setGuideHidden] = useState(false);
  const [notices, setNotices] = useState<NoticeSummary[]>([]);
  const [totalNotices, setTotalNotices] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const miniStageRef = useRef<HTMLDivElement>(null);
  const proStageRef = useRef<HTMLDivElement>(null);
  const buyMagRef = useFluidMagneticButton<HTMLButtonElement>(8.5, 5.5);
  const videoMagRef = useFluidMagneticButton<HTMLButtonElement>(8.5, 5.5);
  const enterZoomRef = useRef<(slot: 'mini' | 'pro') => void>(() => {});
  const exitZoomImmediateRef = useRef<() => void>(() => {});
  const zoomedSlotRef = useRef<'mini' | 'pro' | null>(null);
  const returnTimerRef = useRef<number | null>(null);
  const isSingleFocus = zoomedSlot !== null;

  useLayoutEffect(() => {
    const el = rootRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (el) {
      el.inert = !active;
    }
    if (!active) {
      setHoveredSlot(null);
      if (zoomedSlotRef.current !== null) {
        exitZoomImmediateRef.current();
      }
    }
  }, [active]);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    const stats = fetchPortalStats().catch(() => null);
    // Warm the shared page-1 SWR snapshot (per_page=20) so switching to 标讯大厅 opens on Frame 0
    const latest = fetchNoticesWithSWR({ page: 1, per_page: 20, keyword: '' }).catch(() => null);
    Promise.all([stats, latest]).then(([summary, list]) => {
      if (!mounted) return;
      const items = list?.items ?? [];
      const bids = items.filter(n => !n.notice_type_name || n.notice_type_name === '招标公告');
      setNotices((bids.length ? bids : items).slice(0, 3));
      setTotalNotices(list?.total ?? summary?.notice_count ?? items.length);
      setLoading(false);
    });
    return () => { mounted = false; };
  }, []);

  // 挂载原稿 3D 双机（Mini + Pro）透明悬浮展示器（BVBox3D，共享单例 WebGL2 渲染上下文与模型缓存）
  useEffect(() => {
    const miniStage = miniStageRef.current;
    const proStage = proStageRef.current;
    if (!miniStage || !proStage) return;
    miniStage.replaceChildren();
    proStage.replaceChildren();

    type BoxMountHandle =
      | (() => void)
      | {
          destroy?: () => void;
          dispose?: () => void;
          cleanup?: () => void;
          reset?: () => void;
          setModel?: (model: 'both' | 'mini' | 'pro') => void;
        }
      | undefined;
    let miniHandle: BoxMountHandle = undefined;
    let proHandle: BoxMountHandle = undefined;

    const cleanupHandle = (handle: BoxMountHandle) => {
      if (typeof handle === 'function') {
        handle();
      } else if (handle) {
        (handle.destroy || handle.dispose || handle.cleanup)?.call(handle);
      }
    };

    try {
      // 独立挂载单机模式（mini / pro），画布内永不绘制另一台隐藏副机及其接触阴影，从根源杜绝缩放往返时的阴影团块闪现
      miniHandle = window.BVBox3D?.mount?.(miniStage, {
        initialModel: 'mini',
        theme: 'dark',
      });
      proHandle = window.BVBox3D?.mount?.(proStage, {
        initialModel: 'pro',
        theme: 'dark',
      });
    } catch {
      miniStage.replaceChildren();
      proStage.replaceChildren();
    }

    let syncing = false;

    const resetHandleZoomKeepPose = (slot: 'mini' | 'pro') => {
      const h = slot === 'mini' ? miniHandle : proHandle;
      if (typeof h === 'object' && h?.setModel) {
        syncing = true;
        h.setModel('both');
        h.setModel(slot);
        syncing = false;
      }
    };

    const resetHandleToInitialPose = (slot: 'mini' | 'pro') => {
      const h = slot === 'mini' ? miniHandle : proHandle;
      if (typeof h === 'object' && h) {
        syncing = true;
        h.setModel?.('both');
        h.setModel?.(slot);
        h.reset?.();
        syncing = false;
      }
    };

    const enterZoom = (slot: 'mini' | 'pro') => {
      if (zoomedSlotRef.current === slot) return;
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
        returnTimerRef.current = null;
      }
      resetHandleZoomKeepPose(slot);
      setReturningSlot(null);
      setGuideHidden(true);
      setHoveredSlot(null);
      zoomedSlotRef.current = slot;
      setZoomedSlot(slot);
    };
    enterZoomRef.current = enterZoom;

    const exitZoom = () => {
      const prev = zoomedSlotRef.current;
      if (!prev) return;
      resetHandleToInitialPose('mini');
      resetHandleToInitialPose('pro');
      zoomedSlotRef.current = null;
      setZoomedSlot(null);
      setReturningSlot(prev);
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
      }
      returnTimerRef.current = window.setTimeout(() => {
        returnTimerRef.current = null;
        setReturningSlot(null);
      }, 540);
    };

    exitZoomImmediateRef.current = () => {
      if (!zoomedSlotRef.current) return;
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
        returnTimerRef.current = null;
      }
      resetHandleToInitialPose('mini');
      resetHandleToInitialPose('pro');
      zoomedSlotRef.current = null;
      setZoomedSlot(null);
      setReturningSlot(null);
    };

    const syncFocus = () => {
      if (syncing) return;
      const mFocus = miniStage.dataset.focus || 'mini';
      const pFocus = proStage.dataset.focus || 'pro';

      // 在单机聚焦态下点击「← 返回双机对比」、双击或按 Esc 时，BVBox3D 会将 data-focus 置为 both；
      // 立即拦截回退双机布局、同步锁回单机并重置至初始视角，不保留放大旋转后的结束视角
      if (mFocus !== 'mini') {
        resetHandleToInitialPose('mini');
        if (zoomedSlotRef.current === 'mini') exitZoom();
      }
      if (pFocus !== 'pro') {
        resetHandleToInitialPose('pro');
        if (zoomedSlotRef.current === 'pro') exitZoom();
      }

      if (miniStage.dataset.guideVisible === 'false' || proStage.dataset.guideVisible === 'false') {
        setGuideHidden(true);
      }
    };

    const bindSlotInteractions = (
      stageEl: HTMLDivElement,
      slotKey: 'mini' | 'pro',
    ) => {
      let zoomOutAccum = 0;
      const onWheelCapture = (e: WheelEvent) => {
        if (!e.deltaY) return;
        if (zoomedSlotRef.current === null) {
          // 双机对比态：若页面已下滚或用户向下滚轮浏览页脚，放行页面滚动并阻断 3D 画布内部缩放劫持
          if (window.scrollY > 4 || e.deltaY > 0) {
            e.stopPropagation();
            return;
          }
          if (e.deltaY < -5) {
            e.preventDefault();
            e.stopPropagation();
            zoomOutAccum = 0;
            enterZoom(slotKey);
          }
          return;
        }
        if (zoomedSlotRef.current === slotKey) {
          const currentZoom = Number(stageEl.dataset.zoom || '1');
          if (e.deltaY > 0 && currentZoom <= 1.03) {
            zoomOutAccum += e.deltaY;
            if (zoomOutAccum >= 44) {
              e.preventDefault();
              e.stopPropagation();
              zoomOutAccum = 0;
              exitZoom();
            }
          } else {
            zoomOutAccum = 0;
          }
        }
      };

      const onDblClickCapture = (e: MouseEvent) => {
        if ((e.target as HTMLElement | null)?.closest?.('button')) return;
        if (zoomedSlotRef.current === null) {
          e.preventDefault();
          e.stopPropagation();
          enterZoom(slotKey);
        } else if (zoomedSlotRef.current === slotKey) {
          e.preventDefault();
          e.stopPropagation();
          exitZoom();
        }
      };

      const onKeyDownCapture = (e: KeyboardEvent) => {
        if (e.key === 'Enter' && zoomedSlotRef.current === null) {
          e.preventDefault();
          e.stopPropagation();
          enterZoom(slotKey);
        } else if ((e.key === '1' || e.key === '2') && zoomedSlotRef.current !== null) {
          e.preventDefault();
          e.stopPropagation();
          enterZoom(e.key === '1' ? 'mini' : 'pro');
        }
      };

      stageEl.addEventListener('wheel', onWheelCapture, { capture: true, passive: false });
      stageEl.addEventListener('dblclick', onDblClickCapture, { capture: true });
      stageEl.addEventListener('keydown', onKeyDownCapture, { capture: true });
      return () => {
        stageEl.removeEventListener('wheel', onWheelCapture, { capture: true });
        stageEl.removeEventListener('dblclick', onDblClickCapture, { capture: true });
        stageEl.removeEventListener('keydown', onKeyDownCapture, { capture: true });
      };
    };

    const unbindMiniWheel = bindSlotInteractions(miniStage, 'mini');
    const unbindProWheel = bindSlotInteractions(proStage, 'pro');

    const stageEl = stageRef.current;
    const resolveHalf = (clientX: number): 'mini' | 'pro' => {
      if (!stageEl) return 'pro';
      const rect = stageEl.getBoundingClientRect();
      return clientX < rect.left + rect.width * 0.435 ? 'mini' : 'pro';
    };
    const onStagePointerMove = (e: PointerEvent) => {
      if (!stageEl || zoomedSlotRef.current !== null) return;
      if (e.buttons !== 0) {
        setGuideHidden(true);
        return;
      }
      const half = resolveHalf(e.clientX);
      if (stageEl.dataset.activeHalf !== half) {
        stageEl.dataset.activeHalf = half;
      }
      setHoveredSlot(half);
    };
    const onStagePointerLeave = () => {
      setHoveredSlot(null);
    };
    const onStagePointerDownCapture = (e: PointerEvent) => {
      if (!stageEl || zoomedSlotRef.current !== null) return;
      if ((e.target as HTMLElement | null)?.closest?.('button')) return;
      const half = resolveHalf(e.clientX);
      if (stageEl.dataset.activeHalf !== half) {
        stageEl.dataset.activeHalf = half;
        const targetStage = half === 'mini' ? miniStage : proStage;
        const otherStage = half === 'mini' ? proStage : miniStage;
        if (e.target instanceof Node && otherStage.contains(e.target)) {
          const targetScene = targetStage.querySelector('.bvx-scene');
          if (targetScene) {
            e.stopPropagation();
            targetScene.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true,
              cancelable: true,
              clientX: e.clientX,
              clientY: e.clientY,
              pointerId: e.pointerId,
              pointerType: e.pointerType,
              isPrimary: e.isPrimary,
              button: e.button,
              buttons: e.buttons,
            }));
          }
        }
      }
    };
    stageEl?.addEventListener('pointermove', onStagePointerMove, { passive: true });
    stageEl?.addEventListener('pointerleave', onStagePointerLeave, { passive: true });
    stageEl?.addEventListener('pointerdown', onStagePointerDownCapture, { capture: true });

    const observer = new MutationObserver(syncFocus);
    observer.observe(miniStage, { attributes: true, attributeFilter: ['data-focus', 'data-guide-visible'] });
    observer.observe(proStage, { attributes: true, attributeFilter: ['data-focus', 'data-guide-visible'] });
    syncFocus();

    return () => {
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
        returnTimerRef.current = null;
      }
      stageEl?.removeEventListener('pointermove', onStagePointerMove);
      stageEl?.removeEventListener('pointerleave', onStagePointerLeave);
      stageEl?.removeEventListener('pointerdown', onStagePointerDownCapture, { capture: true });
      unbindMiniWheel();
      unbindProWheel();
      observer.disconnect();
      cleanupHandle(miniHandle);
      cleanupHandle(proHandle);
      miniStage.replaceChildren();
      proStage.replaceChildren();
    };
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    onNavigate('notices', { q: query.trim() });
  };

  return (
    <div
      ref={rootRef}
      className={`bvp-hv2-root${isSingleFocus ? ' is-single-focus' : ''}${!active ? ' is-keepalive-hidden' : ''}`}
      data-theme={theme}
      aria-hidden={!active || undefined}
    >
      <section className="bvp-hv2-viewport" aria-label="弈举智能投标核心舞台">
        <HomePointerDotField theme={theme} dimmed={isSingleFocus} active={active} />
        <HomeHeroHeadline paused={!active || isSingleFocus} />
        <div className="bvp-hv2-pipeline">
          <HomeGlobeStream
            notices={notices}
            total={totalNotices}
            loading={loading}
            onNavigate={onNavigate}
            inactive={isSingleFocus}
          />
          <div className="bvp-hv2-center-core">
            <div className="bvp-hv2-floor-glow" aria-hidden="true" />
            <div
              className="bvp-hv2-stage"
              ref={stageRef}
              data-active-half="pro"
              data-zoomed={zoomedSlot || 'none'}
              data-returning={returningSlot || 'none'}
            >
              <div
                className={`bvp-hv2-slot${zoomedSlot === 'mini' ? ' is-zoomed' : returningSlot === 'mini' ? ' is-returning' : zoomedSlot === 'pro' ? ' is-backgrounded' : ''}`}
                data-slot="mini"
                ref={miniStageRef}
              />
              <div
                className={`bvp-hv2-slot${zoomedSlot === 'pro' ? ' is-zoomed' : returningSlot === 'pro' ? ' is-returning' : zoomedSlot === 'mini' ? ' is-backgrounded' : ''}`}
                data-slot="pro"
                ref={proStageRef}
              />
              <div className={`bvp-hv2-ext-overlays${isSingleFocus || returningSlot ? ' is-hidden' : ''}`}>
                <button
                  type="button"
                  className={`bvp-hv2-ext-lens is-mini${hoveredSlot === 'mini' ? ' is-visible' : ''}`}
                  aria-label="放大查看 Mini"
                  title="放大查看 Mini"
                  onClick={() => enterZoomRef.current('mini')}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                    <circle cx="10" cy="10" r="7" />
                    <path d="M15 15l6 6M7 10h6m-3-3v6" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={`bvp-hv2-ext-lens is-pro${hoveredSlot === 'pro' ? ' is-visible' : ''}`}
                  aria-label="放大查看 Pro"
                  title="放大查看 Pro"
                  onClick={() => enterZoomRef.current('pro')}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                    <circle cx="10" cy="10" r="7" />
                    <path d="M15 15l6 6M7 10h6m-3-3v6" />
                  </svg>
                </button>
                <div className="bvp-hv2-ext-caption is-mini">
                  <button
                    type="button"
                    className="bvp-hv2-caption-name"
                    onClick={() => enterZoomRef.current('mini')}
                  >
                    弈举投标工作站 Mini
                  </button>
                  <div className="bvp-hv2-spec-tag" tabIndex={0} aria-describedby="bvp-hv2-tip-mini">
                    <span>桌面级边缘算力终端</span>
                    <i aria-hidden="true">ⓘ</i>
                    <div className="bvp-hv2-spec-popover" id="bvp-hv2-tip-mini" role="tooltip">
                      <div className="bvp-hv2-spec-popover-head">零风扇静音架构 · 即插即用</div>
                      <dl className="bvp-hv2-spec-popover-list">
                        <div><dt>机身尺寸</dt><dd>12 × 12 × 4 cm</dd></div>
                        <div><dt>内存存储</dt><dd>32GB / 6TB 内网存储</dd></div>
                        <div><dt>并发能力</dt><dd>10~15 份标书并发编审</dd></div>
                      </dl>
                    </div>
                  </div>
                </div>
                <div className="bvp-hv2-ext-caption is-pro">
                  <button
                    type="button"
                    className="bvp-hv2-caption-name"
                    onClick={() => enterZoomRef.current('pro')}
                  >
                    弈举投标工作站 Pro
                  </button>
                  <div className="bvp-hv2-spec-tag" tabIndex={0} aria-describedby="bvp-hv2-tip-pro">
                    <span>企业级高并发工作站</span>
                    <i aria-hidden="true">ⓘ</i>
                    <div className="bvp-hv2-spec-popover" id="bvp-hv2-tip-pro" role="tooltip">
                      <div className="bvp-hv2-spec-popover-head">塔式静音风道 · 旗舰主力机型</div>
                      <dl className="bvp-hv2-spec-popover-list">
                        <div><dt>机身尺寸</dt><dd>18 × 18 × 10 cm</dd></div>
                        <div><dt>内存存储</dt><dd>64GB / 30TB 海量存储</dd></div>
                        <div><dt>并发能力</dt><dd>30~40 份标书高并发协同</dd></div>
                      </dl>
                    </div>
                  </div>
                </div>
              </div>
              <div
                className={`bvp-hv2-stage-guide${guideHidden || isSingleFocus ? ' is-hidden' : ''}`}
                aria-hidden="true"
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 17C-3 12 3 6 12 6s15 6 6 11c-3 1-5 1-9 1m4-4-4 4 4 4M9 2l4 4-4 4" />
                </svg>
                拖动分别旋转 · 双击或滚轮放大查看
              </div>
            </div>
          </div>
          <HomeDocStream inactive={isSingleFocus} onOpenProduct={() => onNavigate('product')} />
        </div>

        <div className="bvp-hv2-dock bvp-lg-surface">
          <form className="bvp-hv2-search" role="search" onSubmit={handleSearch}>
            <ProtoIcon name="search" size={19} />
            <input name="q" type="search" aria-label="搜索标讯" placeholder="搜索项目编号或关键词"
              value={query} onChange={e => setQuery(e.target.value)} />
            {query.trim() && <button type="submit" aria-label="执行搜索">搜索</button>}
          </form>
          <div className="bvp-hv2-dock-ctas">
            <button
              ref={buyMagRef}
              type="button"
              className="bvp-hv2-btn-buy bvp-mag-btn"
              data-bvh="buy"
              data-value="both"
              onClick={() => onOpenBuy('both')}
            >
              <span className="bvp-mag-inner">立即选购</span>
            </button>
            <button
              ref={videoMagRef}
              type="button"
              className="bvp-hv2-btn-video bvp-mag-btn"
              data-bvh="video"
              onClick={onOpenVideo}
            >
              <span className="bvp-mag-inner">
                <svg aria-hidden="true" width="11" height="13" viewBox="0 0 14 16" fill="currentColor">
                  <path d="M2 2a1 1 0 0 1 1.52-.85l9.5 6a1 1 0 0 1 0 1.7l-9.5 6A1 1 0 0 1 2 14Z" />
                </svg>
                观看视频
              </span>
            </button>
          </div>
        </div>
      </section>

      <PortalDarkFooter onNavigate={onNavigate} theme={theme} />
    </div>
  );
};
