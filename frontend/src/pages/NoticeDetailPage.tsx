import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { noticeDeadline, StationStage, useNoticeRail, type NoticeThemeProps } from '../components/NoticeControls';
import { useFluidSlidingPill } from '../lib/fluidPhysics';
import { noticeLots } from '../lib/lotSelection';
import { smoothScrollToElement } from '../lib/smoothScroll';
import type { PreviewTarget } from '../components/FilePreviewModal';
import { ProtoIcon, TAG_CLASS_MAP } from '../components/ProtoIcons';
import type { UKeyDownloadTarget } from '../components/UKeyDownloadModal';
import type {
  BidRequirementItem,
  DownloadLot,
  NoticeDetail,
  NoticeFileItem,
  NoticeLotInfo,
  NoticeLotPackage,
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

interface NoticeDetailPageProps extends NoticeThemeProps {
  onOpenBuy: (model: 'both') => void;
  noticeId: number;
  config: PortalConfig | null;
  onNavigate: (
    route: PortalRoute,
    params?: { q?: string; noticeId?: number; section?: string; sharedFromEl?: HTMLElement | null },
  ) => void;
  onOpenDownloadModal: (target: UKeyDownloadTarget) => void;
  onChooseDownloadLots: (notice: UKeyDownloadTarget, lots: DownloadLot[] | null) => void;
  onChooseBidLots?: (notice: UKeyDownloadTarget, lots: DownloadLot[] | null) => void;
  onOpenHandoffModal: (payload: NoticeBidPayload) => void;
  onOpenPreview: (target: PreviewTarget) => void;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function DetailSidebar({ hasIntro, onOpenBuy, onNavigate }: {
  hasIntro: boolean;
  onOpenBuy: NoticeDetailPageProps['onOpenBuy'];
  onNavigate: NoticeDetailPageProps['onNavigate'];
}) {
  const [collapsed, toggle] = useNoticeRail('bv.noticeDetail.railCollapsed');
  const [active, setActive] = useState('nd-sec-basic');
  const promoDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const { containerRef: chaptersRef, thumbRef: chaptersThumbRef } = useFluidSlidingPill<HTMLDivElement>(
    'button[aria-current]',
    `${active}-${collapsed}`,
  );
  const sections = useMemo(() => [
    { id: 'nd-sec-basic', label: '项目概览' },
    ...(hasIntro ? [{ id: 'nd-sec-intro', label: '项目正文' }] : []),
    { id: 'lot-info-section', label: '分标与资质' },
    { id: 'notice-files-section', label: '招标文件' },
  ], [hasIntro]);

  // Several short sections may share the same final scroll position.
  const target = useRef('');
  useEffect(() => {
    if (collapsed) return;
    const update = () => {
      const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const selected = target.current && document.getElementById(target.current);
      if (atEnd && selected && selected.getBoundingClientRect().top >= 60) {
        setActive(target.current);
      } else if (atEnd) {
        setActive('notice-files-section');
      } else {
        let current = sections[0].id;
        for (const section of sections) {
          const el = document.getElementById(section.id);
          if (el && el.getBoundingClientRect().top <= 115) current = section.id;
        }
        setActive(current);
      }
    };
    const clearTarget = () => { target.current = ''; };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    window.addEventListener('wheel', clearTarget, { passive: true });
    window.addEventListener('touchstart', clearTarget, { passive: true });
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('wheel', clearTarget);
      window.removeEventListener('touchstart', clearTarget);
    };
  }, [sections, collapsed]);

  const goTo = (id: string) => {
    target.current = id;
    setActive(id);
    smoothScrollToElement(id, 86);
  };

  const toggleButton = (
    <button type="button" className="bvp-nd-toggle" aria-expanded={!collapsed} onClick={toggle}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m7 4-4 4 4 4m6-8-4 4 4 4" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <span>{collapsed ? '目录 · 一体机' : '收起'}</span>
    </button>
  );
  if (collapsed) return <aside className="bvp-nd-rail">{toggleButton}</aside>;

  return (
    <aside className="bvp-nd-aside">
      <nav className="bvp-nd-toc bvp-nd-card" aria-label="公告详情章节目录">
        <div className="bvp-nd-heading bvp-nd-toc-head">
          <div className="bvp-nd-toc-title">
            <span className="bvp-nd-toc-icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                <path d="M2.5 4h11M2.5 8h7.5M2.5 12h9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </span>
            <strong>章节导航</strong>
          </div>
          {toggleButton}
        </div>
        <div ref={chaptersRef} className="bvp-nd-chapters bvp-lg-pill-track">
          {sections.map(({ id, label }, index) => (
            <button
              key={id}
              type="button"
              data-toc-target={id}
              aria-current={active === id ? 'location' : undefined}
              onClick={() => goTo(id)}
            >
              <span className="bvp-nd-toc-node">{String(index + 1).padStart(2, '0')}</span>
              <b className="bvp-nd-toc-label">{label}</b>
              <i className="bvp-nd-toc-arrow" aria-hidden="true">›</i>
            </button>
          ))}
          <span className="bvp-lg-pill-thumb" ref={chaptersThumbRef} aria-hidden="true" />
        </div>
      </nav>
      <div
        className="bvp-nd-promo-card"
        onPointerDown={(e) => {
          promoDownPosRef.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement | null)?.closest?.('button, a')) return;
          const down = promoDownPosRef.current;
          if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
          onNavigate('product', { section: 'pv2-act-03', sharedFromEl: e.currentTarget });
        }}
      >
        <div className="bvp-nd-promo-head">
          <span className="bvp-nd-promo-kicker"><i aria-hidden="true" />企业内网编标中枢</span>
          <em className="bvp-nd-promo-tag">Mini / Pro</em>
        </div>
        <StationStage className="bvp-nd-promo-stage" />
        <div className="bvp-nd-promo-copy">
          <h2>原包直传内网写标书</h2>
          <p>免 U 盘拷贝 · 底价不出内网</p>
        </div>
        <ul className="bvp-nd-promo-perks" aria-label="工作站核心保障">
          <li>★废标与资质红线逐条核验</li>
          <li>企业资信与报价全程留存内网</li>
        </ul>
        <button type="button" className="bvp-nd-promo-buy" onClick={() => onOpenBuy('both')}>
          立即选购
        </button>
      </div>
    </aside>
  );
}

