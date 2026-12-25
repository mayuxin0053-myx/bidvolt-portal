import type { ClientInstaller } from '../lib/clientInstaller';
import React, { useMemo, useState } from 'react';
import {
  createLocalDownloadTask,
  isNewerVersion,
  localFailure,
  openLocalFolder,
  supportsPortalCreditCode,
} from '../api/ukey';
import { NO_LOTS, supportsMultiLot, UPGRADE_DOWNLOAD } from '../lib/lotSelection';
import type { useDownloadRecords } from '../lib/useDownloadRecords';
import { ProtoIcon } from '../components/ProtoIcons';
import type {
  BidbotBridgeStatus,
  LocalDownloadTask,
  PortalRoute,
  WorkbenchHandoffRequest,
} from '../types/api';

interface DownloadExtractPageProps {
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
  onNavigate: (route: PortalRoute, params?: { noticeId?: number }) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

function getStatusBadge({ status, error_msg, message, stage }: LocalDownloadTask) {
  if (status === 'completed') {
    return { text: '已解压到本地', className: 'bv-308h-status is-done' };
  }
  if (status === 'running') {
    return { text: '下载解压中…', className: 'bv-308h-status is-running' };
  }
  if (status === 'pending') {
    return { text: '本机排队中', className: 'bv-308h-status is-pending' };
  }
  const interrupted = ['interrupted', 'disconnected', '连接中断'].includes(status) ||
    (status === 'failed' && [error_msg, message, stage].some((text) => text?.includes('连接中断')));
  if (interrupted || ['failed', 'error', '下载失败'].includes(status)) {
    return {
      text: interrupted ? '连接中断' : '下载失败',
      className: 'bv-308h-status is-failed',
      retryable: true,
    };
  }
  return { text: status || '处理中', className: 'bv-308h-status' };
}

export const DownloadExtractPage: React.FC<DownloadExtractPageProps> = ({
  installer,
  bidbotStatus,
  localTasks,
  loading,
  records,
  onRefreshTasks,
  onOpenBidbotSettings,
  onInstallOrConfigureBidbot,
  onEnsureBidbotConfigured,
  onOpenBidFromLocalTask,
  onNavigate,
  onNotify,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const latestPublishedVersion = installer.version;
  const version = bidbotStatus.version || latestPublishedVersion;
  const hasUpgrade = Boolean(
    bidbotStatus.reachable &&
      bidbotStatus.version &&
      latestPublishedVersion &&
      isNewerVersion(bidbotStatus.version, latestPublishedVersion),
  );

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return localTasks;
    return localTasks.filter((t) => {
      const filesText = (t.files || []).map((f) => f.path || f.rel_path || f.name).join(' ');
      return [
        t.notice_title,
        t.project_code,
        ...(t.lots || []).map(lot => lot.lot_code + ' ' + lot.lot_name),
        t.lot_code,
        t.lot_name,
        t.package_name,
        t.stage,
        t.output_dir,
        filesText,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [localTasks, searchQuery]);

  const toggleExpand = (taskId: string) => {
    setExpandedKeys((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  };

  const handleOpenRootFolder = async () => {
    setOpeningId('__root__');
    try {
      await openLocalFolder({ open_root: true });
      onNotify('已打开文件目录', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '打开本地保存目录失败', 'error');
    } finally {
      setOpeningId(null);
    }
  };

  const handleOpenTaskFolder = async (task: LocalDownloadTask) => {
    setOpeningId(task.task_id);
    try {
      const res = await openLocalFolder({ task_id: task.task_id });
      onNotify(`已打开项目文件夹：${res.path}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '打开本地文件夹失败', 'error');
    } finally {
      setOpeningId(null);
    }
  };

  const handleRetryLocal = (task: LocalDownloadTask) => {
    if (retryingId !== null) return;
    onEnsureBidbotConfigured(async creator => {
      setRetryingId(task.task_id);
      try {
        const multi = (task.lots?.length || 0) > 1;
        if (multi && !supportsMultiLot(creator, 'multi_lot_download')) {
          onNotify(UPGRADE_DOWNLOAD, 'info');
          return;
        }
        if (multi ? task.lots?.some(lot => !lot.lot_name?.trim()) : !task.lot_name?.trim()) {
          onNotify(NO_LOTS, 'info');
          return;
        }
        const createdTask = await createLocalDownloadTask({
          notice_id: task.notice_id,
          project_code: task.project_code,
          notice_title: task.notice_title,
          ...(multi ? { lots: task.lots } : {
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
      } finally {
        setRetryingId(null);
      }
    });
  };

  const helperOk = bidbotStatus.reachable && bidbotStatus.configured;
  const helperStatusText = helperOk ? '已运行' : bidbotStatus.reachable ? '待配置' : '未启动';

  return (
    <div className="bv260-dl-page bvp-tools-page bvp-tools-downloads" id="bv260-dl-extract-page">
      <style>{`
        @keyframes bvDownloadSpin { to { transform: rotate(360deg); } }
        #bv260-refresh-local-btn:disabled svg, #bv260-dl-grid .bv-download-retry[aria-busy="true"] svg {
          animation: bvDownloadSpin 1s linear infinite;
        }
        #bv260-dl-grid .bv-download-retry {
          display: inline-flex; align-items: center; justify-content: center;
          width: 34px; height: 34px; color: #DC2626; border-radius: 50%;
        }
        #bv260-dl-grid .bv-download-retry:hover { background: #FEF2F2; }
        #bv260-dl-grid .bv260-row-ops button {
          height: 34px; padding: 0 9px; border-radius: 6px;
          font-size: 13px; font-weight: 500; line-height: 1; text-decoration: none;
        }
        #bv260-dl-grid .bv260-btn--detail { background: #fff; border: 1px solid #D4E3E0; color: #364B4F; }
        #bv260-dl-grid .bv260-btn--detail:hover { background: #f2fbf9; border-color: #9fc7c0; color: #0b5d56; }
        #bv260-dl-grid .bv260-btn--bid { background: #0F766E; border: 1px solid #0F766E; color: #fff; }
        #bv260-dl-grid .bv260-btn--bid:hover { background: #0d5e57; border-color: #0d5e57; }
      `}</style>
      <div className="bvp-tools-workbar">
        <div className="bvp-tools-controls">
          <div className="bvp-tools-device">
            <ProtoIcon name="download" size={16} />
            弈举投标助手{version && ` v${version}`}
            <span id="bvp-tools-helper" className={helperOk ? 'is-ready' : undefined}>
              {helperStatusText}
            </span>
          </div>
          <button type="button" id="bvp-tools-installer" onClick={onInstallOrConfigureBidbot}>
            <ProtoIcon name="download" size={14} />
            {hasUpgrade ? `更新至 v${latestPublishedVersion}` : '下载弈举投标助手'}
          </button>
        </div>
        <div className="bvp-tools-controls">
          <button
            type="button"
            id="bvp-tools-open-root"
            disabled={!bidbotStatus.reachable || openingId !== null}
            onClick={() => void handleOpenRootFolder()}
          >
            <ProtoIcon name="folder" size={14} />
            打开文件目录
          </button>
          <button type="button" id="bv260-page-settings-btn" onClick={onOpenBidbotSettings}>
            <ProtoIcon name="settings" size={14} />
            助手设置
          </button>
        </div>
      </div>

      <div className="bv260-dl-head">
        <div className="bv-bucket-head-title-row">
          <h2 className="bv260-dl-title">已下载招标文件（自动解压）</h2>
          <span className="bv-bucket-head-badge" id="bv260-dl-count">
            {localTasks.length}
          </span>
        </div>

        <div className="bv260-dl-tools">
          <div className="bv260-dl-search-wrap">
            <ProtoIcon name="search" size={14} />
            <input
              type="text"
              className="bv260-dl-search"
              id="bv260-dl-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索项目名称 / 编号 / 已解压文件…"
            />
          </div>
          <button
            type="button"
            className="bv260-btn bv260-btn--detail"
            id="bv260-refresh-local-btn"
            title="刷新进度"
            aria-label="刷新进度"
            style={{ width: 34, height: 34, padding: 0 }}
            disabled={loading}
            onClick={onRefreshTasks}
          >
            <ProtoIcon name="refresh" size={14} />
          </button>
        </div>
      </div>

      {records.needsCode && (
        <form key={JSON.stringify([bidbotStatus.enterprise_name, bidbotStatus.user_name, bidbotStatus.credit_code_masked])}
          className="bvp-tools-workbar" onSubmit={event => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem('credit_code') as HTMLInputElement;
            if (!records.confirm(input.value)) {
              input.setCustomValidity('请核对 18 位统一社会信用代码及当前助手企业。');
              input.reportValidity();
            }
          }}>
          <div>
            <strong>{bidbotStatus.enterprise_name} · 下载记录待登记</strong>
            <div>
              补填后将向运营平台登记本页下载结果。浏览器不保存完整代码，跳过不影响下载和投标。
              {!supportsPortalCreditCode(bidbotStatus) && '升级弈举投标助手至 v1.1.3 可自动完成登记，无需手动填写。'}
            </div>
          </div>
          <div className="bvp-tools-controls">
            <input name="credit_code" type="text" autoComplete="off" spellCheck={false} required maxLength={18}
              aria-label="企业统一社会信用代码" placeholder="18 位统一社会信用代码"
              className="bv260-dl-search" onInput={e => e.currentTarget.setCustomValidity('')} />
            <button type="submit">登记下载记录</button>
          </div>
        </form>
      )}
      {records.hasError && (
        <div className="bvp-tools-workbar" role="status">
          下载记录未确认，不影响本地文件和投标。
          <button type="button" className="bv260-btn bv260-btn--detail" onClick={records.retry}>重新登记</button>
        </div>
      )}

      <div className="bv260-dl-grid" id="bv260-dl-grid">
        {!bidbotStatus.reachable ? (
          <div className="bv-308h-empty">
            请先安装并启动弈举投标助手，再刷新下载进度。
          </div>
        ) : !bidbotStatus.configured && localTasks.length === 0 ? (
          <div className="bv-308h-empty">
            弈举投标助手已运行，请点击上方「助手设置」完成本机配置。
          </div>
        ) : loading && localTasks.length === 0 ? (
          <div className="bv-308h-empty">正在读取本机下载与解压进度…</div>
        ) : filteredTasks.length === 0 ? (
          <div className="bv-308h-empty">
            <div>
              {localTasks.length > 0
                ? '未找到匹配的本机已下载招标文件'
                : '本机暂无已下载招标文件。'}
            </div>
            {localTasks.length === 0 && (
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onNavigate('notices')}
                >
                  前往国网标讯大厅
                </button>
              </div>
            )}
          </div>
        ) : (
          <table className="bv-308h-table">
            <colgroup>
              <col />
              <col width="140" />
              <col width="156" />
              <col width="150" />
              <col width="200" />
            </colgroup>
            <thead>
              <tr>
                <th>项目 / 标包信息</th>
                <th>本地解压文件</th>
                <th>更新时间</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredTasks.map((task) => {
                const expanded = Boolean(expandedKeys[task.task_id]);
                const badge = getStatusBadge(task);
                const lots = task.lots || [];
                const lotMeta = lots.length > 1
                  ? `${lots.length} 个分标 · ${task.archives?.length || 0} 个原包 · ${lots.map(l => l.lot_code + ' ' + l.lot_name).join('、')}`
                  : [task.lot_code, task.lot_name, task.package_name].filter(Boolean).join(' / ');
                const timeText = String(
                  task.completed_at || task.started_at || task.created_at || '—',
                ).slice(0, 16);
                const files = Array.isArray(task.files) ? task.files : [];
                const isDone = task.status === 'completed';

                return (
                  <React.Fragment key={task.task_id}>
                    <tr data-local-task-id={task.task_id}>
                      <td>
                        <button
                          type="button"
                          className="bv-308h-name"
                          aria-expanded={expanded}
                          onClick={() => toggleExpand(task.task_id)}
                        >
                          <span className="bv-308h-arrow">{expanded ? '▾' : '▸'}</span>
                          {task.notice_title || task.project_code}
                        </button>
                        <div className="bv-308h-meta">
                          <code>{task.project_code || '—'}</code>
                          <span title={lotMeta}>{lotMeta || '整标采购文件包'}</span>
                        </div>
                        {task.status === 'running' || task.status === 'pending' ? (
                          <div className="bvp-local-stage-note">当前阶段：{task.progress_text || task.stage || task.message}</div>
                        ) : badge.retryable && task.error_msg && task.error_msg !== badge.text ? (
                          <div className="bvp-local-stage-note is-err">失败原因：{localFailure(task.error_msg, '请检查助手设置中的保存路径后重试。')}</div>
                        ) : null}
                      </td>

                      <td>
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => toggleExpand(task.task_id)}
                        >
                          {isDone
                            ? `${task.file_count} 份 · ${task.total_size_text || '—'}`
                            : badge.retryable
                              ? '未解压'
                              : '处理中…'}
                        </button>
                      </td>

                      <td>{timeText}</td>

                      <td>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <span className={badge.className}>{badge.text}</span>
                          {badge.retryable && (
                            <button
                              type="button"
                              className="bv-download-retry"
                              title="重新下载"
                              aria-label="重新下载"
                              disabled={retryingId !== null}
                              aria-busy={retryingId === task.task_id}
                              onClick={() => handleRetryLocal(task)}
                            >
                              <ProtoIcon name="refresh" size={15} />
                            </button>
                          )}
                        </div>
                      </td>

                      <td>
                        <div className="bv260-row-ops">
                          <button
                            type="button"
                            className="bv260-btn bv260-btn--detail"
                            onClick={() => {
                              if (task.notice_id && Number.isSafeInteger(task.notice_id) && task.notice_id > 0) {
                                onNavigate('notice_detail', { noticeId: task.notice_id });
                              } else {
                                toggleExpand(task.task_id);
                              }
                            }}
                          >
                            查看详情
                          </button>
                          <button
                            type="button"
                            className="bv260-btn bv260-btn--bid"
                            onClick={() => onOpenBidFromLocalTask(task)}
                          >
                            去投标
                          </button>
                        </div>
                      </td>
                    </tr>

                    {expanded && (
                      <tr className="bv-308h-detail">
                        <td colSpan={5}>
                          <div className="bv-308h-panel">
                            {isDone && task.output_dir && (
                              <div className="bvp-local-dir-row">
                                <span className="bvp-local-dir-path" title={task.output_dir}>
                                  本地目录：<code>{task.output_dir}</code>
                                </span>
                                <button
                                  type="button"
                                  className="bvp-local-dir-open-btn"
                                  disabled={openingId !== null}
                                  onClick={() => void handleOpenTaskFolder(task)}
                                >
                                  <ProtoIcon name="folder" size={13} />
                                  <span>在资源管理器中打开</span>
                                </button>
                              </div>
                            )}
                            {!isDone ? (
                              <div style={{ fontSize: 12, color: '#5b6e72', padding: '6px 4px' }}>
                                {badge.retryable
                                  ? '下载未完成，可点击状态旁红色刷新图标重新下载'
                                  : `正在处理：${task.progress_text || task.stage || task.message || '等待弈举投标助手执行'}`}
                              </div>
                            ) : files.length === 0 ? (
                              <div style={{ fontSize: 12, color: '#5b6e72', padding: '6px 4px' }}>
                                解压目录已生成，暂未扫描到子文件，请点击「在资源管理器中打开」查看。
                              </div>
                            ) : (
                              files.map((f) => (
                                <div className="bvp-local-file-row" key={f.path || f.rel_path || f.name}>
                                  <span
                                    className="bvp-local-file-name"
                                    title={f.path || f.rel_path || f.name}
                                  >
                                    {f.path || f.rel_path || f.name}
                                  </span>
                                  <span className="bvp-local-file-size">{f.size_text || '—'}</span>
                                  <span className="bvp-local-file-tag">已解压落盘</span>
                                </div>
                              ))
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
