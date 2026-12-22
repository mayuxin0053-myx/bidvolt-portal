import React, { useEffect, useRef, useState } from 'react';
import { HomeGlobeStream } from '../components/home/HomeGlobeStream';
import { HomeDocStream } from '../components/home/HomeDocStream';
import { ProtoIcon } from '../components/ProtoIcons';
import lightLockup from '../assets/yiju-lockup-light.svg';
import { fetchPortalNotices, fetchPortalStats } from '../api/portal';
import type { NoticeSummary, PortalRoute } from '../types/api';

interface HomePageProps {
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onOpenVideo: () => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

const FOOTER_NAV: Array<[PortalRoute, string]> = [
  ['home', '首页'],
  ['notices', '国网标讯大厅'],
  ['product', '产品介绍'],
  ['support', '产品支持'],
  ['download_extract', '下载招标文件并解压'],
  ['workbench', '弈举投标工作台'],
];

export const HomePage: React.FC<HomePageProps> = ({
  onNavigate,
  onOpenBuy,
  onOpenVideo,
}) => {
  const [query, setQuery] = useState('');
  const [isSingleFocus, setSingleFocus] = useState(false);
  const [notices, setNotices] = useState<NoticeSummary[]>([]);
  const [totalNotices, setTotalNotices] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  const stageRef = useRef<HTMLDivElement>(null);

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

  // 挂载原稿 3D 双机（Mini + Pro）透明悬浮展示器（BVBox3D）
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.replaceChildren();
    let boxHandle: ReturnType<NonNullable<typeof window.BVBox3D>['mount']> = undefined;
    try {
      boxHandle = window.BVBox3D?.mount?.(stage, {
        initialModel: 'both',
        theme: 'dark',
      });
    } catch {
      stage.replaceChildren();
    }
    const syncFocus = () => {
      const { focus } = stage.dataset;
      setSingleFocus(Boolean(focus && focus !== 'both'));
    };
    const observer = new MutationObserver(syncFocus);
    observer.observe(stage, { attributes: true, attributeFilter: ['data-focus'] });
    syncFocus();
    return () => {
      observer.disconnect();
      if (typeof boxHandle === 'function') {
        boxHandle();
      } else if (boxHandle) {
        (boxHandle.destroy || boxHandle.dispose || boxHandle.cleanup)?.call(boxHandle);
      }
      stage.replaceChildren();
    };
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    onNavigate('notices', { q: query.trim() });
  };

  return (
    <div className={`bvp-hv2-root${isSingleFocus ? ' is-single-focus' : ''}`}>
      <section className="bvp-hv2-viewport" aria-label="弈举智能投标核心舞台">
        <div className="bvp-hv2-headline">
          <h1>免费查国网标讯，<span>在内网写标书</span></h1>
          <p>公网标讯自动拆包 · 企业内网软硬一体智能编审</p>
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
            <div className="bvp-hv2-stage" ref={stageRef} />
          </div>
          <HomeDocStream inactive={isSingleFocus} onOpenProduct={() => onNavigate('product')} />
        </div>

        <div className="bvp-hv2-dock">
          <form className="bvp-hv2-search" role="search" onSubmit={handleSearch}>
            <ProtoIcon name="search" size={19} />
            <input name="q" type="search" aria-label="搜索标讯" placeholder="搜索国网项目编号或关键词…"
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

      <footer className="bvp-hv2-footer">
        <img src={lightLockup} alt="弈举智能投标" />
        <div>
          {FOOTER_NAV.map(([route, label]) => (
            <button key={route} type="button" onClick={() => onNavigate(route)}>{label}</button>
          ))}
        </div>
        <a href="tel:15312065105">服务热线　15312065105</a>
        <span>© 2026 yijutoubiao · 南京东弈未来科技有限公司</span>
      </footer>
    </div>
  );
};
