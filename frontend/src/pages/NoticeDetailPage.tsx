import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError } from '../api/client';
import {
  buildNoticeDownloadAllUrl,
  buildNoticeFileDownloadUrl,
  buildNoticeFilePreviewUrl,
  buildNoticeFileRawUrl,
  fetchNoticeFiles,
  fetchNoticeLotInfoAuthed,
  fetchNoticeLotsPublic,
  fetchNoticeRequirements,
  fetchPortalNoticeDetail,
} from '../api/portal';
import type { PreviewTarget } from '../components/FilePreviewModal';
import type { UKeyDownloadTarget } from '../components/UKeyDownloadModal';
import type {
  BidRequirementItem,
  NoticeDetail,
  NoticeFileItem,
  NoticeLotInfo,
  NoticeLotPackage,
  PortalConfig,
  PortalRoute,
  PortalUser,
  WorkbenchHandoffRequest,
} from '../types/api';
import { downloadStatusBadgeClass, formatBytes, noticeTagClass } from '../utils/format';

interface NoticeDetailPageProps {
  noticeId: number;
  user: PortalUser | null;
  config: PortalConfig | null;
  onNavigate: (route: PortalRoute) => void;
  onOpenDownloadModal: (target: UKeyDownloadTarget) => void;
  onOpenHandoffModal: (payload: WorkbenchHandoffRequest) => void;
  onOpenPreview: (target: PreviewTarget) => void;
}

const OFFICE_EXTS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'wps', 'et', 'dps']);