function Overview({ notice, actions }: { notice: NoticeDetail; actions: React.ReactNode }) {
  const { days, ended } = noticeDeadline(notice);
  const type = notice.notice_type_name || '招标公告';
  const dates = [
    ['公告发布', notice.publish_time],
    ['获取截止', notice.bid_doc_sell_end, notice.bid_doc_sell_start],
    ['开标时间', notice.open_bid_time],
  ];
  const fields = [
    ['招标人', notice.bid_org || notice.publish_org_name || '-'],
    ['代理机构', notice.bid_agent || '-'],
    ['支付与保证方式', notice.pay_mode_name || '-'],
    ['发布平台', notice.publish_org_name || '-'],
    ['开标地点', notice.open_bid_addr],
    ['代理地址', notice.bid_agent_addr],
  ];

  return (
    <section className="bvp-nd-card" id="nd-sec-basic" data-nd-toc-sec="nd-sec-basic" aria-label="项目概览">
      <div className="bvp-nd-badges">
        <span className={`bvp-nh-tag ${TAG_CLASS_MAP[type] || ''}`}>{type}</span>
        <span data-state={ended ? 'ended' : days <= 3 ? 'urgent' : 'ongoing'}>
          {ended ? '已截止' : Number.isFinite(days) ? `进行中 · 剩 ${days} 天` : '进行中'}
        </span>
        <span>#{notice.project_code || '-'}{notice.purchase_type && ` · ${notice.purchase_type}`}</span>
      </div>
      <div className="bvp-nd-title">
        <h1>{notice.project_name || '未知项目'}</h1>
        {actions}
      </div>
      <ol className="bvp-nd-timeline" data-ended={ended}>
        {dates.map(([label, date, start]) => (
          <li key={label}>
            <strong>{label}</strong>
            <time title={start ? `${start} ~ ${date || '待定'}` : undefined}>{date || '待定'}</time>
            {start && <small>起：{start}</small>}
          </li>
        ))}
      </ol>
      <dl className="bvp-nd-meta">
        {fields.map(([label, value]) => value && (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {(notice.contact || notice.tel || notice.email) && (
        <dl className="bvp-nd-contacts">
          {notice.contact && <div><dt>联系人</dt><dd>{notice.contact}</dd></div>}
          {notice.tel && <div><dt>联系电话</dt><dd className="bvp-nd-phone">{notice.tel}</dd></div>}
          {notice.email && <div><dt>电子邮箱</dt><dd>{notice.email}</dd></div>}
        </dl>
      )}
    </section>
  );
}

function ProjectIntro({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 380;
  return (
    <section className="bvp-nd-card" id="nd-sec-intro" data-nd-toc-sec="nd-sec-intro">
      <h2>项目正文</h2>
      <div id="nd-intro-text" className="bvp-nd-intro" data-folded={long && !expanded}>{text}</div>
      {long && (
        <button
          type="button" className="bvp-nd-more" aria-expanded={expanded} aria-controls="nd-intro-text"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起正文' : '展开全部正文'}
          <ProtoIcon name={expanded ? 'chevronUp' : 'chevronDown'} size={14} />
        </button>
      )}
    </section>
  );
}

function matchesPackageRequirement(pkg: NoticeLotPackage, req: BidRequirementItem): boolean {
  const name = req.contract_package;
  return Boolean(
    name && (
      name === pkg.package_name ||
      name === pkg.sub_package_code ||
      (pkg.package_name && (name.includes(pkg.package_name) || pkg.package_name.includes(name)))
    ),
  );
}

function LotSummary({ lot, requirements }: { lot: NoticeLotInfo; requirements: BidRequirementItem[] }) {
  return (
    <>
      <strong>{[lot.lot_code, lot.lot_name].filter(Boolean).join(' · ') || '-'}</strong>
      <small>{[lot.voltage_levels, `${lot.package_count ?? lot.packages?.length ?? 0} 包`].filter(Boolean).join(' · ')}</small>
      {!!lot.dl_tasks?.length && (
        <details>
          <summary>分标下载记录</summary>
          {lot.dl_tasks.map((task) => <p key={task.id}>{task.request_time} · {task.status || '-'}</p>)}
        </details>
      )}
      {!!requirements.length && (
        <details>
          <summary>分标资质要求</summary>
          {requirements.map((r) => (
            <p key={r.id}>
              {[r.contract_package, r.material_name, r.bidder_type, r.qualification_requirement,
                r.performance_requirement, r.license_requirement, r.test_report_requirement,
                r.other_requirement].filter(Boolean).join(' · ')}
            </p>
          ))}
        </details>
      )}
    </>
  );
}

function PackageRequirements({ pkg, requirements, downloaded, openTime }: {
  pkg: NoticeLotPackage;
  requirements: BidRequirementItem[];
  downloaded: boolean;
  openTime: string;
}) {
  const [expanded, setExpanded] = useState(false);
  // Public /lots can omit qualifications. Match the separately published requirements by package.
  const matched = requirements.find((req) => matchesPackageRequirement(pkg, req));
  const clauses = [
    ['资质', pkg.qualification_requirement || matched?.qualification_requirement],
    ['参数检验', pkg.test_report_requirement || matched?.test_report_requirement],
    ['业绩', pkg.performance_requirement || matched?.performance_requirement],
    ['许可', pkg.license_requirement || matched?.license_requirement],
    ['红线', pkg.other_requirement || matched?.other_requirement],
  ];
  const hasProjectUnits = Boolean(pkg.project_units?.length);
  return (
    <>
      <div className="bvp-nd-package">
        <h3>{[pkg.sub_package_code, pkg.package_name].filter(Boolean).join('：') || '-'}</h3>
        {downloaded && <span><ProtoIcon name="checkCircle" size={13} />已下载</span>}
      </div>
      {clauses.map(([label, value]) => value && (
        <div className="bvp-nd-clause" key={label}>
          <span data-alert={label === '红线'}>{label}</span>
          {value}
        </div>
      ))}
      {hasProjectUnits && (
        <>
          <button type="button" className="bvp-nd-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起项目单位与递交细则' : `查看 ${pkg.project_units.length} 家项目单位`}
            <ProtoIcon name={expanded ? 'chevronUp' : 'chevronDown'} size={14} />
          </button>
          {expanded && (
            <div className="bvp-nd-rules">
              <p><strong>项目单位：</strong>{pkg.project_units.join('、')}</p>
              <p><strong>递交要求：</strong>须按本包独立封装商务、技术、报价三分册并加盖电子签章，于 {openTime || '开标截止'} 前递交。</p>
            </div>
          )}
        </>
      )}
    </>
  );
}

function LotTable({ lots, notice, requirements, renderActions }: {
  lots: NoticeLotInfo[];
  notice: NoticeDetail;
  requirements: BidRequirementItem[];
  renderActions: (lot: NoticeLotInfo, pkg?: NoticeLotPackage) => React.ReactNode;
}) {
  const total = lots.reduce((sum, lot) => sum + Number(lot.package_count ?? lot.packages?.length ?? 0), 0);
  const scan = notice.scan;
  const general = scan?.general_qual_text || scan?.general_qual_type;
  const policy = scan?.agent_policy_text || scan?.agent_policy;
  const reqByLot = new Map<string, BidRequirementItem[]>();
  for (const req of requirements) {
    const code = req.lot_code || '';
    if (!reqByLot.has(code)) reqByLot.set(code, []);
    reqByLot.get(code)!.push(req);
  }

  return (
    <section className="bvp-nd-card" id="lot-info-section" data-nd-toc-sec="lot-info-section">
      <div className="bvp-nd-heading">
        <h2>分标与标包资质</h2>
        <span>共 {lots.length} 分标 · {total} 包</span>
      </div>
      <div className="bvp-nd-policy">
        <ProtoIcon name="alert" size={16} />
        <div>
          {general && <span title={scan?.general_qual_type}><strong>通用资格：</strong>{general}　</span>}
          <span title={scan?.agent_policy}><strong>准入提示：</strong>{policy || '请逐包核对下方专用资质、强制参数与交货要求。'}</span>
        </div>
      </div>
      {!lots.length ? (
        <p className="bvp-nd-empty">该公告暂未提取结构化分标分包数据，请查看下方招标文件。</p>
      ) : (
        <table className="bvp-nd-lot-table" aria-label="分标与标包资质">
          <thead>
            <tr>
              <th scope="col">分标</th>
              <th scope="col">标包与核心资质</th>
              <th scope="col">主体与交付</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          {lots.map((lot) => {
            const pkgs = lot.packages || [];
            const rows = pkgs.length ? pkgs : [undefined];
            const lotReqs = reqByLot.get(lot.lot_code) || [];
            const unmatchedLotReqs = pkgs.length
              ? lotReqs.filter((req) => !pkgs.some((pkg) => matchesPackageRequirement(pkg, req)))
              : lotReqs;
            const downloaded = lot.dl_tasks?.some((t) => t.status === 'completed' || t.status === 'partial_success');
            return (
              <tbody key={lot.id ?? lot.lot_code}>
                {rows.map((pkg, idx) => {
                  const count = pkg ? pkg.item_count : lot.item_count;
                  return (
                    <tr key={pkg?.id ?? idx} data-lot-code={lot.lot_code} data-pkg-id={pkg?.id}>
                      {idx === 0 && (
                        <td rowSpan={rows.length} className="bvp-nd-lot">
                          <LotSummary lot={lot} requirements={unmatchedLotReqs} />
                        </td>
                      )}
                      <td>
                        {pkg ? (
                          <PackageRequirements
                            pkg={pkg} requirements={lotReqs} downloaded={!!downloaded} openTime={notice.open_bid_time}
                          />
                        ) : lot.material_categories?.length
                          ? `物资大类：${lot.material_categories.join('、')}`
                          : '暂无标包明细'}
                      </td>
                      <td className="bvp-nd-delivery">
                        {pkg?.bidder_type || lot.bidder_type || '见专用资质'}{count ? ` · ${count}项物资` : ''}
                        {pkg && (
                          <small>
                            {pkg.delivery_start || pkg.delivery_end
                              ? `交货 ${pkg.delivery_start || '-'} 至 ${pkg.delivery_end || '-'}`
                              : '交货期见招标文件'}
                          </small>
                        )}
                        {!!pkg?.project_units?.length && <small>{pkg.project_units.length} 家单位</small>}
                      </td>
                      <td className="bvp-nd-row-actions">{renderActions(lot, pkg)}</td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      )}
    </section>
  );
}

export const NoticeDetailPage: React.FC<NoticeDetailPageProps> = ({
  theme,
  onOpenBuy,
  noticeId,
  config,
  onNavigate,
  onOpenDownloadModal,
  onChooseDownloadLots,
  onChooseBidLots,
  onOpenHandoffModal,
  onOpenPreview,
}) => {
  const [notice, setNotice] = useState<NoticeDetail | null>(null);
  const [lotsUnavailable, setLotsUnavailable] = useState(false);
  const [lots, setLots] = useState<NoticeLotInfo[]>([]);
  const [requirements, setRequirements] = useState<BidRequirementItem[]>([]);
  const [files, setFiles] = useState<NoticeFileItem[]>([]);
  const [fileQuery, setFileQuery] = useState('');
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

  if (loading || errorMsg || !notice) {
    return (
      <div className="bvp-nd-page" data-theme={theme} aria-label="招标公告详情">
        <div className="bvp-nd-card bvp-nd-empty" role={loading ? 'status' : 'alert'}>
          <div>{loading ? '正在加载公告详情…' : errorMsg || '未找到该招标公告'}</div>
          {!loading && (
            <button type="button" className="bvp-nd-btn bvp-nd-empty-back" onClick={() => onNavigate('notices')}>
              <ProtoIcon name="arrowLeft" size={14} />返回标讯智能展厅
            </button>
          )}
        </div>
      </div>
    );
  }

  const intro = [notice.project_intro, notice.change_content, notice.win_content].filter(Boolean).join('\n\n');
  const canBidNotice = !notice.ended && notice.doc_type !== 'doci-win';
  const baseTarget = {
    notice_id: notice.notice_id,
    project_code: notice.project_code,
    project_name: notice.project_name,
    notice_type_name: notice.notice_type_name,
    ended: notice.ended,
  };
  const downloadFull = () => onChooseDownloadLots(baseTarget, lotsUnavailable ? null : noticeLots(lots));
  const renderActions = (lot?: NoticeLotInfo, pkg?: NoticeLotPackage) => {
    if (!canBidNotice) return <span className="bvp-nd-archived">已截止归档</span>;
    const selected = lot ?? lots[0];
    const pkgNames = pkg
      ? [pkg.package_name].filter(Boolean)
      : (selected?.packages || []).map((p) => p.package_name).filter(Boolean);
    const target: UKeyDownloadTarget = {
      ...baseTarget,
      lot_id: selected?.id ?? null,
      lot_code: selected?.lot_code || '',
      lot_name: selected?.lot_name || '',
      packages: pkgNames,
      package_count: pkg ? 1 : (selected?.package_count ?? selected?.packages?.length),
      ...(pkg && { package_name: pkg.package_name }),
    };
    return (
      <div className="bvp-nd-actions">
        <button
          className="bvp-nd-btn bvp-nd-download" type="button"
          onClick={lot ? () => onOpenDownloadModal(target) : downloadFull}
        >
          {lot ? '下载解压' : <><ProtoIcon name="download" size={15} />下载全套文件</>}
        </button>
        <button
          className="bvp-nd-btn bvp-nd-primary"
          type="button"
          onClick={() =>
            lot
              ? onOpenHandoffModal(target)
              : onChooseBidLots
                ? onChooseBidLots(baseTarget, lotsUnavailable ? null : noticeLots(lots))
                : onOpenHandoffModal(target)
          }
        >
          去投标
        </button>
      </div>
    );
  };

  const qLower = fileQuery.trim().toLowerCase();
  const filteredPublicFiles = files.filter(
    (f) => !qLower || f.name.toLowerCase().includes(qLower),
  );
  const ecpArchiveName = `${notice.project_code ? `${notice.project_code}_` : ''}${notice.project_name}_全套招标主文、技术规范书、报价明细表与合同包.zip`;
  const archiveLabel = '国网全套招标文件包（主文 / 技术规范书 / 报价表）';
  const showEcpRow = !qLower || ecpArchiveName.toLowerCase().includes(qLower) || archiveLabel.includes(qLower);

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
    <div className="bvp-nd-page" data-theme={theme} aria-label="招标公告详情">
      <div className="bvp-nd-body">
        <DetailSidebar hasIntro={!!intro} onOpenBuy={onOpenBuy} onNavigate={onNavigate} />
        <div className="bvp-nd-content">
          <Overview notice={notice} actions={renderActions()} />
          {intro && <ProjectIntro text={intro} />}
          <LotTable notice={notice} lots={lots} requirements={requirements} renderActions={renderActions} />

          <section className="bvp-nd-card" id="notice-files-section" data-nd-toc-sec="notice-files-section">
            <div className="bvp-nd-heading">
              <div className="bvp-nd-tools">
                <h2>招标文件</h2>
                <span>共 {files.length} 个附件</span>
              </div>
              <div className="bvp-nd-tools bvp-nd-file-tools">
                <label className="bvp-nd-search">
                  <ProtoIcon name="search" size={15} />
                  <input
                    type="search" id="fileSearchInput" aria-label="搜索文件名" placeholder="搜索文件名…"
                    value={fileQuery} onChange={(e) => setFileQuery(e.target.value)}
                  />
                </label>
                {config?.allow_public_notice_download_all === true && (
                  <button
                    id="btn-download-all" className="bvp-nd-btn" type="button" disabled={!files.length}
                    onClick={() => window.open(buildNoticeDownloadAllUrl(notice.notice_id), '_blank', 'noopener,noreferrer')}
                  >
                    <ProtoIcon name="download" size={14} />打包下载全部
                  </button>
                )}
              </div>
            </div>
            <ul id="bv-public-file-list" className="bvp-nd-files" data-file-entry="public">
              {filteredPublicFiles.map((file) => (
                <li key={file.path || file.name}>
                  <div className="bvp-nd-file-info">
                    <ProtoIcon name="notice" size={18} />
                    <div>
                      <a
                        href={buildNoticeFileRawUrl(notice.notice_id, file.path, file.name)}
                        title={file.path || file.name}
                        onClick={(e) => { e.preventDefault(); openFilePreview(file); }}
                      >
                        {file.name}
                      </a>
                      <small>{formatFileSize(file.size)}</small>
                    </div>
                  </div>
                  <div className="bvp-nd-actions">
                    <button className="bvp-nd-btn" type="button" onClick={() => openFilePreview(file)}>预览</button>
                    <a
                      className="bvp-nd-btn" target="_blank" rel="noopener noreferrer"
                      href={buildNoticeFileDownloadUrl(notice.notice_id, file.path, file.name)}
                    >
                      下载
                    </a>
                  </div>
                </li>
              ))}
            </ul>
            {files.length === 0 && !qLower && <p className="bvp-nd-empty">暂无公开附件</p>}
            {showEcpRow && (
              <div className="bvp-nd-archive" data-file-entry="ecp-ukey" data-ecp-ukey-row="true">
                <div className="bvp-nd-file-info" title={ecpArchiveName}>
                  <ProtoIcon name="archive" size={19} />
                  <strong>{archiveLabel}</strong>
                </div>
                {canBidNotice ? (
                  <button type="button" className="bvp-nd-btn bvp-nd-primary" id="btn-ecp-pkg-dl" onClick={downloadFull}>
                    <ProtoIcon name="download" size={14} />下载并解压
                  </button>
                ) : <span className="bvp-nd-archived">已归档</span>}
              </div>
            )}
            {!filteredPublicFiles.length && !showEcpRow && (
              <p id="file-no-match" role="status" className="bvp-nd-empty">没有匹配的文件</p>
            )}
          </section>
          <div className="bvp-nd-footer-meta">
            <span>入库时间：{notice.created_at || notice.publish_time || '-'}</span>
            <span>最近同步：{notice.updated_at || notice.publish_time || '-'}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
