import React, { useEffect, useRef, useState } from 'react';
import { HomeGlobeStream } from '../components/home/HomeGlobeStream';
import { HomeDocStream } from '../components/home/HomeDocStream';
import { PortalDarkFooter } from '../components/NoticeControls';
import { ProtoIcon } from '../components/ProtoIcons';
import { fetchPortalNotices, fetchPortalStats } from '../api/portal';
import type { NoticeSummary, PortalRoute } from '../types/api';

interface HomePageProps {
  theme: 'light' | 'dark';
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onOpenVideo: () => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  theme,
  onNavigate,
  onOpenBuy,
  onOpenVideo,
}) => {
  const [query, setQuery] = useState('');
  const [zoomedSlot, setZoomedSlot] = useState<'mini' | 'pro' | null>(null);
  const [returningSlot, setReturningSlot] = useState<'mini' | 'pro' | null>(null);
  const [guideHidden, setGuideHidden] = useState(false);
  const [notices, setNotices] = useState<NoticeSummary[]>([]);
  const [totalNotices, setTotalNotices] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  const miniStageRef = useRef<HTMLDivElement>(null);
  const proStageRef = useRef<HTMLDivElement>(null);
  const zoomedSlotRef = useRef<'mini' | 'pro' | null>(null);
  const returnTimerRef = useRef<number | null>(null);
  const isSingleFocus = zoomedSlot !== null;

  useEffect(() => {
    let active = true;
    setLoading(true);
    const stats = fetchPortalStats().catch(() => null);
    const latest = fetchPortalNotices({ page: 1, per_page: 6 }).catch(() => null);
    Promise.all([stats, latest]).then(([summary, list]) => {
      if (!active) return;
      const items = list?.items ?? [];
      const bids = items.filter(n => !n.notice_type_name || n.notice_type_name === '招标公告');
      setNotices((bids.length ? bids : items).slice(0, 3));
      setTotalNotices(list?.total ?? summary?.notice_count ?? items.length);
      setLoading(false);
    });
    return () => { active = false; };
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
      miniHandle = window.BVBox3D?.mount?.(miniStage, {
        initialModel: 'both',
        theme: 'dark',
      });
      proHandle = window.BVBox3D?.mount?.(proStage, {
        initialModel: 'both',
        theme: 'dark',
      });
    } catch {
      miniStage.replaceChildren();
      proStage.replaceChildren();
    }

    let syncing = false;
    const syncFocus = () => {
      if (syncing) return;
      const mFocus = miniStage.dataset.focus || 'both';
      const pFocus = proStage.dataset.focus || 'both';

      // 若键盘快捷键在左槽切到了 pro 或在右槽切到了 mini，自动转交对应槽位
      if (mFocus === 'pro' && typeof miniHandle === 'object' && typeof proHandle === 'object') {
        syncing = true;
        miniHandle?.setModel?.('both');
        proHandle?.setModel?.('pro');
        syncing = false;
      } else if (pFocus === 'mini' && typeof miniHandle === 'object' && typeof proHandle === 'object') {
        syncing = true;
        proHandle?.setModel?.('both');
        miniHandle?.setModel?.('mini');
        syncing = false;
      }

      const finalM = miniStage.dataset.focus || 'both';
      const finalP = proStage.dataset.focus || 'both';
      const nextZoomed: 'mini' | 'pro' | null =
        finalM === 'mini' ? 'mini' : finalP === 'pro' ? 'pro' : null;

      if (nextZoomed !== null) {
        if (returnTimerRef.current !== null) {
          window.clearTimeout(returnTimerRef.current);
          returnTimerRef.current = null;
        }
        setReturningSlot(null);
        zoomedSlotRef.current = nextZoomed;
        setZoomedSlot(nextZoomed);
      } else {
        const prev = zoomedSlotRef.current;
        zoomedSlotRef.current = null;
        setZoomedSlot(null);
        if (prev) {
          setReturningSlot(prev);
          if (returnTimerRef.current !== null) {
            window.clearTimeout(returnTimerRef.current);
          }
          returnTimerRef.current = window.setTimeout(() => {
            returnTimerRef.current = null;
            setReturningSlot(null);
          }, 580);
        }
      }

      if (miniStage.dataset.guideVisible === 'false' || proStage.dataset.guideVisible === 'false') {
        setGuideHidden(true);
      }
    };

    const bindSlotWheel = (
      stageEl: HTMLDivElement,
      slotKey: 'mini' | 'pro',
      getHandle: () => BoxMountHandle,
    ) => {
      let zoomOutAccum = 0;
      const onWheelCapture = (e: WheelEvent) => {
        if (!e.deltaY) return;
        const currentFocus = stageEl.dataset.focus || 'both';
        if (currentFocus === 'both') {
          // 页面已向下滚动（如停留在页脚）时，优先放行自然向上滚动回顶，避免滚轮被 3D 画布劫持
          if (window.scrollY > 4) {
            e.stopPropagation();
            return;
          }
          // 双机态下对某台机器向上滚轮放大时，直接丝滑切入该机型单机聚焦态，杜绝单侧画布在半边遮罩内局部胀大被切边
          if (e.deltaY < -5) {
            const h = getHandle();
            if (typeof h === 'object' && h?.setModel) {
              e.preventDefault();
              e.stopPropagation();
              zoomOutAccum = 0;
              h.setModel(slotKey);
            }
          }
          return;
        }
        if (currentFocus === slotKey) {
          const currentZoom = Number(stageEl.dataset.zoom || '1');
          if (e.deltaY > 0 && currentZoom <= 1.03) {
            zoomOutAccum += e.deltaY;
            if (zoomOutAccum >= 44) {
              const h = getHandle();
              if (typeof h === 'object' && h?.setModel) {
                e.preventDefault();
                e.stopPropagation();
                zoomOutAccum = 0;
                h.setModel('both');
              }
            }
          } else {
            zoomOutAccum = 0;
          }
        }
      };
      stageEl.addEventListener('wheel', onWheelCapture, { capture: true, passive: false });
      return () => stageEl.removeEventListener('wheel', onWheelCapture, { capture: true });
    };

    const unbindMiniWheel = bindSlotWheel(miniStage, 'mini', () => miniHandle);
    const unbindProWheel = bindSlotWheel(proStage, 'pro', () => proHandle);

    const observer = new MutationObserver(syncFocus);
    observer.observe(miniStage, { attributes: true, attributeFilter: ['data-focus', 'data-guide-visible'] });
    observer.observe(proStage, { attributes: true, attributeFilter: ['data-focus', 'data-guide-visible'] });
    syncFocus();

    return () => {
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
        returnTimerRef.current = null;
      }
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
    <div className={`bvp-hv2-root${isSingleFocus ? ' is-single-focus' : ''}`} data-theme={theme}>
      <section className="bvp-hv2-viewport" aria-label="弈举智能投标核心舞台">
        <div className="bvp-hv2-headline">
          <h1 className="bvp-hv2-aurora-title">
            智能写标书<span className="bvp-hv2-comma">，</span>智能审标书
          </h1>
          <p className="bvp-hv2-subtitle">
            公网标讯自动拆包<span className="bvp-hv2-dot" aria-hidden="true">·</span>企业内网软硬一体智能编审
          </p>
        </div>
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
            <div className="bvp-hv2-stage" data-zoomed={zoomedSlot || 'none'} data-returning={returningSlot || 'none'}>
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
            <button type="button" className="bvp-hv2-btn-buy" data-bvh="buy" data-value="both"
              onClick={() => onOpenBuy('both')}>立即选购</button>
            <button type="button" className="bvp-hv2-btn-video" data-bvh="video" onClick={onOpenVideo}>
              <svg aria-hidden="true" width="11" height="13" viewBox="0 0 14 16" fill="currentColor">
                <path d="M2 2a1 1 0 0 1 1.52-.85l9.5 6a1 1 0 0 1 0 1.7l-9.5 6A1 1 0 0 1 2 14Z" />
              </svg>
              观看视频
            </button>
          </div>
        </div>
      </section>

      <PortalDarkFooter onNavigate={onNavigate} theme={theme} />
    </div>
  );
};
