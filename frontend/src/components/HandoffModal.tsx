import React, { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { requestWorkbenchHandoff } from '../api/portal';
import { saveWorkbenchUrl } from '../api/ukey';
import type {
  UKeyProbeResult,
  WorkbenchHandoffRequest,
  WorkbenchHandoffResponse,
} from '../types/api';

interface HandoffModalProps {
  open: boolean;
  requestPayload: WorkbenchHandoffRequest | null;
  workbenchUrl: string;
  ukeyProbe: UKeyProbeResult | null;
  onChangeWorkbenchUrl: (url: string) => void;
  onGoDownloadFirst: (noticeId: number) => void;
  onGoWorkbenchPage: () => void;
  onClose: () => void;
}

export const HandoffModal: React.FC<HandoffModalProps> = ({
  open,
  requestPayload,
  workbenchUrl,
  ukeyProbe,
  onChangeWorkbenchUrl,
  onGoDownloadFirst,
  onGoWorkbenchPage,
  onClose,
}) => {
  const [urlInput, setUrlInput] = useState(workbenchUrl);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<WorkbenchHandoffResponse | null>(null);

  useEffect(() => {
    setUrlInput(workbenchUrl);
  }, [workbenchUrl]);

  const loadHandoff = async (targetUrl: string) => {
    if (!requestPayload) return;
    setLoading(true);
    setError('');
    try {
      const resp = await requestWorkbenchHandoff({
        ...requestPayload,
        workbench_url: targetUrl,
      });
      setResult(resp);
    } catch (err) {
      setResult(null);
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('获取投标工作台交接信息失败');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && requestPayload) {
      void loadHandoff(workbenchUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, requestPayload]);

  if (!open || !requestPayload) return null;

  const h = result?.handoff;

  const handleSaveAndRefresh = () => {
    const cleaned = urlInput.trim();
    saveWorkbenchUrl(cleaned);
    onChangeWorkbenchUrl(cleaned);
    void loadHandoff(cleaned);
  };

  const handleOpenExternal = () => {
    if (!h?.handoff_url) return;
    window.open(h.handoff_url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="bvp-modal-overlay" role="dialog" aria-modal="true" aria-label="一键投标工作台交接">
      <div className="bvp-modal">
        <div className="bvp-modal-head">
          <div className="bvp-modal-title-group">
            <img src="/assets/brand-logo.png" alt="" className="bvp-modal-logo" />
            <div>
              <h3>一键投标 · 弈举投标工作台交接</h3>
              <p>核对招标项目、UKey 标书就绪状态及目标企业工作站地址后跳转开始编制标书</p>
            </div>
          </div>
          <button type="button" className="bvp-modal-close" onClick={onClose} aria-label="关闭">
            &times;
          </button>
        </div>

        <div className="bvp-modal-body">
          {loading ? (
            <div className="bvp-loading-line">正在校验项目与标书下载状态…</div>
          ) : error ? (
            <div className="bvp-banner bvp-banner--error">{error}</div>
          ) : h ? (
            <>
              <div className="bvp-handoff-grid">
                <div className="bvp-kv">
                  <span>项目名称</span>
                  <strong>{h.project_name || '-'}</strong>
                </div>
                <div className="bvp-kv">
                  <span>项目编号</span>
                  <code>{h.project_code || '-'}</code>
                </div>
                {h.lot_name && (
                  <div className="bvp-kv">
                    <span>分标信息</span>
                    <span>
                      {h.lot_code ? `${h.lot_code} · ` : ''}
                      {h.lot_name}
                    </span>
                  </div>
                )}
                {h.package_name && (
                  <div className="bvp-kv">
                    <span>目标分包</span>
                    <span>{h.package_name}</span>
                  </div>
                )}
                <div className="bvp-kv">
                  <span>本机 UKey 状态</span>
                  <span className={ukeyProbe?.ukeyDetected ? 'text-ok' : 'text-warn'}>
                    {ukeyProbe?.ukeyDetected ? `已就绪 (${ukeyProbe.certSubject || '已读证书'})` : '未检测到本机 UKey'}
                  </span>
                </div>
                <div className="bvp-kv">
                  <span>标书下载与解压状态</span>
                  {h.download_ready ? (
                    <span className="text-ok">
                      已解压就绪（解压任务 #{h.unzip_task_id} · {h.extracted_file_count} 份文件）
                    </span>
                  ) : h.bid_download_task_id ? (
                    <span className="text-warn">
                      下载任务 #{h.bid_download_task_id} 当前状态：{h.download_status}
                    </span>
                  ) : (
                    <span className="text-muted">尚未在当前企业队列中检测到已解压标书包</span>
                  )}
                </div>
              </div>

              {!h.download_ready && h.notice_id && (
                <div className="bvp-banner bvp-banner--warn">
                  <div>
                    当前公告尚未完成 UKey 标书下载与解压。建议先通过下载助手拉取招标文件包，或直接前往工作台手动导入。
                  </div>
                  <button
                    type="button"
                    className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                    onClick={() => {
                      onClose();
                      onGoDownloadFirst(h.notice_id!);
                    }}
                  >
                    先去 UKey 下载并解压
                  </button>
                </div>
              )}

              <div className="bvp-field">
                <label htmlFor="handoff-workbench-url">目标投标工作台 / 企业内网盒子地址</label>
                <div className="bvp-inline-input">
                  <input
                    id="handoff-workbench-url"
                    type="url"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="http://192.168.x.x:8000 或线上工作台地址"
                  />
                  <button
                    type="button"
                    className="bvp-btn bvp-btn--secondary bvp-btn--sm"
                    onClick={handleSaveAndRefresh}
                  >
                    应用地址
                  </button>
                </div>
                <div className="bvp-url-preview">
                  跳转链接：<code>{h.handoff_url}</code>
                </div>
              </div>

              <div className="bvp-banner bvp-banner--info">
                <strong>跨系统联调说明：</strong>
                {result.integration_status.notice}
              </div>
            </>
          ) : null}
        </div>

        <div className="bvp-modal-foot">
          <button
            type="button"
            className="bvp-btn bvp-btn--secondary"
            onClick={() => {
              onClose();
              onGoWorkbenchPage();
            }}
          >
            前往工作台配置页
          </button>
          <div className="bvp-modal-foot-right">
            <button type="button" className="bvp-btn bvp-btn--secondary" onClick={onClose}>
              返回门户
            </button>
            <button
              type="button"
              className="bvp-btn bvp-btn--primary"
              disabled={!h?.handoff_url}
              onClick={handleOpenExternal}
            >
              打开目标投标工作台 &rarr;
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
