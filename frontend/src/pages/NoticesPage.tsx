import React, { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { fetchPortalNotices } from '../api/portal';
import type { NoticeSummary, PortalRoute } from '../types/api';
import { formatCountdown, noticeTagClass } from '../utils/format';

interface NoticesPageProps {
  initialKeyword?: string;
  onNavigate: (route: PortalRoute, params?: { noticeId?: number }) => void;
  onTriggerDownload: (notice: NoticeSummary) => void;
  onTriggerBid: (notice: NoticeSummary) => void;
}

export const NoticesPage: React.FC<NoticesPageProps> = ({
  initialKeyword = '',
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
  const [noticeTypes, setNoticeTypes] = useState<string[]>([]);
  const [purchaseTypes, setPurchaseTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setKeyword(initialKeyword);
    setPage(1);
  }, [initialKeyword]);

  const loadNotices = useCallback(
    async (opts?: {
      page?: number;
      keyword?: string;
      noticeType?: string;
      purchaseType?: string;
      status?: string;
    }) => {
      const targetPage = opts?.page ?? page;
      const targetKw = opts?.keyword ?? keyword;
      const targetNt = opts?.noticeType ?? noticeType;
      const targetPt = opts?.purchaseType ?? purchaseType;
      const targetSt = opts?.status ?? status;

      setLoading(true);
      setError('');
      try {
        const res = await fetchPortalNotices({
          page: targetPage,
          per_page: 20,
          keyword: targetKw.trim(),
          notice_type: targetNt,
          purchase_type: targetPt,
          status: targetSt,
        });
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.total_pages);
        if (res.notice_types.length) setNoticeTypes(res.notice_types);
        if (res.purchase_types.length) setPurchaseTypes(res.purchase_types);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载公告列表失败');
      } finally {
        setLoading(false);
      }
    },
    [page, keyword, noticeType, purchaseType, status],
  );

  useEffect(() => {
    void loadNotices();
  }, [loadNotices]);

  const handleSearchSubmit = (e: React.FormEvent) => {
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
      noticeType: '',
      purchaseType: '',
      status: '',
    });
  };

  const activeFilters = [
    keyword.trim(),
    noticeType,
    purchaseType,
    status === 'ongoing' ? '进行中' : status === 'ended' ? '已截止' : '',
  ].filter(Boolean);

  return (
    <div className="bvp-tools-page">
      <div className="bvp-wrap">
        <div className="bvp-tools-heading">
          <div>
            <h1>标讯大厅</h1>
            <p>检索全网公开招标公告，查看逐包资质门槛与附件，支持电脑端 UKey 派单下载并自动解压</p>
          </div>
          <div className="bvp-tools-overview">
            <span>
              共 <strong>{total}</strong> 条公告
            </span>
            <button
              type="button"
              className="bvp-btn bvp-btn--secondary bvp-btn--sm"
              onClick={() => onNavigate('download_extract')}
            >
              下载与解压 &rarr;
            </button>
          </div>
        </div>

        <form className="bvp-filter-bar" onSubmit={handleSearchSubmit}>
          <div className="bvp-filter-group is-wide">
            <label htmlFor="filter-keyword">关键词</label>
            <input
              id="filter-keyword"
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="项目编号 / 公告 ID / 公告标题 / 分标名称"
            />
          </div>

          <div className="bvp-filter-group">
            <label htmlFor="filter-notice-type">公告类型</label>
            <select
              id="filter-notice-type"
              value={noticeType}
              onChange={(e) => {
                setNoticeType(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部类型</option>
              {(noticeTypes.length ? noticeTypes : ['招标公告', '采购公告']).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div className="bvp-filter-group">
            <label htmlFor="filter-purchase-type">采购类型</label>
            <select
              id="filter-purchase-type"
              value={purchaseType}
              onChange={(e) => {
                setPurchaseType(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部</option>
              {(purchaseTypes.length ? purchaseTypes : ['物资', '服务', '工程']).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div className="bvp-filter-group">
            <label htmlFor="filter-status">状态</label>
            <select
              id="filter-status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部状态</option>
              <option value="ongoing">进行中</option>
              <option value="ended">已截止</option>
            </select>
          </div>

          <div className="bvp-filter-actions">
            <button type="submit" className="bvp-btn bvp-btn--primary bvp-btn--sm">
              查询
            </button>
            <button type="button" className="bvp-btn bvp-btn--secondary bvp-btn--sm" onClick={handleReset}>
              重置
            </button>
          </div>
        </form>

        {activeFilters.length > 0 && (
          <div className="bvp-active-filters">
            <span>
              当前筛选：{activeFilters.join(' · ')}（匹配 {total} 条）
            </span>
            <button type="button" className="bvp-link-btn" onClick={handleReset}>
              清空筛选
            </button>
          </div>
        )}

        {error && <div className="bvp-banner bvp-banner--error">{error}</div>}

        <div className="bvp-table-card">
          <table className="bvp-table">
            <thead>
              <tr>
                <th style={{ width: 132 }}>公告 / 状态</th>
                <th>公告标题 / 招标单位 / 分标</th>
                <th style={{ width: 170 }}>项目编号 / 采购类型</th>
                <th style={{ width: 112 }}>发布日期</th>
                <th style={{ width: 220 }}>获取截止与开标时间</th>
                <th style={{ width: 280, textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="bvp-td-center">
                    正在查询后端招采公告…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="bvp-td-center">
                    暂无匹配的招标公告数据
                  </td>
                </tr>
              ) : (
                items.map((n) => (
                  <tr key={n.notice_id}>
                    <td>
                      <div className="bvp-tag-col">
                        <span className={`bvp-notice-tag ${noticeTagClass(n.notice_type_name)}`}>
                          {n.notice_type_name || '其他'}
                        </span>
                        <span className={`bvp-pill-state ${n.ended ? 'is-ended' : 'is-ongoing'}`}>
                          {n.ended ? '已截止' : '进行中'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <a
                        href={`#notice_detail/${n.notice_id}`}
                        className="bvp-notice-title-link"
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate('notice_detail', { noticeId: n.notice_id });
                        }}
                      >
                        {n.project_name}
                      </a>
                      <div className="bvp-notice-sub">
                        <span>招标人：{n.bid_org || n.publish_org_name || '-'}</span>
                        {n.first_lot && (
                          <span>
                            分标：{n.first_lot.lot_code} {n.first_lot.lot_name}（共 {n.lot_count} 标 / {n.package_count} 包）
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <code className="bvp-code">{n.project_code || '-'}</code>
                      <div className="bvp-sub-label">{n.purchase_type || '-'}</div>
                    </td>
                    <td className="bvp-mono">{(n.publish_time || '').slice(0, 10) || '-'}</td>
                    <td>
                      <div className="bvp-date-stack">
                        <div>
                          <span>获取截止</span>
                          <time>{n.bid_doc_sell_end || '待定'}</time>
                        </div>
                        <div>
                          <span>开标时间</span>
                          <time>{n.open_bid_time || '待定'}</time>
                        </div>
                        <small className={n.ended ? 'is-ended' : ''}>
                          {formatCountdown(n.bid_doc_sell_end, n.ended)}
                        </small>
                      </div>
                    </td>
                    <td>
                      <div className="bvp-row-ops">
                        <button
                          type="button"
                          className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                          onClick={() => onNavigate('notice_detail', { noticeId: n.notice_id })}
                        >
                          查看详情
                        </button>
                        <button
                          type="button"
                          className="bvp-btn bvp-btn--outline bvp-btn--xs"
                          disabled={n.ended || n.notice_type_name !== '招标公告'}
                          title={
                            n.notice_type_name !== '招标公告'
                              ? '后端仅招标公告支持标书下载任务'
                              : n.ended
                              ? '招标文件获取已截止'
                              : '通过 UKey 助手派单下载并解压'
                          }
                          onClick={() => onTriggerDownload(n)}
                        >
                          下载并解压
                        </button>
                        <button
                          type="button"
                          className="bvp-btn bvp-btn--primary bvp-btn--xs"
                          onClick={() => onTriggerBid(n)}
                        >
                          去投标 &rarr;
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          <div className="bvp-table-footer">
            <span>
              第 {page} / {totalPages} 页 · 共 {total} 条记录
            </span>
            <div className="bvp-pager">
              <button
                type="button"
                className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                上一页
              </button>
              <button
                type="button"
                className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                下一页
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
