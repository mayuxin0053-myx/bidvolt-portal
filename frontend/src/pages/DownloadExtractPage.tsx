import React, { useMemo, useRef, useState } from 'react';
import { createLocalDownloadTask, isNewerVersion, localFailure, openLocalFolder, supportsPortalCreditCode } from '../api/ukey';
import { ProtoIcon } from '../components/ProtoIcons';
import { StationStage, useNoticeRail, type NoticeThemeProps } from '../components/NoticeControls';
import type { ClientInstaller } from '../lib/clientInstaller';
import { useFluidSlidingPill } from '../lib/fluidPhysics';
import { NO_LOTS, supportsMultiLot, UPGRADE_DOWNLOAD } from '../lib/lotSelection';
import type { useDownloadRecords } from '../lib/useDownloadRecords';
import type { BidbotBridgeStatus, LocalDownloadTask, PortalRoute } from '../types/api';

interface DownloadExtractPageProps extends NoticeThemeProps {
  installer: ClientInstaller;
  bidbotStatus: BidbotBridgeStatus;
  localTasks: LocalDownloadTask[];
  downloadDir: string;
  loading: boolean;
  records: ReturnType<typeof useDownloadRecords>;
  onRefreshTasks: () => void;
  onOpenBidbotSettings: () => void;
  onInstallOrConfigureBidbot: () => void;
  onEnsureBidbotConfigured: (onReady: (helper: BidbotBridgeStatus) => void) => void;
  onOpenBidFromLocalTask: (task: LocalDownloadTask) => void;
  onNavigate: (
    route: PortalRoute,
    params?: { noticeId?: number; section?: string; sharedFromEl?: HTMLElement | null },
  ) => void;
  onOpenBuy: (model: 'both') => void;
  onOpenVideo: () => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

type StatusFilter = 'all' | 'completed' | 'active' | 'error';

function getStatusBadge({ status, error_msg, message, stage }: LocalDownloadTask) {
  if (status === 'completed') return { text: '已解压', className: 'is-done' };
  if (status === 'running') return { text: '下载解压中', className: 'is-running' };
  if (status === 'pending') return { text: '等待处理', className: 'is-pending' };
  const interrupted = ['interrupted', 'disconnected', '连接中断'].includes(status) ||
    (status === 'failed' && [error_msg, message, stage].some((text) => text?.includes('连接中断')));
  if (interrupted || ['failed', 'error', '下载失败'].includes(status)) {
    return { text: interrupted ? '连接中断' : '下载失败', className: 'is-failed', retryable: true };
  }
  return { text: status || '处理中', className: 'is-neutral' };
}

function isErrorTask(task: LocalDownloadTask) {
  return getStatusBadge(task).retryable === true;
}

function formatTaskTime(value: string) {
  if (!value) return '—';
  const date = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return value.slice(0, 16);
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date).replace(/\//g, '-');
}

function fileMeta(file: { name?: string; path?: string; rel_path?: string; ext?: string }) {
  const path = file.rel_path || file.name || file.path || '未命名文件';
  const ext = (file.ext || path.split('.').pop() || '').toLowerCase().replace('.', '');
  if (['doc', 'docx'].includes(ext)) return { label: 'W', type: 'word', path };
  if (['xls', 'xlsx', 'csv'].includes(ext)) return { label: 'X', type: 'sheet', path };
  if (ext === 'pdf') return { label: 'PDF', type: 'pdf', path };
  if (['zip', 'rar', '7z'].includes(ext)) return { label: 'ZIP', type: 'archive', path };
  return { label: ext.slice(0, 3).toUpperCase() || 'DOC', type: 'other', path };
}

export const DownloadExtractPage: React.FC<DownloadExtractPageProps> = ({
  installer, bidbotStatus, localTasks, downloadDir, loading, records, onRefreshTasks, onOpenBidbotSettings,
  onInstallOrConfigureBidbot, onEnsureBidbotConfigured, onOpenBidFromLocalTask, onNavigate,
  theme, onOpenBuy, onOpenVideo, onNotify,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [promoCollapsed, togglePromo] = useNoticeRail('bv.downloads.promoCollapsed');

  const latestPublishedVersion = installer.version;
  const version = bidbotStatus.version || latestPublishedVersion;
  const hasUpgrade = Boolean(bidbotStatus.reachable && bidbotStatus.version && latestPublishedVersion && isNewerVersion(bidbotStatus.version, latestPublishedVersion));
  const helperOk = bidbotStatus.reachable && bidbotStatus.configured;
  const helperStatusText = helperOk ? '已运行' : bidbotStatus.reachable ? '待配置' : '未启动';
  const resolvedSaveDir = downloadDir || bidbotStatus.download_dir || bidbotStatus.default_download_dir || '';

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return localTasks.filter((task) => {
      const inStatus = statusFilter === 'all'
        || (statusFilter === 'completed' && task.status === 'completed')
        || (statusFilter === 'active' && ['running', 'pending'].includes(task.status))
        || (statusFilter === 'error' && isErrorTask(task));
      if (!inStatus) return false;
      if (!q) return true;
      const filesText = (task.files || []).map((file) => file.path || file.rel_path || file.name).join(' ');
      const lotsText = (task.lots || []).map((lot) => `${lot.lot_code} ${lot.lot_name}`).join(' ');
      return [task.notice_title, task.project_code, lotsText, task.lot_code, task.lot_name, task.package_name, task.progress_text, task.stage, task.message, task.output_dir, filesText].join(' ').toLowerCase().includes(q);
    });
  }, [localTasks, searchQuery, statusFilter]);

