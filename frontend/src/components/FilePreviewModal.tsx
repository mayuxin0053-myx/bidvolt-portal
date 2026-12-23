import React, { useEffect, useState } from 'react';

export interface PreviewTarget {
  title: string;
  rawUrl: string;
  downloadUrl: string;
  fileSize?: string;
}

interface FilePreviewModalProps {
  target: PreviewTarget | null;
  onClose: () => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({ target, onClose }) => {
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const ext = target?.title.split('.').pop()?.toLowerCase() || '';
  const isPdf = ext === 'pdf';
  const isImage = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext);
  const isText = ['txt', 'md', 'json', 'csv', 'xml', 'log', 'toml', 'html'].includes(ext);

  useEffect(() => {
    if (!target || !isText) {
      setTextContent(null);
      return;
    }
    let active = true;
    setLoading(true);
    fetch(target.rawUrl, { credentials: 'include' })
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((txt) => {
        if (active) setTextContent(txt);
      })
      .catch(() => {
        if (active) setTextContent('暂无法在线读取该文件内容，请点击右上角「下载原件」查看。');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [target, isText]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  if (!target) return null;

  return (
    <div
      id="copilot-doc-preview-modal"
      className="copilot-preview-overlay"
      style={{ display: 'flex' }}
      onClick={onClose}
    >
      <div
        style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="copilot-preview-topbar">
          <div className="copilot-preview-topbar-left">
            <span className="copilot-preview-badge">{(ext || 'DOC').toUpperCase()}</span>
            <span className="copilot-preview-title">
              {target.title}
              {target.fileSize ? `（${target.fileSize}）` : ''}
            </span>
          </div>
          <div className="copilot-preview-actions">
            <a
              href={target.downloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary btn-sm"
            >
              下载原件
            </a>
            <button type="button" className="btn btn-secondary btn-sm copilot-preview-close" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div className="copilot-preview-body">
          {isPdf ? (
            <iframe
              title={target.title}
              src={target.rawUrl}
              style={{ width: '100%', height: '100%', border: 0, background: '#fff' }}
            />
          ) : isImage ? (
            <div style={{ textAlign: 'center', padding: 24 }}>
              <img
                src={target.rawUrl}
                alt={target.title}
                style={{ maxWidth: '100%', maxHeight: '80vh', borderRadius: 6 }}
              />
            </div>
          ) : isText ? (
            <div className="copilot-preview-paper">
              {loading ? (
                <p>正在加载文本内容…</p>
              ) : (
                <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13 }}>
                  {textContent}
                </pre>
              )}
            </div>
          ) : (
            <div className="copilot-preview-paper" style={{ textAlign: 'center', padding: 48 }}>
              <h3>{target.title}</h3>
              <p style={{ color: '#4e605e', margin: '12px 0 20px' }}>
                当前格式（.{(ext || 'file').toUpperCase()}）需配置 OnlyOffice 或下载到本地使用 Office 打开预览。
              </p>
              <a
                href={target.downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary btn-sm"
              >
                下载原件
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
