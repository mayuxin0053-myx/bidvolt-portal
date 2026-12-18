import React, { useMemo, useRef, useState } from 'react';
import {
  createLocalDownloadTask,
  extractLocalArchiveViaBidbot,
  isNewerVersion,
  openLocalFolder,
} from '../api/ukey';
import { ProtoIcon } from '../components/ProtoIcons';
import type {
  BidbotBridgeStatus,
  LocalDownloadTask,
  PortalConfig,
  PortalRoute,
  UKeyProbeResult,
  WorkbenchHandoffRequest,
} from '../types/api';

interface DownloadExtractPageProps {
  config: PortalConfig | null;
  ukeyProbe: UKeyProbeResult | null;
  bidbotStatus: BidbotBridgeStatus;
  probing: boolean;
  localTasks: LocalDownloadTask[];
  downloadDir: string;
  loading: boolean;
  onRecheckUKey: () => void;
  onRefreshTasks: () => void;
  onOpenBidbotSettings: () => void;
  onInstallOrConfigureBidbot: () => void;
  onEnsureBidbotConfigured: (onReady: () => void) => void;
  onOpenHandoff: (payload: WorkbenchHandoffRequest) => void;
  onNavigate: (route: PortalRoute) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

function getStatusBadge(status: string): { text: string; className: string } {
  if (status === 'completed') {
    return { text: '已解压到本地', className: 'bv-308h-status is-done' };
  }
  if (status === 'running') {
    return { text: '下载解压中…', className: 'bv-308h-status is-running' };
  }
  if (status === 'pending') {
    return { text: '本机排队中', className: 'bv-308h-status is-pending' };
  }
  if (status === 'failed') {
    return { text: '下载失败', className: 'bv-308h-status is-failed' };
  }
  return { text: status || '处理中', className: 'bv-308h-status' };
}

export const DownloadExtractPage: React.FC<DownloadExtractPageProps> = ({
  config,
  ukeyProbe,
  bidbotStatus,
  probing,
  localTasks,
  downloadDir,
  loading,
  onRecheckUKey,
  onRefreshTasks,
  onOpenBidbotSettings,
  onInstallOrConfigureBidbot,
  onEnsureBidbotConfigured,
  onOpenHandoff,
  onNavigate,
  onNotify,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [extractingLocal, setExtractingLocal] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const latestPublishedVersion = config?.latest_client?.file_available
    ? config.latest_client.version
    : '';
  const version = latestPublishedVersion || bidbotStatus.version || config?.latest_client?.version || '1.0.4';
  const hasUpgrade = Boolean(
    bidbotStatus.reachable &&
      bidbotStatus.version &&
      latestPublishedVersion &&
      isNewerVersion(bidbotStatus.version, latestPublishedVersion),
  );
  const effectiveSaveDir =
    downloadDir ||
    bidbotStatus.download_dir ||
    bidbotStatus.default_download_dir ||
    '下载\\弈举招标文件';

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return localTasks;
    return localTasks.filter((t) => {
      const filesText = (t.files || []).map((f) => f.path || f.rel_path || f.name).join(' ');
      return [
        t.notice_title,
        t.project_code,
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
      const res = await openLocalFolder({ open_root: true });
      onNotify(`已打开本地标书保存目录：${res.path}`, 'success');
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

  const handleLocalZipSelected = async (file: File) => {
    setExtractingLocal(true);
    try {
      const task = await extractLocalArchiveViaBidbot(file);
      onNotify(
        `已在本机自动解压 ${task.file_count} 份文件至「${task.output_dir}」`,
        'success',
      );
      setSearchQuery('');
      setExpandedKeys((prev) => ({ ...prev, [task.task_id]: true }));
      onRefreshTasks();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '本地解压压缩包失败', 'error');
    } finally {
      setExtractingLocal(false);
    }
  };

  const handleImportLocalZipClick = () => {
    if (!bidbotStatus.reachable) {
      onInstallOrConfigureBidbot();
      return;
    }
    fileInputRef.current?.click();
  };

  const handleRetryLocal = (task: LocalDownloadTask) => {
    onEnsureBidbotConfigured(async () => {
      setRetryingId(task.task_id);
      try {
        await createLocalDownloadTask({
          notice_id: task.notice_id,
          project_code: task.project_code,
          notice_title: task.notice_title,
          lot_code: task.lot_code,
          lot_name: task.lot_name,
          package_name: task.package_name,
          packages: task.packages,
        });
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
  const helperStatusText = bidbotStatus.reachable
    ? bidbotStatus.configured
      ? '本机直连就绪'
      : '待完成配置'
    : ukeyProbe?.daemonReachable
      ? '中间件已就绪'
      : '未检测到本机助手';
  const keyStatusText = probing
    ? '检测中…'
    : ukeyProbe?.ukeyDetected
      ? `已插接（${ukeyProbe.certSubject.split(',')[0]}）`
      : '未检测到电子钥匙';

  return (
    <div className="bv260-dl-page bvp-tools-page bvp-tools-downloads" id="bv260-dl-extract-page">
      <div className="bvp-tools-workbar">
        <div className="bvp-tools-device">
          <ProtoIcon name="download" size={16} />
          Windows 标书下载助手 v{version}{' '}
          <span id="bvp-tools-helper" data-ok={helperOk ? '1' : undefined}>
            {helperStatusText}
          </span>
          {hasUpgrade && (
            <span
              className="bvp-ukey-status-tag"
              style={{ marginTop: 0, marginLeft: 6 }}
              title={`本机当前版本 v${bidbotStatus.version}，点击右侧下载安装包覆盖升级`}
            >
              发现新版本 v{latestPublishedVersion}
            </span>
          )}
        </div>

        <div>
          <div className="bvp-tools-device">
            <ProtoIcon name="key" size={16} />
            UKey 电子钥匙{' '}
            <span id="bvp-tools-key" data-ok={ukeyProbe?.ukeyDetected ? '1' : undefined}>
              {keyStatusText}
            </span>
            <span id="bv261-tab-ukey-slot">
              <button
                type="button"
                className="bv261-mini-btn"
                style={{ marginLeft: 8 }}
                disabled={probing}
                onClick={onRecheckUKey}
              >
                <ProtoIcon name="refresh" size={12} />
                <span>{probing ? '检测中' : '重新检测'}</span>
              </button>
            </span>
          </div>
          <p>本机直连下载并自动解压，无需配置 Web 服务</p>
        </div>

        <div className="bvp-tools-controls">
          <button
            type="button"
            id="bvp-tools-open-root"
            disabled={!bidbotStatus.reachable || openingId === '__root__'}
            onClick={() => void handleOpenRootFolder()}
          >
            <ProtoIcon name="folder" size={14} />
            打开保存目录
          </button>
          <button
            type="button"
            id="bv260-page-settings-btn"
            title="打开本机投标助手配置窗口（可修改标书保存路径）"
            onClick={onOpenBidbotSettings}
          >
            <ProtoIcon name="settings" size={14} />
            修改保存路径 / UKey
          </button>
          <button
            type="button"
            id="bvp-tools-installer"
            onClick={onInstallOrConfigureBidbot}
          >
            <ProtoIcon name="download" size={14} />
            {hasUpgrade ? `下载新版安装包 v${latestPublishedVersion}` : '下载助手安装包'}
          </button>
        </div>
      </div>

      <div className="bvp-local-path-bar" id="bv260-save-path-bar">
        <div className="bvp-local-path-info">
          <ProtoIcon name="folder" size={15} />
          <span className="bvp-local-path-lbl">当前标书保存路径：</span>
          <code className="bvp-local-path-val" title={effectiveSaveDir}>
            {effectiveSaveDir}
          </code>
        </div>
        <div className="bvp-local-path-acts">
          <button
            type="button"
            className="bv261-mini-btn"
            onClick={onOpenBidbotSettings}
          >
            <ProtoIcon name="settings" size={12} />
            <span>修改保存路径</span>
          </button>
          <button
            type="button"
            className="bv261-mini-btn bv261-mini-btn--accent"
            disabled={!bidbotStatus.reachable || openingId === '__root__'}
            onClick={() => void handleOpenRootFolder()}
          >
            <ProtoIcon name="external" size={12} />
            <span>打开本地目录</span>
          </button>
        </div>
      </div>

      <div className="bv260-dl-head">
        <div className="bv-bucket-head-left">
          <span className="bv-bucket-head-icon">
            <ProtoIcon name="inbox" size={18} />
          </span>
          <div>
            <div className="bv-bucket-head-title-row">
              <h2 className="bv260-dl-title">已下载招标文件（自动解压到本地）</h2>
              <span className="bv-bucket-head-badge" id="bv260-dl-count">
                {localTasks.length}
              </span>
            </div>
            <p className="bv-aux-meta" style={{ margin: '2px 0 0' }}>
              通过本机 UKey 认证拉取后直接递归解压至本地文件夹，无需上传云端或二次下载。
            </p>
          </div>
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
          <input
            ref={fileInputRef}
            type="file"
            id="bv260-local-zip-input"
            accept=".zip"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                void handleLocalZipSelected(f);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            className="bv260-btn bv260-btn--dl"
            id="bv260-import-zip-btn"
            style={{ height: 34, padding: '0 12px' }}
            disabled={extractingLocal}
            onClick={handleImportLocalZipClick}
          >
            <ProtoIcon name="upload" size={14} />
            <span>{extractingLocal ? '本机解压中…' : '本地解压压缩包'}</span>
          </button>
          <button
            type="button"
            className="bv260-btn bv260-btn--detail"
            id="bv260-refresh-local-btn"
            style={{ height: 34, padding: '0 12px' }}
            disabled={loading}
            onClick={onRefreshTasks}
          >
            <ProtoIcon name="refresh" size={14} />
            <span>{loading ? '刷新中…' : '刷新进度'}</span>
          </button>
        </div>
      </div>

      <div className="bv260-dl-grid" id="bv260-dl-grid">
        {!bidbotStatus.reachable ? (
          <div className="bv-308h-empty">
            <div>未检测到运行中的本地投标助手（127.0.0.1:58910），请先启动「弈举标书下载助手」。</div>
            <div style={{ marginTop: 12, display: 'flex', gap: 10, justifyContent: 'center' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onInstallOrConfigureBidbot}
              >
                下载 / 启动投标助手
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onRecheckUKey}
              >
                重新检测本机助手
              </button>
            </div>
          </div>
        ) : !bidbotStatus.configured && localTasks.length === 0 ? (
          <div className="bv-308h-empty">
            <div>本机投标助手已运行，完成 UKey、企业结算与保存路径配置后即可直接下载并自动解压。</div>
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onOpenBidbotSettings}
              >
                打开 UKey 与保存路径配置窗口
              </button>
            </div>
          </div>
        ) : loading && localTasks.length === 0 ? (
          <div className="bv-308h-empty">正在读取本机下载与解压进度…</div>
        ) : filteredTasks.length === 0 ? (
          <div className="bv-308h-empty">
            <div>
              {localTasks.length > 0
                ? '未找到匹配的本机已下载招标文件'
                : '本机暂无已下载招标文件，可前往「标讯大厅」点击「免费下载并解压」立即拉取到本地。'}
            </div>
            {localTasks.length === 0 && (
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onNavigate('notices')}
                >
                  前往标讯大厅查找公告 →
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
              <col width="122" />
              <col width="340" />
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
                const badge = getStatusBadge(task.status);
                const lotMeta = [task.lot_code, task.lot_name, task.package_name]
                  .filter(Boolean)
                  .join(' / ');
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
                          <span>{lotMeta || '整标采购文件包'}</span>
                        </div>
                        {task.status === 'running' || task.status === 'pending' ? (
                          <div className="bvp-local-stage-note">当前阶段：{task.stage || task.message}</div>
                        ) : task.status === 'failed' && task.error_msg ? (
                          <div className="bvp-local-stage-note is-err">失败原因：{task.error_msg}</div>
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
                            : task.status === 'failed'
                              ? '未解压'
                              : '处理中…'}
                        </button>
                      </td>

                      <td>{timeText}</td>

                      <td>
                        <span className={badge.className}>{badge.text}</span>
                      </td>

                      <td>
                        <div className="bv-308h-actions">
                          {isDone && (
                            <button
                              type="button"
                              aria-expanded={expanded}
                              onClick={() => toggleExpand(task.task_id)}
                            >
                              {expanded ? '收起' : '展开'}文件
                            </button>
                          )}
                          {isDone && task.output_dir && (
                            <button
                              type="button"
                              className="bvp-open-folder-btn"
                              disabled={openingId === task.task_id}
                              onClick={() => void handleOpenTaskFolder(task)}
                            >
                              {openingId === task.task_id ? '正在打开…' : '打开本地文件夹'}
                            </button>
                          )}
                          {task.status === 'failed' && (
                            <button
                              type="button"
                              disabled={retryingId === task.task_id}
                              onClick={() => handleRetryLocal(task)}
                            >
                              {retryingId === task.task_id ? '重新推送中…' : '重新下载'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              onOpenHandoff({
                                notice_id: task.notice_id,
                                lot_code: task.lot_code,
                                lot_name: task.lot_name,
                                package_name: task.package_name,
                              })
                            }
                          >
                            去弈举工作台写标书 →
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
                                  onClick={() => void handleOpenTaskFolder(task)}
                                >
                                  <ProtoIcon name="folder" size={13} />
                                  <span>在资源管理器中打开</span>
                                </button>
                              </div>
                            )}
                            {!isDone ? (
                              <div style={{ fontSize: 12, color: '#5b6e72', padding: '6px 4px' }}>
                                {task.status === 'failed'
                                  ? `任务失败：${task.error_msg || task.message || '请检查 UKey 连接后重试'}`
                                  : `正在处理：${task.stage || task.message || '等待本机投标助手执行'}`}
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
