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
  const [result, setResult] = useState<WorkbenchHandoffResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setUrlInput(workbenchUrl);
  }, [workbenchUrl]);

  useEffect(() => {
    if (!open || !requestPayload) {
      setResult(null);
      setErrorMsg('');
      return;
    }
    let active = true;
    setLoading(true);
    setErrorMsg('');
    requestWorkbenchHandoff({ ...requestPayload, workbench_url: workbenchUrl })
      .then((res) => {
        if (active) setResult(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof ApiError ? err.message : '生成一键投标交接参数失败');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, requestPayload, workbenchUrl]);

  if (!open || !requestPayload) return null;

  const h = result?.handoff;
  const infoRows: Array<[string, string]> = [];
  if (h?.project_name) infoRows.push(['项目', h.project_name]);
  if (h?.project_code) infoRows.push(['编号', h.project_code]);
  if (h?.lot_name || h?.lot_code) {
    infoRows.push(['分标', [h.lot_code, h.lot_name].filter(Boolean).join(' ')]);
  }
  if (h?.package_name) infoRows.push(['标包', h.package_name]);
  if (h) {
    infoRows.push([
      '文件',
      h.download_ready
        ? `已就绪（解压 ${h.extracted_file_count} 份文件）`
        : '尚未完成下载解压（可先前往下载或直接打开工作台）',
    ]);
  }
  if (ukeyProbe) {
    infoRows.push([
      'UKey',
      ukeyProbe.ukeyDetected
        ? `已检测到证书（${ukeyProbe.certSubject.split(',')[0]}）`
        : '未检测到本机 UKey（不影响跳转工作台）',
    ]);
  }

  const handleConfirmOpen = () => {
    const cleanUrl = urlInput.trim();
    if (cleanUrl && cleanUrl !== workbenchUrl) {
      saveWorkbenchUrl(cleanUrl);
      onChangeWorkbenchUrl(cleanUrl);
    }
    if (h?.handoff_url) {
      window.open(h.handoff_url, '_blank', 'noopener,noreferrer');
    } else {
      onGoWorkbenchPage();
    }
    onClose();
  };

  return (
    <div className="bvp-react-dialog-backdrop" onClick={onClose}>
      <dialog
        open
        className="bv-308h-confirm bvp-wbl-dialog"
        aria-label="弈举投标工作台"
        style={{ maxWidth: 480, width: 'calc(100vw - 32px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <strong>弈举投标工作台 · 一键投标交接</strong>
        <p>
          确认工作站内网地址后，将携带当前招标公告与分标分包参数跳转至 BidVolt 投标工作台开始编写标书。
        </p>

        {loading && <p>正在核验公告分标与下载解压状态…</p>}
        {errorMsg && <p style={{ color: '#b91c1c' }}>{errorMsg}</p>}

        {!loading && infoRows.length > 0 && (
          <section style={{ margin: '10px 0', fontSize: 13 }}>
            {infoRows.map(([label, value]) => (
              <p key={label} style={{ margin: '4px 0', color: '#142120' }}>
                {label}　{value}
              </p>
            ))}
          </section>
        )}

        <div style={{ margin: '12px 0' }}>
          <label
            htmlFor="handoff-workbench-url"
            style={{ display: 'block', fontSize: 12, color: '#4e605e', marginBottom: 4 }}
          >
            企业内网工作站地址（可按企业盒子 LAN IP 修改）
          </label>
          <input
            id="handoff-workbench-url"
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            style={{
              width: '100%',
              height: 36,
              padding: '0 10px',
              borderRadius: 6,
              border: '1px solid #dce4e3',
              fontSize: 13,
            }}
          />
        </div>

        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            handleConfirmOpen();
          }}
        >
          <button type="button" onClick={onClose}>
            返回门户
          </button>
          {h && !h.download_ready && h.notice_id && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onGoDownloadFirst(h.notice_id!);
              }}
            >
              先下载标书
            </button>
          )}
          <button type="submit">前往工作台</button>
        </form>
      </dialog>
    </div>
  );
};
