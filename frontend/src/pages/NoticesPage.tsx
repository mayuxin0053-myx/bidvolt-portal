import React, { useEffect, useState } from 'react';
import { buildQuery } from '../api/client';
import { fetchPortalNotices } from '../api/portal';
import { ProtoIcon, TAG_CLASS_MAP } from '../components/ProtoIcons';
import { parseNoticeTime } from '../lib/noticeTime';
import type { NoticeSummary, PortalRoute } from '../types/api';

interface NoticesPageProps {
  query: string;
  onQueryChange: (query: string) => void;
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

function renderDateLines(n: NoticeSummary) {
  const sellRaw = String(n.bid_doc_sell_end || '').trim();
  const remainingMs = parseNoticeTime(sellRaw, '23:59:59') - Date.now();
  const days = Math.ceil(remainingMs / 86400000);
  const remaining =
    n.ended || remainingMs < 0
      ? '已截止'
      : Number.isFinite(days)
        ? `剩余 ${days} 天`
        : '';
  const sellDisplay = sellRaw ? sellRaw.slice(0, 10) : '待定';
  return (
    <div className="b196-dates">
      <div>
        <span>获取截止</span>
        <time title={sellRaw || undefined}>{sellDisplay}</time>
        {remaining && <small>{remaining}</small>}
      </div>
      <div>
        <span>开标时间</span>
        <time>{n.open_bid_time || '待定'}</time>
      </div>
    </div>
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
  onNavigate,
  onTriggerDownload,
  onTriggerBid,
}) => {
  const filters = parseFilters(query);
  const { q: keyword, notice_type: noticeType, purchase_type: purchaseType, status, page } = filters;
  const [refresh, setRefresh] = useState(0);

  const [items, setItems] = useState<NoticeSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [noticeTypes, setNoticeTypes] = useState<string[]>(['招标公告']);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const updateFilters = (changes: Partial<typeof filters>) => {
    const next = { ...filters, page: 1, ...changes };
    const nextQuery = buildQuery({ ...next, page: next.page === 1 ? undefined : next.page });
    window.history.replaceState(window.history.state, '', '#notices' + nextQuery);
    onQueryChange(nextQuery);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg('');
    fetchPortalNotices({
      page,
      per_page: 20,
      keyword: keyword.trim(),
      notice_type: noticeType,
      purchase_type: purchaseType,
      status,
    })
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
        if (active) setErrorMsg(err instanceof Error ? err.message : '加载标讯列表失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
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
    <div className="bv-notices-page bvp-tools-page bvp-tools-notices">
      <div className="bvp-tools-heading">
        <div>
          <h1>国网标讯大厅</h1>
          <p>免费检索国网招标公告，查看各标包资质要求和附件，支持免费下载并解压</p>
        </div>
        <div className="bvp-tools-overview">
          共 <strong>{total}</strong> 条公告
          <button
            type="button"
            className="bvp-tools-jump"
            onClick={() => onNavigate('download_extract')}
          >
            已下载招标文件
            <ProtoIcon name="arrowRight" size={14} />
          </button>
        </div>
      </div>

      <div className="filter-bar filter-sticky">
        <form id="filterForm" className="notice-filter-form" onSubmit={handleSubmit}>
          <div className="filter-group filter-keyword">
            <label htmlFor="bv-filter-keyword">关键词</label>
            <input
              type="text"
              id="bv-filter-keyword"
              name="keyword"
              value={keyword}
              onChange={(e) => updateFilters({ q: e.target.value })}
              placeholder="项目编号 / 公告标题 / 招标人 / 发布机构"
            />
          </div>

          <div className="filter-group">
            <label htmlFor="bv-filter-notice-type">公告类型</label>
            <select
              id="bv-filter-notice-type"
              name="notice_type"
              value={noticeType}
              onChange={(e) => updateFilters({ notice_type: e.target.value })}
            >
              <option value="">全部类型</option>
              {noticeTypes.map((nt) => (
                <option key={nt} value={nt}>
                  {nt}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-group">
            <label htmlFor="bv-filter-purchase-type">采购类型</label>
            <select
              id="bv-filter-purchase-type"
              name="purchase_type"
              value={purchaseType}
              onChange={(e) => updateFilters({ purchase_type: e.target.value })}
            >
              <option value="">全部</option>
              <option value="物资">物资</option>
              <option value="服务">服务</option>
              <option value="工程">工程</option>
            </select>
          </div>

          <div className="filter-group">
            <label htmlFor="bv-filter-status">状态</label>
            <select
              id="bv-filter-status"
              name="status"
              value={status}
              onChange={(e) => updateFilters({ status: e.target.value })}
            >
              <option value="">全部状态</option>
              <option value="ongoing">进行中</option>
              <option value="ended">已截止</option>
            </select>
          </div>

          <div className="filter-group filter-actions">
            <button type="submit" id="searchBtn" className="btn btn-primary btn-sm">
              <ProtoIcon name="search" size={14} />
              <span>查询</span>
            </button>
            <button
              type="button"
              id="resetBtn"
              className="btn btn-secondary btn-sm"
              onClick={handleReset}
            >
              <ProtoIcon name="refresh" size={14} />
              <span>重置</span>
            </button>
          </div>
        </form>
      </div>

      <div className="bvp-tools-active" hidden={activeConditions.length === 0}>
        <span role="status">
          {activeConditions.join(' · ')}　匹配 {total} 条
        </span>
        <button type="button" onClick={handleReset}>
          清空筛选
        </button>
      </div>

      <div className="bv-notices-card">
        {errorMsg && (
          <div className="empty-state" style={{ padding: '20px 16px', color: '#b91c1c' }}>
            {errorMsg}
          </div>
        )}

        <table className="data-table" id="noticeTable">
          <thead>
            <tr>
              <th>公告 / 状态</th>
              <th>公告标题 / 招标单位 / 分标</th>
              <th>项目编号 / 采购类型</th>
              <th>发布日期</th>
              <th>获取截止与投标时间</th>
              <th style={{ width: 292, minWidth: 286, textAlign: 'right' }}>操作</th>
            </tr>
          </thead>
          <tbody id="noticeBody">
            {!loading &&
              items.map((n) => {
                const tagCls = TAG_CLASS_MAP[n.notice_type_name] || '';
                const firstLotLabel = n.first_lot
                  ? [n.first_lot.lot_code, n.first_lot.lot_name].filter(Boolean).join(' ')
                  : '';
                return (
                  <tr key={n.notice_id} data-notice-row={String(n.notice_id)}>
                    <td>
                      <span className={`notice-tag ${tagCls}`}>
                        {n.notice_type_name || '-'}
                      </span>
                      <span
                        className={`bv-countdown-pill${n.ended ? ' bv-countdown-pill--ended' : ''}`}
                      >
                        {n.ended ? '已截止' : '进行中'}
                      </span>
                    </td>

                    <td>
                      <div>
                        <a
                          href={`#notice_detail/${n.notice_id}`}
                          className="notice-link"
                          data-nid={String(n.notice_id)}
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate('notice_detail', { noticeId: n.notice_id });
                          }}
                        >
                          {n.project_name}
                        </a>
                      </div>
                      <div className="bv-notice-org-sub">
                        <span>招标人：{n.bid_org || n.publish_org_name || '-'}</span>
                        {firstLotLabel && (
                          <span>
                            分标：{firstLotLabel}（共 {n.lot_count} 个分标 / {n.package_count} 包）
                          </span>
                        )}
                      </div>
                    </td>

                    <td>
                      <span className="bv-mono-code">{n.project_code || '-'}</span>
                      <br />
                      <span className="b196-type">{n.purchase_type || '-'}</span>
                    </td>

                    <td
                      style={{
                        color: '#5b6e72',
                        fontSize: 12,
                        fontFamily: 'var(--bv-font-mono)',
                      }}
                    >
                      {(n.publish_time || '').slice(0, 10) || '-'}
                    </td>

                    <td>{renderDateLines(n)}</td>

                    <td style={{ textAlign: 'right' }}>
                      <div className="bv260-row-ops" data-bv260-ops="perm">
                        <button
                          type="button"
                          className="bv260-btn bv260-btn--detail"
                          onClick={() =>
                            onNavigate('notice_detail', { noticeId: n.notice_id })
                          }
                        >
                          查看详情
                        </button>
                        <button
                          type="button"
                          className="bv260-btn bv260-btn--dl"
                          disabled={n.ended}
                          title={n.ended ? '该项目获取文件已截止' : undefined}
                          onClick={() => {
                            if (n.ended) return;
                            onTriggerDownload(n);
                          }}
                        >
                          <ProtoIcon name="download" size={13} />
                          <span>下载并解压</span>
                        </button>
                        <button
                          type="button"
                          className="bv260-btn bv260-btn--bid"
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
              })}
          </tbody>
        </table>

        {loading && (
          <div id="loadMore" className="bv-list-footer-meta">
            加载中...
          </div>
        )}

        {!loading && items.length === 0 && (
          <div id="noData" className="empty-state" style={{ padding: '32px 16px' }}>
            暂无匹配的招标公告数据
          </div>
        )}

        {!loading && items.length > 0 && (
          <div id="loadMore" className="bv-list-footer-meta">
            {totalPages > 1 ? (
              <>
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => updateFilters({ page: page - 1 })}
                >
                  上一页
                </button>
                　{page} / {totalPages}　共 {total} 条　
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => updateFilters({ page: page + 1 })}
                >
                  下一页
                </button>
              </>
            ) : (
              `共 ${total} 条招标与采购公告，已加载全部`
            )}
          </div>
        )}
      </div>
    </div>
  );
};
