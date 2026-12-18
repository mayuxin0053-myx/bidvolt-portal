import React, { useEffect, useState } from 'react';

export interface PreviewTarget {
  title: string;
  rawUrl: string;
  downloadUrl: string;
  onlyOfficeUrl?: string;
}

interface FilePreviewModalProps {
  target: PreviewTarget | null;
  onClose: () => void;
}

const TEXT_EXTS = new Set(['txt', 'md', 'json', 'xml', 'csv', 'log', 'ini', 'cfg', 'yml', 'yaml']);
const IMG_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({ target, onClose }) => {
  const [textContent, setTextContent] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const ext = (target?.title.split('.').pop() || '').toLowerCase();
  const isText = TEXT_EXTS.has(ext);
  const isPdf = ext === 'pdf';
  const isImage = IMG_EXTS.has(ext);

  useEffect(() => {
    if (!target || !isText) {
      setTextContent('');
      setErr('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErr('');
    fetch(target.rawUrl, { credentials: 'include' })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      })
      .then((t) => {
        if (!cancelled) setTextContent(t);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : '加载预览失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [target, isText]);

  if (!target) return null;

  return (
    <div className="bvp-modal-overlay" role="dialog" aria-modal="true" aria-label={target.title}>
      <div className="bvp-modal bvp-modal--lg">
        <div className="bvp-modal-head">
          <div className="bvp-modal-title-group">
            <div>
              <h3>{target.title}</h3>
              <p>在线文件预览（数据来自后端真实文件接口）</p>
            </div>
          </div>
          <div className="bvp-preview-head-acts">
            {target.onlyOfficeUrl && (
              <a
                href={target.onlyOfficeUrl}
                target="_blank"
                rel="noreferrer"
                className="bvp-btn bvp-btn--secondary bvp-btn--xs"
              >
                OnlyOffice 预览
              </a>
            )}
            <a href={target.downloadUrl} className="bvp-btn bvp-btn--primary bvp-btn--xs">
              下载原件
            </a>
            <button type="button" className="bvp-modal-close" onClick={onClose} aria-label="关闭">
              &times;
            </button>
          </div>
        </div>

        <div className="bvp-preview-body">
          {isText ? (
            loading ? (
              <div className="bvp-loading-line">正在读取文本内容…</div>
            ) : err ? (
              <div className="bvp-banner bvp-banner--error">读取失败：{err}</div>
            ) : (
              <pre className="bvp-preview-pre">{textContent}</pre>
            )
          ) : isPdf ? (
            <iframe title={target.title} src={target.rawUrl} className="bvp-preview-frame" />
          ) : isImage ? (
            <div className="bvp-preview-img-wrap">
              <img src={target.rawUrl} alt={target.title} />
            </div>
          ) : (
            <div className="bvp-empty-box">
              <h4>该文件类型（.{ext || '未知'}）需使用 OnlyOffice 或下载到本地查看</h4>
              <p>后端已完整保留 OnlyOffice 预览路由；若尚未部署 OnlyOffice 服务，可直接下载原文件到本地查阅。</p>
              <a href={target.downloadUrl} className="bvp-btn bvp-btn--primary">
                直接下载原件
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
