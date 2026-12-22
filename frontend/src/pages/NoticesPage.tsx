import React, { useCallback, useEffect, useRef, useState } from 'react';
import { fetchPortalNotices } from '../api/portal';
import { ProtoIcon, TAG_CLASS_MAP } from '../components/ProtoIcons';
import type { NoticeSummary, PortalRoute } from '../types/api';

type Theme = 'light' | 'dark';

interface NoticesPageProps {
  initialKeyword?: string;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  onOpenBuy: (model: 'both') => void;
  onOpenVideo: () => void;
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

function ThemeSwitch({ theme, onThemeChange }: Pick<NoticesPageProps, 'theme' | 'onThemeChange'>) {
  return (
    <div className="bvp-nh-theme-switch" role="group" aria-label="标讯大厅主题">
      <button type="button" aria-pressed={theme === 'light'} onClick={() => onThemeChange('light')}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5" />
        </svg>
        浅色
      </button>
      <button type="button" aria-pressed={theme === 'dark'} onClick={() => onThemeChange('dark')}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" fill="currentColor" />
        </svg>
        深色
      </button>
    </div>
  );
}

const promoKey = 'bv.notices.promoCollapsed';

function StationPromo({ onOpenBuy, onOpenVideo }: Pick<NoticesPageProps, 'onOpenBuy' | 'onOpenVideo'>) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem(promoKey);
      return saved === null
        ? window.matchMedia('(min-width: 960px) and (max-width: 1179px)').matches
        : saved === '1';
    } catch {
      return false;
    }
  });
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (collapsed || !stageRef.current) return;
    const viewer = window.BVBox3D?.mount(stageRef.current, { initialModel: 'both', theme: 'dark' });
    return () => {
      if (typeof viewer === 'function') viewer();
      else viewer?.destroy?.();
    };
  }, [collapsed]);

  const toggle = () => {
    setCollapsed(!collapsed);
    try {
      localStorage.setItem(promoKey, collapsed ? '0' : '1');
    } catch {
      // The rail still works without persistent storage.
    }
  };

  return (
    <aside className={collapsed ? 'bvp-nh-rail' : 'bvp-nh-promo'} aria-label="弈举工作站">
      <button
        className="bvp-nh-toggle" type="button" onClick={toggle}
        aria-expanded={!collapsed} aria-label={collapsed ? '展开弈举工作站' : '收起弈举工作站'}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="m7 4-4 4 4 4m6-8-4 4 4 4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span>{collapsed ? '弈举工作站' : '收起'}</span>
      </button>
      {!collapsed && (
        <>
          <div className="bvp-nh-promo-stage" ref={stageRef} />
          <div className="bvp-nh-pitch">
            <h2>在企业内网智能写标书</h2>
            <p>拆包直传内网 · 标书底价零泄密</p>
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
        </>
      )}
    </aside>
  );
}

function NoticeStatus({ notice }: { notice: NoticeSummary }) {
  let end = (notice.bid_doc_sell_end || '').trim().replace(' ', 'T');
  if (end.length === 10) end += 'T23:59:59';
  if (/T[0-9:.]+$/.test(end)) end += '+08:00';
  const days = Math.ceil((Date.parse(end) - Date.now()) / 86400000);
  const ended = notice.ended || days <= 0;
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
        <strong>{n.project_code || '-'}</strong>
        <span className="bvp-nh-sub">{n.purchase_type || '-'}</span>
      </td>
      <td className="bvp-nh-date" title={`获取截止：${sell || '待定'}\n开标时间：${open || '待定'}`}>
        {sell ? `${sell.slice(0, 10)} 截止` : open ? `${open.slice(0, 10)} 开标` : '待定'}
      </td>
      <td className="bvp-nh-actions">
        <div>
          <button type="button" onClick={detail}>详情</button>
          <button type="button" className="bvp-nh-download" onClick={() => onTriggerDownload(n)}>
            <ProtoIcon name="download" size={14} />下载解压
          </button>
          <button type="button" className="bvp-nh-primary" onClick={() => onTriggerBid(n)}>去投标</button>
        </div>
      </td>
    </tr>
  );
}

