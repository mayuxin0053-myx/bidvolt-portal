import React, { useEffect, useMemo, useState } from 'react';
import {
  buildNoticeDownloadAllUrl,
  buildNoticeFileDownloadUrl,
  buildNoticeFilePreviewUrl,
  buildNoticeFileRawUrl,
  fetchNoticeFiles,
  fetchNoticeLotsPublic,
  fetchNoticeRequirements,
  fetchPortalNoticeDetail,
} from '../api/portal';
import type { PreviewTarget } from '../components/FilePreviewModal';
import { ProtoIcon, TAG_CLASS_MAP } from '../components/ProtoIcons';
import { noticeLots } from '../lib/lotSelection';
import type { UKeyDownloadTarget } from '../components/UKeyDownloadModal';
import type {
  BidRequirementItem,
  DownloadLot,
  NoticeDetail,
  NoticeFileItem,
  NoticeLotInfo,
  PortalConfig,
  PortalRoute,
} from '../types/api';

export interface NoticeBidPayload {
  notice_id: number;
  project_code: string;
  project_name: string;
  notice_type_name?: string;
  ended?: boolean;
  lot_id?: number | null;
  lot_code?: string;
  lot_name?: string;
  package_name?: string;
}

interface NoticeDetailPageProps {
  noticeId: number;
  config: PortalConfig | null;
  onNavigate: (route: PortalRoute) => void;
  onOpenDownloadModal: (target: UKeyDownloadTarget) => void;
  onChooseDownloadLots: (notice: UKeyDownloadTarget, lots: DownloadLot[] | null) => void;
  onOpenHandoffModal: (payload: NoticeBidPayload) => void;
  onOpenPreview: (target: PreviewTarget) => void;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const NoticeDetailPage: React.FC<NoticeDetailPageProps> = ({
  noticeId,
  config,
  onNavigate,
  onOpenDownloadModal,
  onChooseDownloadLots,
  onOpenHandoffModal,
  onOpenPreview,
}) => {
  const [notice, setNotice] = useState<NoticeDetail | null>(null);
  const [lotsUnavailable, setLotsUnavailable] = useState(false);
  const [lots, setLots] = useState<NoticeLotInfo[]>([]);
  const [requirements, setRequirements] = useState<BidRequirementItem[]>([]);
  const [files, setFiles] = useState<NoticeFileItem[]>([]);
  const [fileQuery, setFileQuery] = useState('');
  const [activeSec, setActiveSec] = useState('nd-sec-basic');
  const [expandedClauses, setExpandedClauses] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg('');

    const loadAll = async () => {
      try {
        const [detailRes, filesRes, reqRes] = await Promise.all([
          fetchPortalNoticeDetail(noticeId),
          fetchNoticeFiles(noticeId).catch(() => ({ files: [] as NoticeFileItem[] })),
          fetchNoticeRequirements(noticeId).catch(() => ({
            requirements: [] as BidRequirementItem[],
            count: 0,
          })),
        ]);

        const lotsRes = await fetchNoticeLotsPublic(noticeId).catch(() => null);

        if (!active) return;
        setNotice(detailRes.notice);
        setFiles(filesRes.files || []);
        setRequirements(reqRes.requirements || []);
        setLotsUnavailable(!Array.isArray(lotsRes?.lots));
        setLots(lotsRes?.lots || []);
      } catch (err) {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : '公告详情加载失败');
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadAll();
    return () => {
      active = false;
    };
  }, [noticeId]);

  const hasIntroBlock = Boolean(
    notice && (notice.project_intro || notice.change_content || notice.win_content),
  );

  const tocSections = useMemo(() => {
    const secs = [
      { id: 'nd-sec-basic', label: '基本信息' },
      { id: 'nd-sec-schedule', label: '时间与单位' },
    ];
    if (hasIntroBlock) {
      secs.push({ id: 'nd-sec-intro', label: '项目介绍' });
    }
    secs.push({ id: 'lot-info-section', label: '分标与包要求' });
    secs.push({ id: 'notice-files-section', label: '招标文件' });
    return secs;
  }, [hasIntroBlock]);

