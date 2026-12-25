import React, { useEffect, useRef, useState } from 'react';
import lightLockup from '../assets/yiju-lockup-light.svg';
import { fetchPortalNotices, fetchPortalStats } from '../api/portal';
import { parseNoticeTime } from '../lib/noticeTime';
import type { NoticeSummary, PortalRoute, PortalStats } from '../types/api';

interface HomePageProps {
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onOpenVideo: () => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

const HOT_KEYWORDS = ['482613 安全软件', '配电自动化', '继电保护'];

const FOOTER_NAV: Array<[PortalRoute, string]> = [
  ['home', '首页'],
  ['notices', '国网标讯大厅'],
  ['product', '产品介绍'],
  ['support', '产品支持'],
  ['download_extract', '已下载招标文件'],
  ['workbench', '弈举投标工作台'],
];

async function fetchHomeNotices(): Promise<NoticeSummary[]> {
  const notices = new Map<number, NoticeSummary>();
  for (const query of [
    { page: 1, per_page: 3, status: 'ongoing', notice_type: '招标公告' },
    { page: 1, per_page: 6, status: 'ongoing' },
    { page: 1, per_page: 6 },
  ]) {
    const { items } = await fetchPortalNotices(query);
    for (const n of items) {
      if (!notices.has(n.notice_id)) notices.set(n.notice_id, n);
      if (notices.size === 3) return [...notices.values()];
    }
  }
  return [...notices.values()];
}

function formatCountdown(n: NoticeSummary): string {
  const time = parseNoticeTime(n.open_bid_time);
  const minutes = Math.ceil((time - Date.now()) / 60000);
  if (minutes <= 0) return '已开标';
  if (n.ended) return '获取已截止';
  if (!Number.isFinite(time)) return '开标时间待定';
  const days = minutes >= 1440 ? `${Math.floor(minutes / 1440)} 天 ` : '';
  return `距开标 ${days}${Math.floor(minutes / 60) % 24} 小时 ${minutes % 60} 分`;
}

export const HomePage: React.FC<HomePageProps> = ({
  onNavigate,
  onOpenBuy,
  onOpenVideo,
  onTriggerDownload,
  onTriggerBid,
}) => {
  const [query, setQuery] = useState('');
  const [stats, setStats] = useState<PortalStats | null>(null);
  const [notices, setNotices] = useState<NoticeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [, setTick] = useState(0);

  const stageRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      fetchPortalStats(),
      fetchHomeNotices(),
    ])
      .then(([st, list]) => {
        if (!active) return;
        setStats(st);
        setNotices(list);
      })
      .catch(() => {
        if (!active) return;
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // 每分钟刷新倒计时文本
  useEffect(() => {
    const timer = window.setInterval(() => setTick((t) => t + 1), 60000);
    return () => window.clearInterval(timer);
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
    return () => {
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

  const scrollToFeed = () => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    feedRef.current?.scrollIntoView({
      behavior: reduced ? 'instant' : 'smooth',
    });
  };

  const statItems: Array<[number, string]> = [
    [stats?.notice_count ?? 0, '条国网招标公告'],
    [stats?.lot_count ?? 0, '个分标'],
    [stats?.package_count ?? 0, '个标包'],
    [stats?.active_notice_count ?? 0, '条进行中'],
  ];

  return (
    <div className="bvp-home-root">
      <div className="bvp-home-hero">
        <div className="bvp-home-wrap">
          <div className="bvp-home-lead">
            <div className="bvp-home-copy">
              <div className="bvp-home-kicker">yijutoubiao · 弈举智能投标</div>
              <h1>
                免费智能查标讯，
                <br />
                <span>在企业内网智能写标书</span>
              </h1>
              <p>
                查询国网招标公告，用弈举投标助手下载并自动解压招标文件。
                <br />
                弈举投标工作站部署在企业内网，支持标书智能编写与智能审核。
              </p>

              <form className="bvp-home-search" role="search" onSubmit={handleSearch}>
                <input
                  name="q"
                  type="search"
                  aria-label="搜索标讯"
                  placeholder="输入项目编号、招标人或关键词"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <button type="submit">搜索标讯</button>
              </form>

              <div className="bvp-home-hot">
                热搜
                {HOT_KEYWORDS.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    data-bvh="hot"
                    data-value={kw}
                    onClick={() => onNavigate('notices', { q: kw })}
                  >
                    {kw}
                  </button>
                ))}
              </div>

              <div className="bvp-home-cta">
                <button
                  type="button"
                  data-bvh="buy"
                  data-value="both"
                  onClick={() => onOpenBuy('both')}
                >
                  立即购买
                </button>
                <button type="button" data-bvh="video" data-value="" onClick={onOpenVideo}>
                  <svg
                    aria-hidden="true"
                    width="14"
                    height="16"
                    viewBox="0 0 14 16"
                    fill="currentColor"
                  >
                    <path d="M2 2a1 1 0 0 1 1.52-.85l9.5 6a1 1 0 0 1 0 1.7l-9.5 6A1 1 0 0 1 2 14Z" />
                  </svg>
                  产品介绍视频
                </button>
              </div>
            </div>

            <div className="bvp-home-device">
              <div className="bvp-home-stage" ref={stageRef} />
            </div>
          </div>

          <div className="bvp-home-stats">
            {statItems.map(([num, label]) => (
              <span key={label}>
                <b>{num}</b> {label}
              </span>
            ))}
            <button type="button" data-bvh="scroll" data-value="" onClick={scrollToFeed}>
              向下查看最新标讯 ↓
            </button>
          </div>
        </div>
      </div>

      <div className="bvp-home-feed" ref={feedRef}>
        <div className="bvp-home-wrap">
          <div className="bvp-home-heading">
            <h2>
              最新招标公告速览 <small>· 电网 ECP 与央国企招采同步</small>
            </h2>
            <button
              type="button"
              data-bvh="nav"
              data-value="notices"
              onClick={() => onNavigate('notices')}
            >
              查看全部标讯（共 {stats?.notice_count ?? 0} 条） →
            </button>
          </div>

          {loading ? (
            <p>正在加载最新招标公告…</p>
          ) : notices.length === 0 ? (
            <p>暂无公告</p>
          ) : (
            notices.map((n, idx) => (
              <div className="bvp-home-card" key={n.notice_id}>
                <div>
                  <div className="bvp-home-tags">
                    <b>{n.notice_type_name || '招标公告'}</b> 项目编号　{n.project_code || '-'}
                  </div>
                  <h3>{n.project_name}</h3>
                  招标人　{n.bid_org || n.publish_org_name || '-'}　 ·　 {n.lot_count || 0} 个分标
                  {'　'}
                  {n.package_count || 0} 个标包
                </div>

                <div>
                  获取截止　{n.bid_doc_sell_end || '-'}
                  <br />
                  开标时间　{n.open_bid_time || '-'}
                  <br />
                  <b data-count={idx}>{formatCountdown(n)}</b>
                </div>

                <div className="bvp-home-actions">
                  <button
                    type="button"
                    data-bvh="detail"
                    data-value={String(idx)}
                    onClick={() => onNavigate('notice_detail', { noticeId: n.notice_id })}
                  >
                    查看详情
                  </button>
                  <button
                    type="button"
                    data-bvh="download"
                    data-value={String(idx)}
                    disabled={n.ended}
                    title={n.ended ? '该项目获取文件已截止' : undefined}
                    onClick={() => {
                      if (n.ended) return;
                      onTriggerDownload(n);
                    }}
                  >
                    免费下载并解压
                  </button>
                  <button
                    type="button"
                    data-bvh="bid"
                    data-value={String(idx)}
                    disabled={n.ended}
                    title={n.ended ? '该项目获取文件已截止' : undefined}
                    onClick={() => {
                      if (n.ended) return;
                      onTriggerBid(n);
                    }}
                  >
                    去投标
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="bvp-home-footer">
        <div className="bvp-home-wrap">
          <div className="bvp-home-footrow">
            <strong className="yiju-brand">
              <img className="yiju-lockup" src={lightLockup} alt="YIJU" />
              <span className="yiju-brand-name">弈举智能投标</span>
            </strong>
            {FOOTER_NAV.map(([route, label]) => (
              <button
                key={route}
                type="button"
                data-bvh="nav"
                data-value={route}
                onClick={() => onNavigate(route)}
              >
                {label}
              </button>
            ))}
            <a href="tel:15312065105">服务热线　15312065105</a>
          </div>
          <div className="bvp-home-legal">
            © 2026 yijutoubiao · 南京东弈未来科技有限公司
          </div>
        </div>
      </div>
    </div>
  );
};