  const counts = useMemo(() => ({
    all: localTasks.length,
    completed: localTasks.filter((task) => task.status === 'completed').length,
    active: localTasks.filter((task) => ['running', 'pending'].includes(task.status)).length,
    error: localTasks.filter(isErrorTask).length,
  }), [localTasks]);

  const toggleExpand = (taskId: string) => setExpandedKeys((prev) => ({ ...prev, [taskId]: !prev[taskId] }));

  const handleOpenRootFolder = async () => {
    setOpeningId('__root__');
    try {
      await openLocalFolder({ open_root: true });
      onNotify('已打开文件目录', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '打开本地保存目录失败', 'error');
    } finally { setOpeningId(null); }
  };

  const handleOpenTaskFolder = async (task: LocalDownloadTask) => {
    setOpeningId(task.task_id);
    try {
      const res = await openLocalFolder({ task_id: task.task_id });
      onNotify(`已打开项目文件夹：${res.path}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '打开本地文件夹失败', 'error');
    } finally { setOpeningId(null); }
  };

  const handleRetryLocal = (task: LocalDownloadTask) => {
    if (retryingId !== null) return;
    onEnsureBidbotConfigured(async (creator) => {
      setRetryingId(task.task_id);
      try {
        const multi = (task.lots?.length || 0) > 1;
        if (multi && !supportsMultiLot(creator, 'multi_lot_download')) {
          onNotify(UPGRADE_DOWNLOAD, 'info');
          return;
        }
        if (multi ? task.lots?.some((lot) => !lot.lot_name?.trim()) : !task.lot_name?.trim()) {
          onNotify(NO_LOTS, 'info');
          return;
        }
        const createdTask = await createLocalDownloadTask({
          notice_id: task.notice_id,
          project_code: task.project_code,
          notice_title: task.notice_title,
          ...(multi
            ? { lots: task.lots }
            : {
                lot_code: task.lot_code,
                lot_name: task.lot_name,
                package_name: task.package_name,
                packages: task.packages,
                expected_package_count: task.expected_package_count,
              }),
        });
        records.track(createdTask, creator);
        onNotify(`已重新推送本机下载任务：${task.project_code}`, 'success');
        onRefreshTasks();
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '重新发起下载失败', 'error');
      } finally { setRetryingId(null); }
    });
  };

  const filterTabs: Array<[StatusFilter, string]> = [
    ['all', '全部'],
    ['completed', '已解压'],
    ['active', '进行中'],
    ...(counts.error > 0 || statusFilter === 'error' ? ([['error', '异常']] as Array<[StatusFilter, string]>) : []),
  ];
  const { containerRef: filterRowRef, thumbRef: filterThumbRef } = useFluidSlidingPill<HTMLDivElement>(
    'button.is-active',
    `${statusFilter}-${filterTabs.length}`,
  );
  const promoDownPosRef = useRef<{ x: number; y: number } | null>(null);

  return (
    <div className="bvp-de-page" id="bv260-dl-extract-page" data-theme={theme} aria-label="下载招标文件并解压">
      <div className="bvp-de-layout">
        <aside
          className={promoCollapsed ? 'bvp-de-rail' : 'bvp-de-promo'}
          aria-label="弈举工作站"
          onPointerDown={(e) => {
            promoDownPosRef.current = { x: e.clientX, y: e.clientY };
          }}
          onClick={(e) => {
            if (promoCollapsed) return;
            if ((e.target as HTMLElement | null)?.closest?.('button, a')) return;
            const down = promoDownPosRef.current;
            if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
            onNavigate('product', { section: 'pv2-act-03', sharedFromEl: e.currentTarget });
          }}
        >
          {promoCollapsed ? (
            <button
              type="button"
              className="bvp-de-promo-toggle"
              onClick={togglePromo}
              aria-expanded={false}
              aria-label="展开弈举工作站"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="m7 4-4 4 4 4m6-8-4 4 4 4" stroke="currentColor" strokeWidth="1.5" />
              </svg>
              <span>弈举工作站</span>
            </button>
          ) : (
            <div className="bvp-de-promo-inner">
              <div className="bvp-de-promo-head">
                <span className="bvp-de-promo-kicker"><i aria-hidden="true" />企业内网编标中枢</span>
                <button
                  type="button"
                  className="bvp-de-promo-toggle"
                  onClick={togglePromo}
                  aria-expanded={true}
                  aria-label="收起弈举工作站"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="m7 4-4 4 4 4m6-8-4 4 4 4" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                  <span>收起</span>
                </button>
              </div>
              <div className="bvp-de-promo-visual">
                <StationStage className="bvp-de-promo-stage" />
                <span className="bvp-de-model-hint">Mini 10~15 份并发 · Pro 30~40 份并发</span>
              </div>
              <div className="bvp-de-promo-body">
                <div className="bvp-de-promo-copy">
                  <h2>原包直传内网写标书</h2>
                  <p>免U盘拷贝 · 底价不出内网</p>
                </div>
                <ul className="bvp-de-perks" aria-label="工作站核心保障">
                  <li>点去投标后台自动静默传包</li>
                  <li>★废标红线条款逐项核验</li>
                  <li>企业资信与底价不出内网</li>
                </ul>
              </div>
              <div className="bvp-de-promo-actions">
                <button type="button" className="bvp-de-buy" onClick={() => onOpenBuy('both')}>立即选购</button>
                <button type="button" className="bvp-de-video" onClick={onOpenVideo}>
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M2 1 11 6 2 11Z" fill="currentColor" />
                  </svg>
                  观看演示
                </button>
              </div>
            </div>
          )}
        </aside>

        <section className="bvp-de-content">
          <div className="bvp-de-list-card">
            <div className="bvp-de-env-bar bvp-tools-workbar" role="region" aria-label="弈举投标助手运行状态">
              <div className="bvp-de-status-main bvp-tools-device">
                <strong className="bvp-de-assistant-name">
                  <span
                    className={`bvp-de-status-dot ${helperOk ? 'is-ready' : bidbotStatus.reachable ? 'is-pending' : 'is-offline'}`}
                    aria-hidden="true"
                  />
                  <span>弈举投标助手{bidbotStatus.reachable && version ? ` v${version}` : ''}</span>
                </strong>
                <span className={`bvp-de-env-badge ${helperOk ? 'is-ready' : bidbotStatus.reachable ? 'is-pending' : 'is-offline'}`}>
                  {helperStatusText}
                </span>
                {bidbotStatus.reachable ? (
                  resolvedSaveDir ? (
                    <button
                      type="button"
                      className="bvp-de-save-dir"
                      onClick={() => void handleOpenRootFolder()}
                      disabled={openingId !== null}
                      title={`点击打开保存目录：${resolvedSaveDir}`}
                    >
                      <ProtoIcon name="folder" size={13} />
                      <span>保存目录：{resolvedSaveDir}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="bvp-de-save-dir is-unconfigured"
                      onClick={onOpenBidbotSettings}
                      title="点击配置本地保存目录"
                    >
                      <ProtoIcon name="settings" size={13} />
                      <span>待配置保存目录</span>
                    </button>
                  )
                ) : (
                  <span className="bvp-de-env-hint">启动本机助手后自动拉取并逐层解压招标包</span>
                )}
              </div>
              <div className="bvp-de-status-actions">
                {bidbotStatus.reachable && (
                  <button
                    type="button"
                    className="bvp-de-env-btn"
                    onClick={() => void handleOpenRootFolder()}
                    disabled={openingId !== null}
                  >
                    <ProtoIcon name="folder" size={13} />打开目录
                  </button>
                )}
                <button
                  type="button"
                  id="bv260-page-settings-btn"
                  className={`bvp-de-env-btn${bidbotStatus.reachable && !bidbotStatus.configured ? ' is-accent' : ''}`}
                  onClick={onOpenBidbotSettings}
                >
                  <ProtoIcon name="settings" size={13} />助手设置
                </button>
                <button
                  type="button"
                  id="bvp-tools-installer"
                  className={`bvp-de-env-btn${!bidbotStatus.reachable || hasUpgrade ? ' is-accent' : ' is-subtle'}`}
                  onClick={onInstallOrConfigureBidbot}
                >
                  <ProtoIcon name="download" size={13} />
                  {hasUpgrade ? `更新至 v${latestPublishedVersion}` : bidbotStatus.reachable ? '重装助手' : '下载助手'}
                </button>
              </div>
              <span id="bvp-tools-helper" className="bvp-de-visually-hidden">{helperStatusText}</span>
              <button
                type="button"
                id="bvp-tools-open-root"
                className="bvp-de-visually-hidden"
                aria-label="打开文件目录"
                onClick={() => void handleOpenRootFolder()}
              />
            </div>

            {records.needsCode && (
              <form
                key={JSON.stringify([bidbotStatus.enterprise_name, bidbotStatus.user_name, bidbotStatus.credit_code_masked])}
                className="bvp-de-record-bar bvp-tools-workbar"
                onSubmit={(event) => {
                  event.preventDefault();
                  const input = event.currentTarget.elements.namedItem('credit_code') as HTMLInputElement;
                  if (!records.confirm(input.value)) {
                    input.setCustomValidity('请核对 18 位统一社会信用代码及当前助手企业。');
                    input.reportValidity();
                  }
                }}
              >
                <div className="bvp-de-record-copy">
                  <strong>{bidbotStatus.enterprise_name} · 下载记录待登记</strong>
                  <span>
                    补填后将向运营平台登记本页下载结果。浏览器不保存完整代码，跳过不影响下载和投标。
                    {!supportsPortalCreditCode(bidbotStatus) && '升级弈举投标助手至 v1.1.3 可自动完成登记，无需手动填写。'}
                  </span>
                </div>
                <div className="bvp-de-record-controls bvp-tools-controls">
                  <input
                    name="credit_code"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    maxLength={18}
                    aria-label="企业统一社会信用代码"
                    placeholder="18 位统一社会信用代码"
                    className="bvp-de-record-input bv260-dl-search"
                    onInput={(e) => e.currentTarget.setCustomValidity('')}
                  />
                  <button type="submit" className="bvp-de-env-btn is-accent">登记下载记录</button>
                </div>
              </form>
            )}
            {records.hasError && (
              <div className="bvp-de-record-bar bvp-tools-workbar" role="status">
                <span className="bvp-de-record-copy">下载记录未确认，不影响本地文件和投标。</span>
                <button type="button" className="bvp-de-env-btn bv260-btn bv260-btn--detail" onClick={records.retry}>
                  重新登记
                </button>
              </div>
            )}

            <div className="bvp-de-list-head">
              <h2>已下载与解压清单</h2>
              <div className="bvp-de-list-tools">
                <div className="bvp-de-search-wrap">
                  <ProtoIcon name="search" size={15} />
                  <input type="text" id="bv260-dl-search-input" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="搜索项目编号或解压文件名…" aria-label="搜索项目编号或解压文件名" />
                </div>
                <button type="button" className="bvp-de-icon-btn" id="bv260-refresh-local-btn" title="刷新进度" aria-label="刷新进度" disabled={loading} onClick={onRefreshTasks}>
                  <ProtoIcon name="refresh" size={15} />
                </button>
              </div>
            </div>
            <div ref={filterRowRef} className="bvp-de-filter-row bvp-lg-pill-track" role="tablist" aria-label="任务状态筛选">
              {filterTabs.map(([key, label]) => (
                <button type="button" key={key} role="tab" aria-selected={statusFilter === key} className={statusFilter === key ? 'is-active' : undefined} onClick={() => setStatusFilter(key)}>
                  {label}<span>{counts[key]}</span>
                </button>
              ))}
              <span className="bvp-lg-pill-thumb" ref={filterThumbRef} aria-hidden="true" />
            </div>

            <div className="bvp-de-grid" id="bv260-dl-grid">
              {!bidbotStatus.reachable ? <div className="bvp-de-empty"><strong>弈举投标助手尚未启动</strong><span>请先安装并启动助手，再刷新下载进度。</span><button type="button" onClick={onInstallOrConfigureBidbot}><ProtoIcon name="download" size={14} />下载弈举投标助手</button></div> : !bidbotStatus.configured && localTasks.length === 0 ? <div className="bvp-de-empty"><strong>完成本机配置后开始下载</strong><span>弈举投标助手已运行，请点击上方「助手设置」完成保存目录配置。</span><button type="button" onClick={onOpenBidbotSettings}><ProtoIcon name="settings" size={14} />打开助手设置</button></div> : loading && localTasks.length === 0 ? <div className="bvp-de-empty"><strong>正在读取本机进度</strong><span>正在同步下载与解压记录，请稍候…</span></div> : filteredTasks.length === 0 ? <div className="bvp-de-empty"><strong>{localTasks.length ? '没有匹配的下载任务' : '本机暂无已下载招标文件'}</strong><span>{localTasks.length ? '换一个关键词或状态筛选条件试试。' : '从标讯智能展厅选择项目后，下载任务会出现在这里。'}</span>{localTasks.length ? <button type="button" onClick={() => { setSearchQuery(''); setStatusFilter('all'); }}>清空筛选条件</button> : <button type="button" onClick={() => onNavigate('notices')}>前往标讯智能展厅 <ProtoIcon name="arrowRight" size={14} /></button>}</div> : (
                <table className="bvp-de-table"><colgroup><col /><col className="bvp-de-col-files" /><col className="bvp-de-col-status" /><col className="bvp-de-col-time" /><col className="bvp-de-col-actions" /></colgroup><thead><tr><th>项目 / 标包</th><th>解压文件</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead><tbody>
                  {filteredTasks.map((task) => {
                    const expanded = Boolean(expandedKeys[task.task_id]); const badge = getStatusBadge(task); const files = Array.isArray(task.files) ? task.files : []; const lots = task.lots || []; const lotMeta = lots.length > 1 ? [task.project_code ? `#${task.project_code}` : '', `${lots.length} 个分标 · ${task.archives?.length || 0} 个原包`, lots.map((l) => `${l.lot_code} ${l.lot_name}`).join('、')].filter(Boolean).join(' · ') : [task.project_code ? `#${task.project_code}` : '', task.lot_code, task.lot_name || task.package_name].filter(Boolean).join(' · '); const timeText = formatTaskTime(task.completed_at || task.started_at || task.created_at);
                    return <React.Fragment key={task.task_id}>
                      <tr data-local-task-id={task.task_id} className={expanded ? 'is-expanded' : undefined}>
                        <td data-label="项目 / 标包"><button type="button" className="bvp-de-task-name" aria-expanded={expanded} onClick={() => toggleExpand(task.task_id)}><span className="bvp-de-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span><span>{task.notice_title || task.project_code || '未命名项目'}</span></button><div className="bvp-de-task-meta" title={lotMeta}>{lotMeta || '整标采购文件包'}</div>{['running', 'pending'].includes(task.status) && <div className="bvp-de-stage-note">当前阶段：{task.progress_text || task.stage || task.message || '等待助手处理'}</div>}{badge.retryable && task.error_msg && task.error_msg !== badge.text && <div className="bvp-de-stage-note is-error">失败原因：{localFailure(task.error_msg, '请检查助手设置中的保存路径后重试。')}</div>}</td>
                        <td data-label="解压文件"><button type="button" className="bvp-de-file-count" aria-expanded={expanded} onClick={() => toggleExpand(task.task_id)}><span className="bvp-de-file-count-number">{task.status === 'completed' ? task.file_count : '—'}</span><span>{task.status === 'completed' ? `份 · ${task.total_size_text || '—'}` : badge.retryable ? '未解压' : '处理中'}</span></button></td>
                        <td data-label="状态"><div className="bvp-de-status-cell"><span className={`bvp-de-status-pill ${badge.className}`}>{badge.text}</span>{badge.retryable && <button type="button" className="bvp-de-retry" title="重新下载" aria-label="重新下载" disabled={retryingId !== null} aria-busy={retryingId === task.task_id} onClick={() => handleRetryLocal(task)}><ProtoIcon name="refresh" size={14} /></button>}</div></td>
                        <td data-label="更新时间" className="bvp-de-time">{timeText}</td><td data-label="操作"><div className="bvp-de-row-actions"><button type="button" className="bvp-de-detail-btn" onClick={() => task.notice_id && Number.isSafeInteger(task.notice_id) && task.notice_id > 0 ? onNavigate('notice_detail', { noticeId: task.notice_id }) : toggleExpand(task.task_id)}>详情</button><button type="button" className="bvp-de-bid-btn" onClick={() => onOpenBidFromLocalTask(task)}>去投标</button></div></td>
                      </tr>
                      {expanded && <tr className="bvp-de-detail-row"><td colSpan={5}><div className="bvp-de-file-drawer">{task.output_dir && <div className="bvp-de-dir-row"><span title={task.output_dir}>本地文件夹：<code>{task.output_dir}</code></span><button type="button" disabled={openingId !== null} onClick={() => void handleOpenTaskFolder(task)}><ProtoIcon name="folder" size={13} />在文件夹中打开</button></div>}{task.status !== 'completed' ? <div className="bvp-de-file-empty">{badge.retryable ? '下载未完成，可点击状态旁的刷新按钮重新下载。' : `正在处理：${task.progress_text || task.stage || task.message || '等待弈举投标助手执行'}`}</div> : files.length === 0 ? <div className="bvp-de-file-empty">解压目录已生成，暂未扫描到子文件，请点击「在文件夹中打开」查看。</div> : <div className="bvp-de-file-list">{files.map((file) => { const meta = fileMeta(file); return <div className="bvp-de-file-row" key={file.path || file.rel_path || file.name}><span className={`bvp-de-file-icon is-${meta.type}`}>{meta.label}</span><span className="bvp-de-file-path" title={file.path || file.rel_path || file.name}>{meta.path}</span><span className="bvp-de-file-size">{file.size_text || '—'}</span></div>; })}</div>}</div></td></tr>}
                    </React.Fragment>;
                  })}
                </tbody></table>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