  useEffect(() => {
    const onScroll = () => {
      let current = tocSections[0]?.id || 'nd-sec-basic';
      for (const sec of tocSections) {
        const el = document.getElementById(sec.id);
        if (el) {
          const top = el.getBoundingClientRect().top;
          if (top <= 140) current = sec.id;
        }
      }
      setActiveSec(current);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [tocSections]);

  if (loading) {
    return (
      <div className="bv-nd-page">
        <div className="empty-state" style={{ padding: 48 }}>
          正在加载公告详情…
        </div>
      </div>
    );
  }

  if (errorMsg || !notice) {
    return (
      <div className="bv-nd-page">
        <div className="bv-nd-topbar">
          <a
            href="#notices"
            className="bv-nd-back-link"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('notices');
            }}
          >
            <ProtoIcon name="arrowLeft" size={14} />
            <span>返回国网标讯大厅</span>
          </a>
        </div>
        <div className="empty-state" style={{ padding: 48, color: '#b91c1c' }}>
          {errorMsg || '未找到该招标公告'}
        </div>
      </div>
    );
  }

  const canBidNotice = !notice.ended && notice.doc_type !== 'doci-win';
  const totalPkgCount = lots.reduce(
    (acc, l) => acc + Number(l.package_count ?? l.packages?.length ?? 0),
    0,
  );
  const tagCls = TAG_CLASS_MAP[notice.notice_type_name] || '';

  const qLower = fileQuery.trim().toLowerCase();
  const filteredPublicFiles = files.filter(
    (f) => !qLower || f.name.toLowerCase().includes(qLower),
  );
  const ecpArchiveName = `${notice.project_code ? `${notice.project_code}_` : ''}${notice.project_name}_全套招标主文、技术规范书、报价明细表与合同包.zip`;
  const showEcpRow = !qLower || ecpArchiveName.toLowerCase().includes(qLower);

  const reqByLot = new Map<string, BidRequirementItem[]>();
  requirements.forEach((r) => {
    const key = r.lot_code || '';
    const arr = reqByLot.get(key) || [];
    arr.push(r);
    reqByLot.set(key, arr);
  });

  const openFilePreview = (f: NoticeFileItem) => {
    if (config?.onlyoffice_configured) {
      window.open(
        buildNoticeFilePreviewUrl(notice.notice_id, f.path, f.name),
        '_blank',
        'noopener,noreferrer',
      );
      return;
    }
    onOpenPreview({
      title: f.name,
      rawUrl: buildNoticeFileRawUrl(notice.notice_id, f.path, f.name),
      downloadUrl: buildNoticeFileDownloadUrl(notice.notice_id, f.path, f.name),
      fileSize: formatFileSize(f.size),
    });
  };