export const NoticeDetailPage: React.FC<NoticeDetailPageProps> = ({
  noticeId,
  user,
  config,
  onNavigate,
  onOpenDownloadModal,
  onOpenHandoffModal,
  onOpenPreview,
}) => {
  const [notice, setNotice] = useState<NoticeDetail | null>(null);
  const [lots, setLots] = useState<NoticeLotInfo[]>([]);
  const [canBidDl, setCanBidDl] = useState(true);
  const [bidDlReason, setBidDlReason] = useState('');
  const [files, setFiles] = useState<NoticeFileItem[]>([]);
  const [fileSearch, setFileSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeSec, setActiveSec] = useState('nd-sec-basic');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [{ notice: n }, fileRes] = await Promise.all([
        fetchPortalNoticeDetail(noticeId),
        fetchNoticeFiles(noticeId),
      ]);
      setNotice(n);
      setFiles(fileRes.files || []);

      if (user) {
        const lotInfo = await fetchNoticeLotInfoAuthed(noticeId);
        setLots(lotInfo.lots || []);
        setCanBidDl(Boolean(lotInfo.can_bid_dl));
        setBidDlReason(lotInfo.bid_dl_reason || '');
      } else {
        // 访客模式：调用原公开接口 /lots + /requirements 并在前端合并展示
        const [lotsRes, reqRes] = await Promise.all([
          fetchNoticeLotsPublic(noticeId),
          fetchNoticeRequirements(noticeId),
        ]);
        const reqMap = new Map<string, BidRequirementItem>();
        (reqRes.requirements || []).forEach((r) => {
          if (r.lot_code && r.contract_package) {
            reqMap.set(`${r.lot_code}::${r.contract_package}`, r);
          }
        });
        const mergedLots = (lotsRes.lots || []).map((lot) => ({
          ...lot,
          packages: (lot.packages || []).map((pkg) => {
            const matched = reqMap.get(`${lot.lot_code}::${pkg.package_name}`);
            return matched
              ? {
                  ...pkg,
                  bidder_type: matched.bidder_type || lot.bidder_type,
                  performance_requirement: matched.performance_requirement,
                  license_requirement: matched.license_requirement,
                  test_report_requirement: matched.test_report_requirement,
                  qualification_requirement: matched.qualification_requirement,
                  other_requirement: matched.other_requirement,
                }
              : pkg;
          }),
        }));
        setLots(mergedLots);
        setCanBidDl(!n.ended && n.notice_type_name === '招标公告');
        setBidDlReason(
          n.ended
            ? '招标文件获取已截止'
            : n.notice_type_name !== '招标公告'
            ? '非招标公告，不支持标书下载'
            : '',
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载公告详情失败');
    } finally {
      setLoading(false);
    }
  }, [noticeId, user]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredFiles = useMemo(() => {
    const kw = fileSearch.trim().toLowerCase();
    if (!kw) return files;
    return files.filter((f) => f.name.toLowerCase().includes(kw));
  }, [files, fileSearch]);

  const totalPkgCount = useMemo(
    () => lots.reduce((acc, l) => acc + Math.max(l.package_count || 0, l.packages?.length || 0), 0),
    [lots],
  );

  if (loading) {
    return (
      <div className="bvp-wrap bvp-detail-loading">
        <div className="bvp-loading-line">正在加载公告详情与分标资质数据…</div>
      </div>
    );
  }

  if (error || !notice) {
    return (
      <div className="bvp-wrap bvp-detail-loading">
        <div className="bvp-banner bvp-banner--error">{error || '公告不存在'}</div>
        <button type="button" className="bvp-btn bvp-btn--secondary" onClick={() => onNavigate('notices')}>
          &larr; 返回标讯大厅
        </button>
      </div>
    );
  }

  const tocSections = [
    { id: 'nd-sec-basic', label: '基本信息' },
    { id: 'nd-sec-schedule', label: '时间与单位' },
    ...(notice.project_intro || notice.change_content || notice.win_content
      ? [{ id: 'nd-sec-intro', label: '项目介绍' }]
      : []),
    { id: 'nd-sec-lots', label: '分标与包要求' },
    { id: 'nd-sec-files', label: '招标文件' },
  ];

  const scrollToSection = (id: string) => {
    setActiveSec(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const triggerDownload = (lot?: NoticeLotInfo, pkg?: NoticeLotPackage, batchAll = false) => {
    onOpenDownloadModal({
      notice_id: notice.notice_id,
      project_code: notice.project_code,
      project_name: notice.project_name,
      notice_type_name: notice.notice_type_name,
      ended: notice.ended,
      lot_id: lot?.id ?? null,
      lot_code: lot?.lot_code || '',
      lot_name: lot?.lot_name || '',
      package_name: pkg?.package_name || '',
      batch_all_lots: batchAll,
    });
  };

  const triggerBid = (lot?: NoticeLotInfo, pkg?: NoticeLotPackage) => {
    const latestDl = lot?.dl_tasks?.[0];
    onOpenHandoffModal({
      notice_id: notice.notice_id,
      lot_id: lot?.id ?? null,
      lot_code: lot?.lot_code || '',
      lot_name: lot?.lot_name || '',
      package_name: pkg?.package_name || '',
      bid_download_task_id: latestDl?.id ?? null,
      unzip_task_id: latestDl?.unzip_task_id ?? null,
    });
  };

  const handleOpenFilePreview = (f: NoticeFileItem) => {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    const onlyOfficeUrl =
      config?.onlyoffice_configured && OFFICE_EXTS.has(ext)
        ? buildNoticeFilePreviewUrl(notice.notice_id, f.path, f.name)
        : undefined;
    onOpenPreview({
      title: f.name,
      rawUrl: buildNoticeFileRawUrl(notice.notice_id, f.path, f.name),
      downloadUrl: buildNoticeFileDownloadUrl(notice.notice_id, f.path, f.name),
      onlyOfficeUrl,
    });
  };

  return (
    <div className="bvp-nd-page">
      <div className="bvp-wrap">
        <div className="bvp-nd-topbar">
          <button
            type="button"
            className="bvp-link-btn"
            onClick={() => onNavigate('notices')}
          >
            &larr; 返回标讯大厅
          </button>
          {user?.is_super_admin && (
            <span className="bvp-tiny">系统管理员为只读视图，发起标书下载请切换企业账号</span>
          )}
        </div>

        <div className="bvp-nd-layout">
          <aside className="bvp-nd-toc" aria-label="公告详情章节目录">
            <div className="bvp-nd-toc-head">章节导航</div>
            {tocSections.map((sec, idx) => (
              <button
                key={sec.id}
                type="button"
                className={activeSec === sec.id ? 'is-active' : ''}
                onClick={() => scrollToSection(sec.id)}
              >
                <span>{String(idx + 1).padStart(2, '0')}</span>
                {sec.label}
              </button>
            ))}
          </aside>

          <div className="bvp-nd-main">
            {/* 1. 基本信息 */}
            <section className="bvp-nd-card" id="nd-sec-basic">
              <div className="bvp-nd-title-row">
                <h1>{notice.project_name}</h1>
                <div className="bvp-nd-badges">
                  <span className={`bvp-notice-tag ${noticeTagClass(notice.notice_type_name)}`}>
                    {notice.notice_type_name || '其他'}
                  </span>
                  <span className={`bvp-pill-state ${notice.ended ? 'is-ended' : 'is-ongoing'}`}>
                    {notice.ended ? '已截止' : '进行中'}
                  </span>
                </div>
              </div>

              <div className="bvp-nd-stats-grid">
                <div className="bvp-stat-box">
                  <strong className="bvp-mono">{notice.project_code || '-'}</strong>
                  <span>项目编号 (project_code)</span>
                </div>
                <div className="bvp-stat-box">
                  <strong>{notice.purchase_type || '-'}</strong>
                  <span>采购类型 (purchase_type)</span>
                </div>
                <div className="bvp-stat-box">
                  <strong>{notice.pay_mode_name || '-'}</strong>
                  <span>支付方式 (pay_mode_name)</span>
                </div>
                <div className="bvp-stat-box">
                  <strong className="bvp-mono">{notice.publish_time || '-'}</strong>
                  <span>发布时间 (publish_time)</span>
                </div>
              </div>
            </section>

            {/* 2. 时间与单位 */}
            <section className="bvp-nd-card" id="nd-sec-schedule">
              <h2>时间与单位</h2>
              <div className="bvp-two-col">
                <div>
                  <h3>时间安排</h3>
                  <ul className="bvp-timeline">
                    <li className="is-active">
                      <time>{notice.publish_time || '待定'}</time>
                      <span>公告发布</span>
                    </li>
                    <li className={!notice.ended ? 'is-active' : ''}>
                      <time>
                        {notice.bid_doc_sell_start || '-'} 至 {notice.bid_doc_sell_end || '-'}
                      </time>
                      <span>招标文件获取起止（{notice.ended ? '已截止' : '进行中'}）</span>
                    </li>
                    <li>
                      <time>{notice.open_bid_time || '待定'}</time>
                      <span>投标截止 / 开标时间</span>
                    </li>
                  </ul>
                </div>

                <div>
                  <h3>涉及单位与地点</h3>
                  <dl className="bvp-info-dl">
                    <div>
                      <dt>招标人</dt>
                      <dd>{notice.bid_org || notice.publish_org_name || '-'}</dd>
                    </div>
                    <div>
                      <dt>招标代理</dt>
                      <dd>{notice.bid_agent || '-'}</dd>
                    </div>
                    <div>
                      <dt>公告 ID</dt>
                      <dd className="bvp-mono">{notice.notice_id}</dd>
                    </div>
                    <div>
                      <dt>发布平台</dt>
                      <dd>{notice.publish_org_name || '-'}</dd>
                    </div>
                    {notice.open_bid_addr && (
                      <div>
                        <dt>开标地点</dt>
                        <dd>{notice.open_bid_addr}</dd>
                      </div>
                    )}
                    {notice.bid_agent_addr && (
                      <div>
                        <dt>代理地址</dt>
                        <dd>{notice.bid_agent_addr}</dd>
                      </div>
                    )}
                  </dl>
                </div>
              </div>

              {(notice.contact || notice.tel || notice.email) && (
                <div className="bvp-contact-strip">
                  {notice.contact && <span>联系人：{notice.contact}</span>}
                  {notice.tel && <span>电话：{notice.tel}</span>}
                  {notice.email && <span>邮箱：{notice.email}</span>}
                </div>
              )}
            </section>

            {/* 3. 项目介绍 */}
            {(notice.project_intro || notice.change_content || notice.win_content) && (
              <section className="bvp-nd-card" id="nd-sec-intro">
                <h2>项目介绍</h2>
                {notice.project_intro && (
                  <div className="bvp-intro-text">{notice.project_intro}</div>
                )}
                {notice.change_content && (
                  <div className="bvp-intro-text">{notice.change_content}</div>
                )}
                {notice.win_content && (
                  <div className="bvp-intro-text">{notice.win_content}</div>
                )}
              </section>
            )}

            {/* 4. 分标与逐包资质要求 */}
            <section className="bvp-nd-card" id="nd-sec-lots">
              <div className="bvp-sec-head">
                <h2>分标信息与资质要求细节</h2>
                <span className="bvp-muted">
                  共 {lots.length} 个分标 · {totalPkgCount} 个标包
                </span>
              </div>

              {notice.scan && (
                <>
                  <div className="bvp-nd-stats-grid is-3">
                    <div className="bvp-stat-box">
                      <strong>{notice.scan.general_qual_type || '-'}</strong>
                      <span>通用资格要求</span>
                    </div>
                    <div className="bvp-stat-box">
                      <strong>{notice.scan.agent_policy || '-'}</strong>
                      <span>投标主体与代理政策</span>
                    </div>
                    <div className="bvp-stat-box">
                      <strong className="bvp-mono">{notice.bid_doc_sell_end || '-'}</strong>
                      <span>标书获取截止</span>
                    </div>
                  </div>
                  {(notice.scan.agent_policy_text || notice.scan.general_qual_text) && (
                    <div className="bvp-banner bvp-banner--warn">
                      <strong>准入与政策摘要：</strong>
                      {notice.scan.agent_policy_text || notice.scan.general_qual_text}
                    </div>
                  )}
                </>
              )}

              {lots.length === 0 ? (
                <div className="bvp-empty-box">
                  <h4>暂无结构化分标数据</h4>
                  <p>该公告尚未完成程序化扫描或附件不含货物清单，可先查看下方公开公告附件。</p>
                </div>
              ) : (
                <div className="bvp-pkg-table-wrap">
                  <table className="bvp-table bvp-pkg-table">
                    <thead>
                      <tr>
                        <th style={{ width: 175 }}>分标编号 / 名称</th>
                        <th>分包与专用资质要求</th>
                        <th style={{ width: 130 }}>投标人类型</th>
                        <th style={{ width: 195 }}>交货期 / 需求单位</th>
                        <th style={{ width: 140 }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lots.map((lot) => {
                        const pkgs = lot.packages && lot.packages.length ? lot.packages : [null];
                        return pkgs.map((pkg, idx) => (
                          <tr key={`${lot.lot_code}-${pkg?.id ?? idx}`}>
                            {idx === 0 && (
                              <td rowSpan={pkgs.length} className="bvp-lot-cell">
                                <code className="bvp-code">{lot.lot_code || '-'}</code>
                                <div className="bvp-lot-name">{lot.lot_name || '-'}</div>
                                <div className="bvp-tiny">
                                  {lot.voltage_levels ? `${lot.voltage_levels} · ` : ''}
                                  {lot.package_count || lot.packages?.length || 0} 个标包
                                </div>
                                {lot.dl_tasks && lot.dl_tasks.length > 0 && (
                                  <div className="bvp-lot-tasks">
                                    {lot.dl_tasks.map((dt) => (
                                      <span
                                        key={dt.id}
                                        className={`bvp-status-pill ${downloadStatusBadgeClass(dt.status)}`}
                                      >
                                        任务 #{dt.id} ({dt.status})
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                            )}
                            <td>
                              {pkg ? (
                                <div className="bvp-pkg-detail">
                                  <strong>
                                    {pkg.package_name}
                                    {pkg.sub_package_code ? ` (${pkg.sub_package_code})` : ''}
                                  </strong>
                                  {pkg.qualification_requirement && (
                                    <p>
                                      <span>专用资质：</span>
                                      {pkg.qualification_requirement}
                                    </p>
                                  )}
                                  {pkg.test_report_requirement && (
                                    <p>
                                      <span>检测报告：</span>
                                      {pkg.test_report_requirement}
                                    </p>
                                  )}
                                  {pkg.performance_requirement && (
                                    <p>
                                      <span>同类业绩：</span>
                                      {pkg.performance_requirement}
                                    </p>
                                  )}
                                  {pkg.license_requirement && (
                                    <p>
                                      <span>许可授权：</span>
                                      {pkg.license_requirement}
                                    </p>
                                  )}
                                  {pkg.other_requirement && (
                                    <p>
                                      <span>其他要求：</span>
                                      {pkg.other_requirement}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <span className="bvp-muted">暂无分包明细（按整分标处理）</span>
                              )}
                            </td>
                            <td>{pkg?.bidder_type || lot.bidder_type || '-'}</td>
                            <td>
                              <div className="bvp-tiny">
                                {pkg?.delivery_start || pkg?.delivery_end ? (
                                  <div>
                                    交货：{pkg.delivery_start || '?'} ~ {pkg.delivery_end || '?'}
                                  </div>
                                ) : null}
                                {pkg?.item_count ? <div>物资行数：{pkg.item_count} 行</div> : null}
                                {pkg?.project_units && pkg.project_units.length > 0 ? (
                                  <div>单位：{pkg.project_units.join('、')}</div>
                                ) : null}
                                {!pkg && lot.procurement_info && <div>{lot.procurement_info}</div>}
                              </div>
                            </td>
                            <td>
                              <div className="bvp-pkg-ops">
                                <button
                                  type="button"
                                  className="bvp-btn bvp-btn--primary bvp-btn--xs"
                                  onClick={() => triggerBid(lot, pkg || undefined)}
                                >
                                  去投标
                                </button>
                                <button
                                  type="button"
                                  className="bvp-btn bvp-btn--outline bvp-btn--xs"
                                  disabled={!canBidDl}
                                  title={bidDlReason || '通过 UKey 下载助手拉取招标文件'}
                                  onClick={() => triggerDownload(lot, pkg || undefined, false)}
                                >
                                  下载并解压
                                </button>
                              </div>
                            </td>
                          </tr>
                        ));
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* 5. 招标文件双入口 */}
            <section className="bvp-nd-card" id="nd-sec-files">
              <div className="bvp-sec-head">
                <h2>招标文件</h2>
                <div className="bvp-file-toolbar">
                  <input
                    type="search"
                    value={fileSearch}
                    onChange={(e) => setFileSearch(e.target.value)}
                    placeholder="搜索公开附件文件名…"
                  />
                  {files.length > 0 && (
                    <a
                      href={buildNoticeDownloadAllUrl(notice.notice_id)}
                      className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                    >
                      打包下载公开附件
                    </a>
                  )}
                </div>
              </div>

              <div className="bvp-file-group">
                <div className="bvp-file-group-head">
                  <strong>入口一：公开招标公告文件（已同步爬取 · 免插钥匙）</strong>
                  <span>来自 GET /api/notices/{notice.notice_id}/files</span>
                </div>
                {filteredFiles.length === 0 ? (
                  <div className="bvp-file-empty">暂无匹配的公开附件</div>
                ) : (
                  <ul className="bvp-file-list">
                    {filteredFiles.map((f) => (
                      <li key={f.path}>
                        <div className="bvp-file-name">
                          <span>{f.name}</span>
                          <small>{formatBytes(f.size)}</small>
                        </div>
                        <div className="bvp-file-acts">
                          <span className="bvp-file-badge is-pub">公开文件 · 免钥匙</span>
                          <button
                            type="button"
                            className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                            onClick={() => handleOpenFilePreview(f)}
                          >
                            预览
                          </button>
                          <a
                            href={buildNoticeFileDownloadUrl(notice.notice_id, f.path, f.name)}
                            className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                          >
                            下载
                          </a>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="bvp-file-group">
                <div className="bvp-file-group-head">
                  <strong>入口二：国网 ECP 完整采购/招标文件包（需电子钥匙 UKey）</strong>
                  <span>由 bidbot 桌面下载助手领单拉取并回传自动解压</span>
                </div>
                <ul className="bvp-file-list">
                  <li>
                    <div className="bvp-file-name">
                      <span>
                        {notice.project_code ? `${notice.project_code}_` : ''}
                        {notice.project_name}（全部分标完整招标文件包）
                      </span>
                      <small>含招标主文、技术规范书、报价清单等</small>
                    </div>
                    <div className="bvp-file-acts">
                      <span className="bvp-file-badge is-ukey">采购文件包 · 需 UKey</span>
                      <button
                        type="button"
                        className="bvp-btn bvp-btn--primary bvp-btn--xs"
                        disabled={!canBidDl}
                        title={bidDlReason || '按全部分标批量派发 UKey 下载任务'}
                        onClick={() => triggerDownload(undefined, undefined, true)}
                      >
                        {canBidDl ? 'UKey 批量下载并解压' : bidDlReason || '不可下载'}
                      </button>
                    </div>
                  </li>
                </ul>
              </div>

              <div className="bvp-nd-foot-meta">
                入库时间：{notice.created_at || '-'} · 最近同步：{notice.updated_at || '-'}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
