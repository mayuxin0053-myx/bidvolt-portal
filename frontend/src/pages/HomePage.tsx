import React, { useEffect, useState } from 'react';
import { fetchPortalNotices, fetchPortalStats } from '../api/portal';
import type { NoticeSummary, PortalRoute, PortalStats } from '../types/api';
import { formatCountdown } from '../utils/format';

interface HomePageProps {
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

const HOT_KEYWORDS = ['482613', '配电自动化', '继电保护'];

export const HomePage: React.FC<HomePageProps> = ({
  onNavigate,
  onOpenBuy,
  onTriggerDownload,
  onTriggerBid,
}) => {
  const [query, setQuery] = useState('');
  const [stats, setStats] = useState<PortalStats | null>(null);
  const [latestNotices, setLatestNotices] = useState<NoticeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showcaseModel, setShowcaseModel] = useState<'both' | 'mini' | 'pro'>('both');

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      fetchPortalStats(),
      fetchPortalNotices({ page: 1, per_page: 3, notice_type: '招标公告' }),
    ])
      .then(([s, list]) => {
        if (!active) return;
        setStats(s);
        setLatestNotices(list.items);
      })
      .catch(() => {
        // errors handled gracefully via empty state
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    onNavigate('notices', { q: query.trim() });
  };

  return (
    <div className="bvp-home-root">
      <section className="bvp-home-hero">
        <div className="bvp-wrap">
          <div className="bvp-home-lead">
            <div className="bvp-home-copy">
              <div className="bvp-home-kicker">BIDVOLT · 弈举智能投标</div>
              <h1>
                免费智能查标讯，
                <br />
                <span>在企业内网智能写标书</span>
              </h1>
              <p>
                在办公电脑上用 UKey 获取招标文件，下载助手自动解压。
                <br />
                弈举投标工作站部署在企业内网，支持标书智能编写与智能审核。
              </p>

              <form className="bvp-home-search" role="search" onSubmit={handleSearch}>
                <input
                  type="search"
                  aria-label="搜索标讯"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="输入项目编号、招标人或关键词"
                />
                <button type="submit">搜索标讯</button>
              </form>

              <div className="bvp-home-hot">
                <span>热搜</span>
                {HOT_KEYWORDS.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => onNavigate('notices', { q: kw })}
                  >
                    {kw}
                  </button>
                ))}
              </div>

              <div className="bvp-home-cta">
                <button
                  type="button"
                  className="bvp-cta-primary"
                  onClick={() => onOpenBuy('both')}
                >
                  立即购买
                </button>
                <button
                  type="button"
                  className="bvp-cta-ghost"
                  onClick={() => onNavigate('product')}
                >
                  查看产品与部署架构 &rarr;
                </button>
              </div>
            </div>

            <div className="bvp-home-device">
              <div className="bvp-device-switch" role="group" aria-label="切换展示机型">
                {[
                  ['both', '双机'],
                  ['mini', 'Mini'],
                  ['pro', 'Pro'],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={showcaseModel === key ? 'is-active' : ''}
                    onClick={() => setShowcaseModel(key as 'both' | 'mini' | 'pro')}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className={`bvp-home-photos is-${showcaseModel}`}>
                {(showcaseModel === 'both' || showcaseModel === 'mini') && (
                  <figure>
                    <img src="/assets/miniFront.webp" alt="弈举投标工作站 Mini" />
                    <figcaption>Mini · 小型团队</figcaption>
                  </figure>
                )}
                {(showcaseModel === 'both' || showcaseModel === 'pro') && (
                  <figure>
                    <img src="/assets/proFront.webp" alt="弈举投标工作站 Pro" />
                    <figcaption>Pro · 中大型团队</figcaption>
                  </figure>
                )}
              </div>
            </div>
          </div>

          <div className="bvp-home-stats">
            <div className="bvp-home-stats-nums">
              <span>
                <b>{stats?.notice_count ?? '-'}</b> 条公开公告
              </span>
              <span>
                <b>{stats?.active_notice_count ?? '-'}</b> 条进行中
              </span>
              <span>
                <b>{stats?.lot_count ?? '-'}</b> 个分标
              </span>
              <span>
                <b>{stats?.package_count ?? '-'}</b> 个标包
              </span>
            </div>
            <button
              type="button"
              className="bvp-scroll-btn"
              onClick={() => {
                document.getElementById('home-latest-feed')?.scrollIntoView({ behavior: 'smooth' });
              }}
            >
              向下查看最新标讯 &darr;
            </button>
          </div>
        </div>
      </section>

      <section className="bvp-home-feed" id="home-latest-feed">
        <div className="bvp-wrap">
          <div className="bvp-home-heading">
            <h2>
              最新招标公告速览 <small>· 实时读取后端招采公告数据库</small>
            </h2>
            <button
              type="button"
              className="bvp-link-btn"
              onClick={() => onNavigate('notices')}
            >
              查看全部标讯（共 {stats?.notice_count ?? latestNotices.length} 条） &rarr;
            </button>
          </div>

          {loading ? (
            <div className="bvp-loading-line">正在加载最新招标公告…</div>
          ) : latestNotices.length === 0 ? (
            <div className="bvp-empty-box">
              <h4>暂无公开招标公告</h4>
              <p>可运行 <code>python backend/scripts/seed_demo_data.py</code> 初始化本地示范数据，或启动爬虫任务同步国网公告。</p>
            </div>
          ) : (
            <div className="bvp-home-cards">
              {latestNotices.map((n) => (
                <article key={n.notice_id} className="bvp-home-card">
                  <div className="bvp-home-card-main">
                    <div className="bvp-home-tags">
                      <b>{n.notice_type_name || '招标公告'}</b>
                      <span>项目编号 {n.project_code || '-'}</span>
                      {n.purchase_type && <span>· {n.purchase_type}</span>}
                    </div>
                    <h3>
                      <a
                        href={`#notice_detail/${n.notice_id}`}
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate('notice_detail', { noticeId: n.notice_id });
                        }}
                      >
                        {n.project_name}
                      </a>
                    </h3>
                    <div className="bvp-home-card-sub">
                      招标人 {n.bid_org || n.publish_org_name || '-'} · {n.lot_count} 个分标 {n.package_count} 个标包
                    </div>
                  </div>

                  <div className="bvp-home-card-dates">
                    <div>获取截止 {n.bid_doc_sell_end || '待定'}</div>
                    <div>开标时间 {n.open_bid_time || '待定'}</div>
                    <b className={n.ended ? 'is-ended' : ''}>
                      {formatCountdown(n.open_bid_time || n.bid_doc_sell_end, n.ended)}
                    </b>
                  </div>

                  <div className="bvp-home-actions">
                    <button
                      type="button"
                      className="bvp-btn bvp-btn--secondary bvp-btn--sm"
                      onClick={() => onNavigate('notice_detail', { noticeId: n.notice_id })}
                    >
                      查看详情
                    </button>
                    <button
                      type="button"
                      className="bvp-btn bvp-btn--outline bvp-btn--sm"
                      disabled={n.ended}
                      onClick={() => onTriggerDownload(n)}
                    >
                      免费下载并解压
                    </button>
                    <button
                      type="button"
                      className="bvp-btn bvp-btn--primary bvp-btn--sm"
                      onClick={() => onTriggerBid(n)}
                    >
                      去投标 &rarr;
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      <footer className="bvp-home-footer">
        <div className="bvp-wrap">
          <div className="bvp-home-footrow">
            <strong>
              <img src="/assets/brand-logo.png" alt="" className="bvp-foot-logo" />
              弈举智能投标
            </strong>
            <div className="bvp-foot-links">
              {(
                [
                  ['home', '首页'],
                  ['product', '产品介绍'],
                  ['notices', '标讯大厅'],
                  ['download_extract', '下载与解压'],
                  ['support', '产品支持'],
                  ['workbench', '弈举工作台'],
                ] as Array<[PortalRoute, string]>
              ).map(([r, label]) => (
                <button key={r} type="button" onClick={() => onNavigate(r)}>
                  {label}
                </button>
              ))}
            </div>
            <a href="tel:15312065105">服务热线 15312065105</a>
          </div>
          <div className="bvp-home-legal">
            <span>© 2026 弈举智能投标 · 东弈未来科技</span>
            <span>外观与接口为设计示意，具体配置以交付机型为准</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