  return (
    <div className="bv-nd-page">
      <div className="bv-nd-topbar">
        <a
          href="#notices"
          className="bv-nd-back-link"
          id="btn-back-notices"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('notices');
          }}
        >
          <ProtoIcon name="arrowLeft" size={14} />
          <span>返回国网标讯大厅</span>
        </a>
      </div>

      <div className="bv-nd-layout">
        <aside className="bv-nd-toc" id="bv-nd-toc" aria-label="公告详情章节目录">
          <div className="bv-nd-toc-header">
            <ProtoIcon name="listToc" size={14} />
            <span>章节导航</span>
          </div>
          <div className="bv-nd-toc-list">
            {tocSections.map((sec, idx) => (
              <button
                key={sec.id}
                type="button"
                className={`bv-nd-toc-btn${activeSec === sec.id ? ' is-active' : ''}`}
                data-toc-target={sec.id}
                onClick={() => {
                  setActiveSec(sec.id);
                  document.getElementById(sec.id)?.scrollIntoView({ behavior: 'smooth' });
                }}
              >
                <span className="b196-index">{String(idx + 1).padStart(2, '0')}</span>
                <span>{sec.label}</span>
              </button>
            ))}
          </div>
        </aside>

        <div className="bv-nd-main">
          {/* 1. 基本信息 */}
          <section className="bv-nd-section" id="nd-sec-basic" data-nd-toc-sec="nd-sec-basic">
            <div className="bv-nd-header">
              <h1 className="detail-title bv-nd-main-title">
                {notice.project_name || '未知项目'}
              </h1>
              <div className="bv-nd-status-group">
                <span className={`notice-tag ${tagCls}`}>
                  {notice.notice_type_name || '其他'}
                </span>
                <span
                  className={`status-tag ${notice.ended ? 'status-ended' : 'status-ongoing'}`}
                >
                  {notice.ended ? '已截止' : '进行中'}
                </span>
              </div>
            </div>

            <div className="bv-nd-sec-head">
              <h2 className="bv-nd-sec-title">基本信息</h2>
            </div>

            <div className="bv-nd-stats-grid">
              <div className="bv-nd-stat-card">
                <span className="bv-nd-stat-icon">
                  <ProtoIcon name="idCard" size={17} />
                </span>
                <div className="bv-nd-stat-body">
                  <span
                    className="bv-nd-stat-val bv-nd-stat-val--mono"
                    title={notice.project_code}
                  >
                    {notice.project_code || '-'}
                  </span>
                  <span className="bv-nd-stat-lbl">项目编号</span>
                </div>
              </div>

              <div className="bv-nd-stat-card">
                <span className="bv-nd-stat-icon">
                  <ProtoIcon name="archive" size={17} />
                </span>
                <div className="bv-nd-stat-body">
                  <span className="bv-nd-stat-val">{notice.purchase_type || '-'}</span>
                  <span className="bv-nd-stat-lbl">采购类型</span>
                </div>
              </div>

              <div className="bv-nd-stat-card">
                <span className="bv-nd-stat-icon">
                  <ProtoIcon name="creditCard" size={17} />
                </span>
                <div className="bv-nd-stat-body">
                  <span className="bv-nd-stat-val" title={notice.pay_mode_name || '-'}>
                    {notice.pay_mode_name || '-'}
                  </span>
                  <span className="bv-nd-stat-lbl">支付与保证方式</span>
                </div>
              </div>

              <div className="bv-nd-stat-card">
                <span className="bv-nd-stat-icon">
                  <ProtoIcon name="calendar" size={17} />
                </span>
                <div className="bv-nd-stat-body">
                  <span className="bv-nd-stat-val bv-nd-stat-val--mono">
                    {notice.publish_time || '-'}
                  </span>
                  <span className="bv-nd-stat-lbl">发布日期</span>
                </div>
              </div>
            </div>
          </section>

          {/* 2. 时间与单位 */}
          <section
            className="bv-nd-section"
            id="nd-sec-schedule"
            data-nd-toc-sec="nd-sec-schedule"
          >
            <div className="bv-nd-sec-head">
              <h2 className="bv-nd-sec-title">时间与单位</h2>
            </div>

            <div className="info-columns">
              <div className="info-col">
                <h3 className="bv-nd-sub-title">
                  <ProtoIcon name="calendar" size={15} />
                  <span>时间安排</span>
                </h3>
                <div className="timeline-box">
                  <div className="timeline-item active">
                    <div className="timeline-dot" />
                    <div className="timeline-time">{notice.publish_time || '待定'}</div>
                    <div className="timeline-content">公告发布</div>
                  </div>
                  <div className={`timeline-item ${!notice.ended ? 'active' : ''}`}>
                    <div className="timeline-dot" />
                    <div className="timeline-time">
                      {notice.bid_doc_sell_start || '-'} 至 {notice.bid_doc_sell_end || '-'}
                    </div>
                    <div className="timeline-content">
                      招标文件获取起止{!notice.ended ? '（进行中）' : '（已截止）'}
                    </div>
                  </div>
                  {notice.open_bid_time && (
                    <div className="timeline-item">
                      <div className="timeline-dot" />
                      <div className="timeline-time">{notice.open_bid_time}</div>
                      <div className="timeline-content">投标截止 / 开标时间</div>
                    </div>
                  )}
                </div>
              </div>

              <div className="info-col">
                <h3 className="bv-nd-sub-title">
                  <ProtoIcon name="building" size={15} />
                  <span>涉及单位与地点</span>
                </h3>
                <div className="info-list">
                  <div className="info-row">
                    <span className="info-label">招标人</span>
                    <span className="info-val">
                      {notice.bid_org || notice.publish_org_name || '-'}
                    </span>
                  </div>
                  <div className="info-row">
                    <span className="info-label">招标代理</span>
                    <span className="info-val">{notice.bid_agent || '-'}</span>
                  </div>
                  <div className="info-row">
                    <span className="info-label">公告 ID</span>
                    <span className="info-val">{notice.notice_id}</span>
                  </div>
                  <div className="info-row">
                    <span className="info-label">文档类型</span>
                    <span className="info-val">{notice.doc_type || '-'}</span>
                  </div>
                  <div className="info-row">
                    <span className="info-label">发布平台</span>
                    <span className="info-val">{notice.publish_org_name || '-'}</span>
                  </div>
                  {notice.open_bid_addr && (
                    <div className="info-row">
                      <span className="info-label">开标地点</span>
                      <span className="info-val">{notice.open_bid_addr}</span>
                    </div>
                  )}
                  {notice.bid_agent_addr && (
                    <div className="info-row">
                      <span className="info-label">代理地址</span>
                      <span className="info-val">{notice.bid_agent_addr}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {(notice.contact || notice.tel || notice.email) && (
              <div className="bv-nd-contact-bar">
                {notice.contact && (
                  <span className="bv-nd-contact-item">
                    <ProtoIcon name="user" size={14} />
                    <span className="bv-nd-contact-lbl">联系人：</span>
                    <strong>{notice.contact}</strong>
                  </span>
                )}
                {notice.tel && (
                  <span className="bv-nd-contact-item">
                    <ProtoIcon name="phone" size={14} />
                    <span className="bv-nd-contact-lbl">联系电话：</span>
                    <span style={{ fontFamily: 'var(--bv-font-mono)' }}>{notice.tel}</span>
                  </span>
                )}
                {notice.email && (
                  <span className="bv-nd-contact-item">
                    <ProtoIcon name="mail" size={14} />
                    <span className="bv-nd-contact-lbl">电子邮箱：</span>
                    <span style={{ fontFamily: 'var(--bv-font-mono)' }}>{notice.email}</span>
                  </span>
                )}
              </div>
            )}
          </section>

          {/* 3. 项目介绍 */}
          {hasIntroBlock && (
            <section
              className="bv-nd-section"
              id="nd-sec-intro"
              data-nd-toc-sec="nd-sec-intro"
            >
              <div className="bv-nd-sec-head">
                <h2 className="bv-nd-sec-title">项目介绍</h2>
              </div>
              {notice.project_intro && (
                <div className="bv-nd-intro-body">{notice.project_intro}</div>
              )}
              {notice.change_content && (
                <div className="bv-nd-intro-body" style={{ marginTop: 12 }}>
                  {notice.change_content}
                </div>
              )}
              {notice.win_content && (
                <div className="bv-nd-intro-body" style={{ marginTop: 12 }}>
                  {notice.win_content}
                </div>
              )}
            </section>
          )}

          {/* 4. 分标信息与资质要求细节 */}
          <section
            className="bv-nd-section"
            id="lot-info-section"
            data-nd-toc-sec="lot-info-section"
          >
            <div className="bv-nd-sec-head">
              <h2 className="bv-nd-sec-title">分标信息与资质要求细节</h2>
              <span style={{ fontSize: 12, color: '#5b6e72' }}>
                共 {lots.length} 个分标 &middot; {totalPkgCount} 个标包
              </span>
            </div>

            <div className="bv-nd-stats-grid">
              <div className="bv-nd-stat-card">
                <span className="bv-nd-stat-icon">
                  <ProtoIcon name="checkCircle" size={17} />
                </span>
                <div className="bv-nd-stat-body">
                  <span
                    className="bv-nd-stat-val"
                    title={notice.scan?.general_qual_text || ''}
                  >
                    {notice.scan?.general_qual_type || '-'}
                  </span>
                  <span className="bv-nd-stat-lbl">通用资格要求</span>
                </div>
              </div>

              <div className="bv-nd-stat-card">
                <span className="bv-nd-stat-icon">
                  <ProtoIcon name="factory" size={17} />
                </span>
                <div className="bv-nd-stat-body">
                  <span
                    className="bv-nd-stat-val"
                    title={notice.scan?.agent_policy_text || ''}
                  >
                    {notice.scan?.agent_policy || '-'}
                  </span>
                  <span className="bv-nd-stat-lbl">投标主体与代理政策</span>
                </div>
              </div>

              <div className="bv-nd-stat-card">
                <span className="bv-nd-stat-icon">
                  <ProtoIcon name="clock" size={17} />
                </span>
                <div className="bv-nd-stat-body">
                  <span className="bv-nd-stat-val bv-nd-stat-val--mono">
                    {notice.bid_doc_sell_end || '-'}
                  </span>
                  <span className="bv-nd-stat-lbl">标书获取截止</span>
                </div>
              </div>
            </div>

            <div className="bv-nd-policy-bar">
              <span style={{ color: '#d97706', marginTop: 1, flexShrink: 0 }}>
                <ProtoIcon name="alert" size={15} />
              </span>
              <div>
                <strong>准入与实质性否决红线提示：</strong>
                {notice.scan?.agent_policy_text ||
                  notice.scan?.agent_policy ||
                  '请逐包核对下方专用资质、强制参数与交货要求。'}
              </div>
            </div>

            <div className="bv-pkg-table-wrap" id="lot-table-wrap">
              <table id="lot-detail-table">
                <thead>
                  <tr>
                    <th style={{ width: 176 }}>分标编号 / 名称</th>
                    <th style={{ minWidth: 320 }}>分包及具体要求细节</th>
                    <th style={{ width: 136 }}>投标人类型</th>
                    <th style={{ width: 236 }}>本包采购信息</th>
                    <th style={{ width: 136 }}>操作</th>
                  </tr>
                </thead>
                <tbody id="lot-tbody">
                  {lots.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', color: '#5b6e72', padding: 24 }}>
                        该公告暂未提取结构化分标分包数据，您仍可直接下载公开附件或使用弈举投标助手下载完整招标文件。
                      </td>
                    </tr>
                  ) : (
                    lots.map((lot) => {
                      const pkgs = lot.packages || [];
                      const lotReqs = reqByLot.get(lot.lot_code) || [];
                      const lotDownloaded = (lot.dl_tasks || []).some(
                        (t) => t.status === 'completed' || t.status === 'partial_success',
                      );
                      const lotCellContent = (
                        <>
                          <span className="bv-lot-code-pill">{lot.lot_code || '-'}</span>
                          <span className="bv-lot-title-text">{lot.lot_name || ''}</span>
                          <span className="bv-lot-pkg-count">
                            {lot.voltage_levels ? `${lot.voltage_levels} · ` : ''}
                            {lot.package_count ?? pkgs.length} 个标包
                          </span>
                          {lot.dl_tasks && lot.dl_tasks.length > 0 && (
                            <details>
                              <summary>分标下载记录</summary>
                              {lot.dl_tasks.map((t) => (
                                <div key={t.id}>
                                  {t.request_time || ''} · {t.status || '-'}
                                </div>
                              ))}
                            </details>
                          )}
                          {lotReqs.length > 0 && (
                            <details>
                              <summary>分标资质要求</summary>
                              {lotReqs.map((r) => (
                                <div className="bv-pkg-req-line" key={r.id}>
                                  {[
                                    r.contract_package,
                                    r.material_name,
                                    r.bidder_type,
                                    r.qualification_requirement,
                                    r.performance_requirement,
                                    r.license_requirement,
                                    r.test_report_requirement,
                                    r.other_requirement,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </div>
                              ))}
                            </details>
                          )}
                        </>
                      );

                      if (pkgs.length === 0) {
                        return (
                          <tr key={lot.lot_code || String(lot.id)} className="bv-pkg-row">
                            <td className="bv-lot-merged-cell">{lotCellContent}</td>
                            <td>
                              {lot.material_categories?.length
                                ? `物资大类：${lot.material_categories.join('、')}`
                                : '暂无标包明细'}
                            </td>
                            <td>{lot.bidder_type || '-'}</td>
                            <td>
                              <div className="bv-proc-kv-list">
                                <div className="bv-proc-kv-item">
                                  <span className="bv-proc-kv-lbl">明细条目：</span>
                                  {lot.item_count || '-'} 项
                                </div>
                              </div>
                            </td>
                            <td className="bv-pkg-op-cell">
                              {canBidNotice ? (
                                <div className="bv-pkg-op-group">
                                  <button
                                    type="button"
                                    className="bv-pkg-bid-btn"
                                    onClick={() =>
                                      onOpenHandoffModal({
                                        notice_id: notice.notice_id,
                                        project_code: notice.project_code,
                                        project_name: notice.project_name,
                                        notice_type_name: notice.notice_type_name,
                                        ended: notice.ended,
                                        lot_id: lot.id,
                                        lot_code: lot.lot_code,
                                        lot_name: lot.lot_name,
                                      })
                                    }
                                  >
                                    <ProtoIcon name="workbench" size={13} />
                                    <span>去投标</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="bv-pkg-dl-btn"
                                    onClick={() =>
                                      onOpenDownloadModal({
                                        notice_id: notice.notice_id,
                                        project_code: notice.project_code,
                                        project_name: notice.project_name,
                                        notice_type_name: notice.notice_type_name,
                                        ended: notice.ended,
                                        lot_id: lot.id,
                                        lot_code: lot.lot_code,
                                        lot_name: lot.lot_name,
                                      })
                                    }
                                  >
                                    <ProtoIcon name="download" size={13} />
                                    <span>下载并解压</span>
                                  </button>
                                </div>
                              ) : (
                                <span className="bv-countdown-pill bv-countdown-pill--ended">
                                  已截止归档
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      }

                      return pkgs.map((p, pkgIdx) => {
                        const rowKey = `${lot.lot_code}-${p.id}-${pkgIdx}`;
                        const isExpanded = Boolean(expandedClauses[rowKey]);
                        // 公开访问时若 /lots 未合入 LLM 要求，自动按包名匹配已公开拉取的 /requirements（原字段名不变）
                        const matchedReq = lotReqs.find(
                          (r) =>
                            r.contract_package &&
                            (r.contract_package === p.package_name ||
                              r.contract_package === p.sub_package_code ||
                              (p.package_name && r.contract_package.includes(p.package_name)) ||
                              (p.package_name && p.package_name.includes(r.contract_package))),
                        );
                        const qualReq =
                          p.qualification_requirement || matchedReq?.qualification_requirement;
                        const testReq =
                          p.test_report_requirement || matchedReq?.test_report_requirement;
                        const perfReq =
                          p.performance_requirement || matchedReq?.performance_requirement;
                        const licReq =
                          p.license_requirement || matchedReq?.license_requirement;
                        const otherReq =
                          p.other_requirement || matchedReq?.other_requirement;
                        const pkgHeading = [p.sub_package_code, p.package_name]
                          .filter(Boolean)
                          .join('：');
                        const deliveryText =
                          p.delivery_start || p.delivery_end
                            ? `${p.delivery_start || '-'} 至 ${p.delivery_end || '-'}`
                            : '见招标文件';
                        return (
                          <tr
                            key={rowKey}
                            className="bv-pkg-row"
                            data-lot-code={lot.lot_code}
                            data-pkg-id={String(p.id)}
                          >
                            {pkgIdx === 0 && (
                              <td className="bv-lot-merged-cell" rowSpan={pkgs.length}>
                                {lotCellContent}
                              </td>
                            )}
                            <td>
                              <div className="bv-pkg-row-head">
                                <h3 className="bv-pkg-title">{pkgHeading || p.package_name}</h3>
                                {lotDownloaded && (
                                  <span className="bv-pkg-ready-tag">
                                    <ProtoIcon name="checkCircle" size={12} />
                                    <span>已下载</span>
                                  </span>
                                )}
                              </div>
                              <div className="bv-pkg-req-list">
                                {qualReq && (
                                  <div className="bv-pkg-req-line">
                                    <span className="bv-pkg-req-tag">专用资质：</span>
                                    {qualReq}
                                  </div>
                                )}
                                {testReq && (
                                  <div className="bv-pkg-req-line">
                                    <span className="bv-pkg-req-tag">强制参数与检验：</span>
                                    {testReq}
                                  </div>
                                )}
                                {perfReq && (
                                  <div className="bv-pkg-req-line">
                                    <span className="bv-pkg-req-tag">同类业绩：</span>
                                    {perfReq}
                                  </div>
                                )}
                                {licReq && (
                                  <div className="bv-pkg-req-line">
                                    <span className="bv-pkg-req-tag">许可与授权：</span>
                                    {licReq}
                                  </div>
                                )}
                                {otherReq && (
                                  <div className="bv-pkg-req-line">
                                    <span className="bv-pkg-req-tag">实质红线：</span>
                                    {otherReq}
                                  </div>
                                )}
                              </div>

                              <button
                                type="button"
                                className="bv-pkg-toggle"
                                onClick={() =>
                                  setExpandedClauses((prev) => ({
                                    ...prev,
                                    [rowKey]: !prev[rowKey],
                                  }))
                                }
                              >
                                <span>{isExpanded ? '收起项目单位与递交细则' : '展开评审与递交细则'}</span>
                                <ProtoIcon
                                  name={isExpanded ? 'chevronUp' : 'chevronDown'}
                                  size={13}
                                />
                              </button>

                              {isExpanded && (
                                <div className="bv-pkg-extra-clauses">
                                  {p.project_units && p.project_units.length > 0 && (
                                    <div>
                                      <strong>项目单位：</strong>
                                      {p.project_units.join('、')}
                                    </div>
                                  )}
                                  <div>
                                    <strong>递交要求：</strong>须按本包独立封装商务、技术、报价三分册并加盖电子签章，于{' '}
                                    {notice.open_bid_time || '开标截止'} 前递交。
                                  </div>
                                </div>
                              )}
                            </td>

                            <td>{p.bidder_type || lot.bidder_type || '见专用资质'}</td>

                            <td>
                              <div className="bv-proc-kv-list">
                                <div className="bv-proc-kv-item">
                                  <span className="bv-proc-kv-lbl">货物条目：</span>
                                  {p.item_count ? `${p.item_count} 项` : '-'}
                                </div>
                                <div className="bv-proc-kv-item">
                                  <span className="bv-proc-kv-lbl">分包编号：</span>
                                  <span className="bv-proc-cap-val">
                                    {p.sub_package_code || '-'}
                                  </span>
                                </div>
                                <div className="bv-proc-kv-item">
                                  <span className="bv-proc-kv-lbl">交货周期：</span>
                                  {deliveryText}
                                </div>
                                {p.project_units && p.project_units.length > 0 && (
                                  <div className="bv-proc-kv-item">
                                    <span className="bv-proc-kv-lbl">覆盖单位：</span>
                                    {p.project_units.length} 家
                                  </div>
                                )}
                              </div>
                            </td>

                            <td className="bv-pkg-op-cell">
                              {canBidNotice ? (
                                <div className="bv-pkg-op-group">
                                  <button
                                    type="button"
                                    className="bv-pkg-bid-btn"
                                    onClick={() =>
                                      onOpenHandoffModal({
                                        notice_id: notice.notice_id,
                                        project_code: notice.project_code,
                                        project_name: notice.project_name,
                                        notice_type_name: notice.notice_type_name,
                                        ended: notice.ended,
                                        lot_id: lot.id,
                                        lot_code: lot.lot_code,
                                        lot_name: lot.lot_name,
                                        package_name: p.package_name,
                                      })
                                    }
                                  >
                                    <ProtoIcon name="workbench" size={13} />
                                    <span>去投标</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="bv-pkg-dl-btn"
                                    onClick={() =>
                                      onOpenDownloadModal({
                                        notice_id: notice.notice_id,
                                        project_code: notice.project_code,
                                        project_name: notice.project_name,
                                        notice_type_name: notice.notice_type_name,
                                        ended: notice.ended,
                                        lot_id: lot.id,
                                        lot_code: lot.lot_code,
                                        lot_name: lot.lot_name,
                                        package_name: p.package_name,
                                      })
                                    }
                                  >
                                    <ProtoIcon name="download" size={13} />
                                    <span>下载并解压</span>
                                  </button>
                                </div>
                              ) : (
                                <span className="bv-countdown-pill bv-countdown-pill--ended">
                                  已截止归档
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      });
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* 5. 招标文件双入口 */}
          <section
            className="bv-nd-section"
            id="notice-files-section"
            data-nd-toc-sec="notice-files-section"
          >
            <div className="bv-files-toolbar">
              <h2 className="bv-nd-sec-title">招标文件</h2>
              <div className="bv-files-toolbar-right">
                <div className="bv-files-search">
                  <ProtoIcon name="search" size={14} />
                  <input
                    type="text"
                    id="fileSearchInput"
                    placeholder="搜索文件名…"
                    value={fileQuery}
                    onChange={(e) => setFileQuery(e.target.value)}
                  />
                </div>
                {config?.allow_public_notice_download_all === true && (
                  <button
                    id="btn-download-all"
                    className="bv-btn-dl-all"
                    type="button"
                    disabled={files.length === 0}
                    onClick={() =>
                      window.open(
                        buildNoticeDownloadAllUrl(notice.notice_id),
                        '_blank',
                        'noopener,noreferrer',
                      )
                    }
                  >
                    <ProtoIcon name="download" size={14} />
                    <span>打包下载全部</span>
                  </button>
                )}
              </div>
            </div>

            <div className="bv-file-dual-groups" id="bv-file-dual-groups">
              <div className="bv-file-group" data-file-entry="public">
                <div className="bv-file-group-head">
                  <span className="bv-file-group-title">
                    <ProtoIcon name="notice" size={15} />
                    <span>公开招标公告文件（已同步爬取 &middot; 免插钥匙）</span>
                  </span>
                  <span className="bv-file-group-sub">随时在线预览或直接下载</span>
                </div>
                <ul className="bv-file-rows" id="bv-public-file-list">
                  {filteredPublicFiles.length === 0 ? (
                    <li className="bv-file-row" style={{ color: '#5b6e72', fontSize: 13 }}>
                      暂无公开附件
                    </li>
                  ) : (
                    filteredPublicFiles.map((f) => (
                      <li className="bv-file-row" key={f.path || f.name}>
                        <div className="bv-file-row-main">
                          <span className="bv-file-row-icon">
                            <ProtoIcon name="notice" size={16} />
                          </span>
                          <a
                            href={buildNoticeFileRawUrl(notice.notice_id, f.path, f.name)}
                            className="bv-file-row-name"
                            title={f.path || f.name}
                            onClick={(e) => {
                              e.preventDefault();
                              openFilePreview(f);
                            }}
                          >
                            {f.name}
                          </a>
                        </div>
                        <div className="bv-file-row-meta">
                          <span className="bv-file-badge bv-file-badge--public">
                            公开文件 &middot; 免钥匙
                          </span>
                          <span className="bv-file-size">{formatFileSize(f.size)}</span>
                          <button
                            type="button"
                            className="bv-file-act-btn"
                            onClick={() => openFilePreview(f)}
                          >
                            <ProtoIcon name="eye" size={13} />
                            <span>预览</span>
                          </button>
                          <a
                            href={buildNoticeFileDownloadUrl(notice.notice_id, f.path, f.name)}
                            className="bv-file-act-btn"
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <ProtoIcon name="download" size={13} />
                            <span>下载</span>
                          </a>
                        </div>
                      </li>
                    ))
                  )}
                </ul>
              </div>

              {showEcpRow && (
                <div className="bv-file-group" data-file-entry="ecp-ukey">
                  <div className="bv-file-group-head">
                    <span className="bv-file-group-title">
                      <ProtoIcon name="download" size={15} />
                      <span>国网采购/招标文件包</span>
                    </span>
                    <span className="bv-file-group-sub">
                      使用弈举投标助手拉取完整国网采购/招标文件包
                    </span>
                  </div>
                  <ul className="bv-file-rows" id="bv-ecp-file-list">
                    <li className="bv-file-row" data-ecp-ukey-row="true">
                      <div className="bv-file-row-main">
                        <span className="bv-file-row-icon">
                          <ProtoIcon name="archive" size={16} />
                        </span>
                        <span className="bv-file-row-name" title={ecpArchiveName}>
                          {ecpArchiveName}
                        </span>
                      </div>
                      <div className="bv-file-row-meta">
                        <span className="bv-file-badge bv-file-badge--ukey">
                          <ProtoIcon name="download" size={12} />
                          <span>采购文件包</span>
                        </span>
                        {canBidNotice ? (
                          <button
                            type="button"
                            className="bv-file-act-btn bv-file-act-btn--primary"
                            id="btn-ecp-pkg-dl"
                            onClick={() =>
                              onChooseDownloadLots({
                                notice_id: notice.notice_id,
                                project_code: notice.project_code,
                                project_name: notice.project_name,
                                notice_type_name: notice.notice_type_name,
                                ended: notice.ended,
                              }, lotsUnavailable ? null : noticeLots(lots))
                            }
                          >
                            <ProtoIcon name="download" size={13} />
                            <span>下载并解压</span>
                          </button>
                        ) : (
                          <span className="bv-countdown-pill bv-countdown-pill--ended">
                            已归档
                          </span>
                        )}
                      </div>
                    </li>
                  </ul>
                </div>
              )}
            </div>

            {filteredPublicFiles.length === 0 && !showEcpRow && (
              <div id="file-no-match" className="empty-state" style={{ padding: '24px 12px' }}>
                <ProtoIcon name="search" size={16} />
                <span>没有匹配的文件</span>
              </div>
            )}
          </section>

          <div className="bv-nd-footer-meta">
            入库时间：{notice.created_at || notice.publish_time || '-'} &middot; 最近同步：
            {notice.updated_at || notice.publish_time || '-'}
          </div>
        </div>
      </div>
    </div>
  );
};
