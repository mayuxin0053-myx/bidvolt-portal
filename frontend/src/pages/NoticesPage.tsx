import React, { useEffect, useRef, useState } from 'react';
import { buildQuery } from '../api/client';
import { noticeDeadline, StationStage, useNoticeRail, type NoticeThemeProps } from '../components/NoticeControls';
import { ProtoIcon, TAG_CLASS_MAP } from '../components/ProtoIcons';
import { fetchNoticesWithSWR, readNoticesSnapshot } from '../lib/routePrefetch';
import type { NoticeSummary, PortalRoute } from '../types/api';

interface NoticesPageProps extends NoticeThemeProps {
  query: string;
  onQueryChange: (query: string) => void;
  onOpenBuy: (model: 'both') => void;
  onOpenVideo: () => void;
  onNavigate: (
    route: PortalRoute,
    params?: { q?: string; noticeId?: number; noticeQuery?: string; section?: string; sharedFromEl?: HTMLElement | null },
  ) => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

function StationPromo({
  onOpenBuy,
  onOpenVideo,
  onNavigate,
}: Pick<NoticesPageProps, 'onOpenBuy' | 'onOpenVideo' | 'onNavigate'>) {
  const [collapsed, toggle] = useNoticeRail('bv.notices.promoCollapsed');
  const downPosRef = useRef<{ x: number; y: number } | null>(null);

  const toggleButton = (
    <button
      className="bvp-nh-toggle" type="button" onClick={toggle}
      aria-expanded={!collapsed} aria-label={collapsed ? '展开弈举工作站' : '收起弈举工作站'}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m7 4-4 4 4 4m6-8-4 4 4 4" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <span>{collapsed ? '弈举工作站' : '收起'}</span>
    </button>
  );

  return (
    <aside
      className={collapsed ? 'bvp-nh-rail' : 'bvp-nh-promo'}
      aria-label="弈举工作站"
      onPointerDown={(e) => {
        downPosRef.current = { x: e.clientX, y: e.clientY };
      }}
      onClick={(e) => {
        if (collapsed) return;
        if ((e.target as HTMLElement | null)?.closest?.('button, a')) return;
        const down = downPosRef.current;
        if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
        onNavigate('product', { section: 'pv2-act-03', sharedFromEl: e.currentTarget });
      }}
    >
      {collapsed ? toggleButton : (
        <div className="bvp-nh-promo-inner">
          <div className="bvp-nh-promo-head">
            <span className="bvp-nh-promo-kicker"><i aria-hidden="true" />企业内网编标中枢</span>
            {toggleButton}
          </div>
          <div className="bvp-nh-promo-visual">
            <StationStage className="bvp-nh-promo-stage" />
            <span className="bvp-nh-model-hint">Mini 10~15 份并发 · Pro 30~40 份并发</span>
          </div>
          <div className="bvp-nh-promo-body">
            <div className="bvp-nh-pitch">
              <h2>在企业内网智能写标书</h2>
              <p>拆包直传内网 · 标书底价零泄密</p>
            </div>
            <ul className="bvp-nh-perks" aria-label="工作站核心保障">
              <li>招标原包局域网静默直传</li>
              <li>★废标红线条款逐项核验</li>
              <li>企业资信与底价不出内网</li>
            </ul>
          </div>
          <div className="bvp-nh-cta">
            <button className="bvp-nh-buy" type="button" onClick={() => onOpenBuy('both')}>立即选购</button>
            <button className="bvp-nh-video" type="button" onClick={onOpenVideo}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2 1 11 6 2 11Z" fill="currentColor" />
              </svg>
              观看演示
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}

function NoticeStatus({ notice }: { notice: NoticeSummary }) {
  const { days, ended } = noticeDeadline(notice);
  const type = notice.notice_type_name || '招标公告';
  return (
    <>
      <span className={`bvp-nh-tag ${TAG_CLASS_MAP[type] || ''}`}>{type}</span>
      <span className="bvp-nh-days" data-state={ended ? 'ended' : days <= 3 ? 'urgent' : 'ongoing'}>
        {ended ? '已截止' : Number.isFinite(days) ? `剩 ${days} 天` : '进行中'}
      </span>
    </>
  );
}

type NoticeActions = Pick<NoticesPageProps, 'onNavigate' | 'onTriggerDownload' | 'onTriggerBid'>;

function NoticeRow({ notice: n, onNavigate, onTriggerDownload, onTriggerBid }: NoticeActions & { notice: NoticeSummary }) {
  const detail = () => onNavigate('notice_detail', { noticeId: n.notice_id });
  const org = [
    n.bid_org || n.publish_org_name,
    n.lot_count || n.package_count ? `${n.lot_count || 0}分标 / ${n.package_count || 0}包` : '',
  ].filter(Boolean).join(' · ');
  const sell = n.bid_doc_sell_end?.trim();
  const open = n.open_bid_time?.trim();
  return (
    <tr data-notice-row={n.notice_id}>
      <td className="bvp-nh-status"><NoticeStatus notice={n} /></td>
      <td className="bvp-nh-project">
        <a
          className="bvp-nh-link" href={`#notice_detail/${n.notice_id}`} data-nid={n.notice_id}
          onClick={(e) => { e.preventDefault(); detail(); }}
        >
          {n.project_name}
        </a>
        <span className="bvp-nh-sub">{org || '-'}</span>
      </td>
      <td className="bvp-nh-code">
        <span className="bvp-nh-code-text">{n.project_code || '-'}</span>
        <span className="bvp-nh-sub">{n.purchase_type || '-'}</span>
      </td>
      <td className="bvp-nh-date" title={`获取截止：${sell || '待定'}\n开标时间：${open || '待定'}`}>
        {sell ? `${sell.slice(0, 10)} 截止` : open ? `${open.slice(0, 10)} 开标` : '待定'}
      </td>
      <td className="bvp-nh-actions">
        <div>
          <button type="button" onClick={detail}>详情</button>
          <button
            type="button"
            className="bvp-nh-download"
            disabled={n.ended}
            title={n.ended ? '该项目获取文件已截止' : undefined}
            onClick={() => {
              if (n.ended) return;
              onTriggerDownload(n);
            }}
          >
            <ProtoIcon name="download" size={14} />下载解压
          </button>
          <button
            type="button"
            className="bvp-nh-primary"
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
      </td>
    </tr>
  );
}

function parseFilters(query: string) {
  const params = new URLSearchParams(query);
  const page = Number(params.get('page'));
  const status = params.get('status');
  return {
    q: params.get('q') ?? '',
    notice_type: params.get('notice_type') ?? '',
    purchase_type: params.get('purchase_type') ?? '',
    status: status === 'ongoing' || status === 'ended' ? status : '',
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

export const NoticesPage: React.FC<NoticesPageProps> = ({
  query,
  onQueryChange,
  theme,
  onOpenBuy,
  onOpenVideo,
  onNavigate,
  onTriggerDownload,
  onTriggerBid,
}) => {
  const filters = parseFilters(query);
  const { q: keyword, notice_type: noticeType, purchase_type: purchaseType, status, page } = filters;
  const [refresh, setRefresh] = useState(0);

  const initialSnap = readNoticesSnapshot({
    page,
    per_page: 20,
    keyword: keyword.trim(),
    notice_type: noticeType,
    purchase_type: purchaseType,
    status,
  });

  const [items, setItems] = useState<NoticeSummary[]>(() => initialSnap?.items ?? []);
  const [total, setTotal] = useState(() => initialSnap?.total ?? 0);
  const [totalPages, setTotalPages] = useState(() => initialSnap?.totalPages ?? 1);
  const [noticeTypes, setNoticeTypes] = useState<string[]>(
    () => initialSnap?.noticeTypes ?? ['招标公告'],
  );
  const [loading, setLoading] = useState(() => !initialSnap);
  const [errorMsg, setErrorMsg] = useState('');

  const updateFilters = (changes: Partial<typeof filters>) => {
    const next = { ...filters, page: 1, ...changes };
    const nextQuery = buildQuery({ ...next, page: next.page === 1 ? undefined : next.page });
    window.history.replaceState(window.history.state, '', '#notices' + nextQuery);
    onQueryChange(nextQuery);
  };

  useEffect(() => {
    let active = true;
    const queryPayload = {
      page,
      per_page: 20,
      keyword: keyword.trim(),
      notice_type: noticeType,
      purchase_type: purchaseType,
      status,
    };
    const cached = readNoticesSnapshot(queryPayload);
    if (cached) {
      setItems(cached.items);
      setTotal(cached.total);
      setTotalPages(cached.totalPages);
      if (cached.noticeTypes.length > 0) {
        setNoticeTypes(cached.noticeTypes);
      }
      setLoading(false);
    } else {
      setLoading(true);
    }
    setErrorMsg('');
    fetchNoticesWithSWR(queryPayload)
      .then((res) => {
        if (!active) return;
        setItems(res.items || []);
        setTotal(res.total || 0);
        setTotalPages(Math.max(1, res.total_pages || 1));
        if (res.notice_types && res.notice_types.length > 0) {
          setNoticeTypes(res.notice_types);
        }
      })
      .catch((err) => {
        if (active && !cached) {
          setErrorMsg(err instanceof Error ? err.message : '加载标讯列表失败');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [keyword, noticeType, purchaseType, status, page, refresh]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    updateFilters({ page: 1 });
    if (page === 1) setRefresh((value) => value + 1);
  };

  const handleReset = () => {
    updateFilters(parseFilters(''));
  };

  const statusText = status === 'ongoing' ? '进行中' : status === 'ended' ? '已截止' : '';
  const activeConditions = [keyword.trim(), noticeType, purchaseType, statusText].filter(Boolean);

  return (
    <div className="bvp-nh-page" data-theme={theme} aria-label="标讯智能展厅">
      <div className="bvp-nh-body">
        <StationPromo onOpenBuy={onOpenBuy} onOpenVideo={onOpenVideo} onNavigate={onNavigate} />
        <div className="bvp-nh-results">
          <form className="bvp-nh-filters" role="search" onSubmit={handleSubmit}>
            <div className="bvp-nh-search">
              <ProtoIcon name="search" size={17} />
              <input
                type="text" id="bv-filter-keyword" name="keyword" aria-label="关键词搜索"
                value={keyword} onChange={(e) => updateFilters({ q: e.target.value })}
                placeholder="搜索项目编号 / 标题 / 招标人…"
              />
            </div>
            <select
              id="bv-filter-notice-type" name="notice_type" aria-label="公告类型"
              value={noticeType} onChange={(e) => updateFilters({ notice_type: e.target.value })}
            >
              <option value="">全部类型</option>
              {noticeTypes.map((nt) => <option key={nt} value={nt}>{nt}</option>)}
            </select>
            <select
              id="bv-filter-purchase-type" name="purchase_type" aria-label="采购类型"
              value={purchaseType} onChange={(e) => updateFilters({ purchase_type: e.target.value })}
            >
              <option value="">全部采购</option>
              <option value="物资">物资</option>
              <option value="服务">服务</option>
              <option value="工程">工程</option>
            </select>
            <select
              id="bv-filter-status" name="status" aria-label="招标状态"
              value={status} onChange={(e) => updateFilters({ status: e.target.value })}
            >
              <option value="">全部状态</option>
              <option value="ongoing">进行中</option>
              <option value="ended">已截止</option>
            </select>
            <button type="submit" className="bvp-nh-primary">查询</button>
            <button type="button" onClick={handleReset}>重置</button>
          </form>

          {activeConditions.length > 0 && (
            <div className="bvp-nh-conditions">
              <span role="status">
                {activeConditions.join(' · ')}{!loading && !errorMsg && ` · 匹配 ${total} 条`}
              </span>
              <button type="button" onClick={handleReset}>清空筛选</button>
            </div>
          )}

          <div className="bvp-nh-table-card" aria-busy={loading}>
            <table className="bvp-nh-table" aria-label="标讯列表">
              <thead>
                <tr>
                  <th scope="col">状态</th>
                  <th scope="col">公告标题 / 招标单位</th>
                  <th scope="col">编号 / 类别</th>
                  <th scope="col">获取截止</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {!loading && !errorMsg && items.map((notice) => (
                  <NoticeRow
                    key={notice.notice_id} notice={notice} onNavigate={onNavigate}
                    onTriggerDownload={onTriggerDownload} onTriggerBid={onTriggerBid}
                  />
                ))}
              </tbody>
            </table>
            {loading ? (
              <div className="bvp-nh-message" role="status">加载中…</div>
            ) : errorMsg ? (
              <div className="bvp-nh-message" role="alert">{errorMsg}</div>
            ) : !items.length ? (
              <div className="bvp-nh-message" role="status">暂无匹配的招标公告数据</div>
            ) : (
              <div className="bvp-nh-pagination">
                {totalPages > 1 ? (
                  <>
                    <button type="button" disabled={page <= 1} onClick={() => updateFilters({ page: Math.max(1, page - 1) })}>
                      上一页
                    </button>
                    <span>{page} / {totalPages} · 共 {total} 条</span>
                    <button type="button" disabled={page >= totalPages} onClick={() => updateFilters({ page: Math.min(totalPages, page + 1) })}>
                      下一页
                    </button>
                  </>
                ) : `共 ${total} 条招标与采购公告，已加载全部`}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