export const NoticesPage: React.FC<NoticesPageProps> = ({
  initialKeyword = '',
  theme,
  onThemeChange,
  onOpenBuy,
  onOpenVideo,
  onNavigate,
  onTriggerDownload,
  onTriggerBid,
}) => {
  const [keyword, setKeyword] = useState(initialKeyword);
  const [noticeType, setNoticeType] = useState('');
  const [purchaseType, setPurchaseType] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<NoticeSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [noticeTypes, setNoticeTypes] = useState<string[]>(['招标公告']);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setKeyword(initialKeyword);
    setPage(1);
  }, [initialKeyword]);

  const loadNotices = useCallback(
    async (opts?: {
      page?: number;
      keyword?: string;
      notice_type?: string;
      purchase_type?: string;
      status?: string;
    }) => {
      setLoading(true);
      setErrorMsg('');
      try {
        const res = await fetchPortalNotices({
          page: opts?.page ?? page,
          per_page: 20,
          keyword: (opts?.keyword ?? keyword).trim(),
          notice_type: opts?.notice_type ?? noticeType,
          purchase_type: opts?.purchase_type ?? purchaseType,
          status: opts?.status ?? status,
        });
        setItems(res.items || []);
        setTotal(res.total || 0);
        setTotalPages(Math.max(1, res.total_pages || 1));
        if (res.notice_types && res.notice_types.length > 0) {
          setNoticeTypes(res.notice_types);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '加载标讯列表失败');
      } finally {
        setLoading(false);
      }
    },
    [keyword, noticeType, purchaseType, status, page],
  );

  useEffect(() => {
    void loadNotices();
  }, [loadNotices]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    void loadNotices({ page: 1 });
  };

  const handleReset = () => {
    setKeyword('');
    setNoticeType('');
    setPurchaseType('');
    setStatus('');
    setPage(1);
    void loadNotices({
      page: 1,
      keyword: '',
      notice_type: '',
      purchase_type: '',
      status: '',
    });
  };

  const statusText = status === 'ongoing' ? '进行中' : status === 'ended' ? '已截止' : '';
  const activeConditions = [keyword.trim(), noticeType, purchaseType, statusText].filter(Boolean);

  return (
    <div className="bvp-nh-page" data-theme={theme}>
      <div className="bvp-nh-topbar">
        <div>
          <h1>国网标讯大厅</h1>
          <span className="bvp-nh-count">共 {total.toLocaleString('zh-CN')} 条</span>
        </div>
        <div>
          <ThemeSwitch theme={theme} onThemeChange={onThemeChange} />
          <button type="button" className="bvp-nh-jump" onClick={() => onNavigate('download_extract')}>
            已下载招标文件 <ProtoIcon name="arrowRight" size={14} />
          </button>
        </div>
      </div>

      <div className="bvp-nh-body">
        <StationPromo onOpenBuy={onOpenBuy} onOpenVideo={onOpenVideo} />
        <div className="bvp-nh-results">
          <form className="bvp-nh-filters" role="search" onSubmit={handleSubmit}>
            <div className="bvp-nh-search">
              <ProtoIcon name="search" size={17} />
              <input
                type="text" id="bv-filter-keyword" name="keyword" aria-label="关键词搜索"
                value={keyword} onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索项目编号 / 标题 / 招标人…"
              />
            </div>
            <select
              id="bv-filter-notice-type" name="notice_type" aria-label="公告类型"
              value={noticeType} onChange={(e) => { setNoticeType(e.target.value); setPage(1); }}
            >
              <option value="">全部类型</option>
              {noticeTypes.map((nt) => <option key={nt} value={nt}>{nt}</option>)}
            </select>
            <select
              id="bv-filter-purchase-type" name="purchase_type" aria-label="采购类型"
              value={purchaseType} onChange={(e) => { setPurchaseType(e.target.value); setPage(1); }}
            >
              <option value="">全部采购</option>
              <option value="物资">物资</option>
              <option value="服务">服务</option>
              <option value="工程">工程</option>
            </select>
            <select
              id="bv-filter-status" name="status" aria-label="招标状态"
              value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}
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
                    <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                      上一页
                    </button>
                    <span>{page} / {totalPages} · 共 {total} 条</span>
                    <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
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
