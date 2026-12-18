import React, { useRef, useState } from 'react';
import { saveWorkbenchUrl } from '../api/ukey';
import type {
  BidbotBridgeStatus,
  PortalConfig,
  PortalRoute,
  PortalStats,
} from '../types/api';

interface WorkbenchPageProps {
  config: PortalConfig | null;
  bidbotStatus: BidbotBridgeStatus;
  workbenchUrl: string;
  stats: PortalStats | null;
  bidTaskCount: number;
  onChangeWorkbenchUrl: (url: string) => void;
  onNavigate: (route: PortalRoute) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

const HUB_CARDS: Array<[string, string, string, string]> = [
  [
    '标讯智能监控',
    '跟踪招标公告，免费免登录下载并自动解压到本地。',
    '条招标公告',
    'M3 4h18v13H3zM8 21h8M12 17v4M6 12l4-4 4 4 4-5',
  ],
  [
    '标书智能撰写',
    '导入本地已解压招标文件，解析要求并智能撰写标书。',
    '内网工作站',
    'M12 4H4v16h16v-8M9 15l1-4L19 2l3 3-9 9z',
  ],
  [
    '标书智能审核',
    '逐条核查否决项，对照评分细则智能复核标书。',
    '内网工作站',
    'M7 3h10v4H7zM7 5H4v16h16V5h-3M8 14l3 3 5-6',
  ],
  [
    '企业资料',
    '维护资质、产品、厂家、业绩和人员档案。',
    '企业私有库',
    'M2 6h8l2 2h10v12H2zM2 11h20',
  ],
  [
    '训练平台',
    '标注招投标样本，管理模型训练与版本。',
    '内网工作站',
    'M2 8l10-5 10 5-10 5zM6 11v6l6 3 6-3v-6M22 8v8',
  ],
  [
    '系统管理',
    '管理员工账号与用量，查看工作站本机运行状态。',
    '内网工作站',
    'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  ],
];

const iconSvg = (path: string, size = 17) => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={path} />
  </svg>
);

export const WorkbenchPage: React.FC<WorkbenchPageProps> = ({
  config,
  bidbotStatus,
  workbenchUrl,
  stats,
  bidTaskCount,
  onChangeWorkbenchUrl,
  onNavigate,
  onNotify,
}) => {
  const [boxInput, setBoxInput] = useState(workbenchUrl);
  const [moduleModal, setModuleModal] = useState<{ title: string } | null>(null);
  const boxInputRef = useRef<HTMLInputElement>(null);

  const normalizedUrl = (
    boxInput.trim() ||
    workbenchUrl ||
    config?.workbench_default_url ||
    'http://127.0.0.1:8000'
  ).trim();

  const handleSaveAddress = (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^https?:\/\/.+/i.test(normalizedUrl)) {
      onNotify('请填写以 http:// 或 https:// 开头的企业内网工作站地址', 'error');
      return;
    }
    saveWorkbenchUrl(normalizedUrl);
    onChangeWorkbenchUrl(normalizedUrl);
    onNotify(`已保存企业内网工作站地址：${normalizedUrl}`, 'success');
  };

  const openWorkstationInNewTab = () => {
    if (/^https?:\/\/.+/i.test(normalizedUrl)) {
      saveWorkbenchUrl(normalizedUrl);
      onChangeWorkbenchUrl(normalizedUrl);
      window.open(normalizedUrl, '_blank', 'noopener,noreferrer');
    } else {
      onNotify('请先填写有效的企业内网工作站地址', 'error');
    }
    setModuleModal(null);
  };

  const identityLabel =
    bidbotStatus.reachable && bidbotStatus.configured
      ? `${bidbotStatus.enterprise_name || bidbotStatus.user_name} · 企业内网写标书工作站`
      : '弈举投标工作站部署在企业内网，与官网免费查标讯、下载解压完全独立';

  return (
    <div className="bvp-wbl-page">
      <div className="bvp-wbl-home-shell">
        <div className="bvp-wbl-home-top">
          <button
            type="button"
            className="bvp-wbl-exit"
            onClick={() => onNavigate('product')}
          >
            了解弈举投标工作站机型 →
          </button>
        </div>

        <div className="bvp-wbl-home-main">
          <div className="bvp-wbl-home-hero">
            <div className="bvp-wbl-home-eyebrow">
              <img
                className="bvp-wbl-home-eyebrow-logo"
                src="/assets/brand-logo.png"
                alt=""
              />
              弈举智能投标
            </div>
            <h1 className="bvp-wbl-home-title">智能投标工作台</h1>
            <p className="bvp-wbl-home-sub">{identityLabel}</p>

            <form
              className="bvp-wbl-addr-bar"
              onSubmit={handleSaveAddress}
              style={{
                marginTop: 14,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <input
                ref={boxInputRef}
                id="bvp-wbl-box"
                type="text"
                value={boxInput}
                onChange={(e) => setBoxInput(e.target.value)}
                placeholder="企业内网工作站地址，如 http://192.168.1.88:8000"
                style={{
                  width: 320,
                  maxWidth: '100%',
                  height: 36,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: '1px solid #cbd8d5',
                  background: '#ffffff',
                  color: '#142120',
                  fontSize: 13,
                }}
              />
              <button
                type="submit"
                className="btn btn-secondary btn-sm"
                style={{ height: 36 }}
              >
                保存内网地址
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ height: 36 }}
                onClick={openWorkstationInNewTab}
              >
                前往企业内网工作台 ↗
              </button>
            </form>
          </div>

          <div className="bvp-wbl-home-grid6">
            {HUB_CARDS.map(([label, desc, metric, path], i) => {
              const displayMetric =
                i === 0
                  ? `${stats?.notice_count ?? 0} ${metric}`
                  : i === 1 && bidTaskCount > 0
                    ? `${bidTaskCount} 份本机已解压`
                    : metric;
              return (
                <button
                  key={label}
                  type="button"
                  className="bvp-wbl-entry-card"
                  data-module={i}
                  onClick={() => {
                    if (i === 0) {
                      onNavigate('notices');
                    } else {
                      setModuleModal({ title: label });
                    }
                  }}
                >
                  <div className="bvp-wbl-entry-top">
                    <span className="bvp-wbl-entry-icon">{iconSvg(path, 20)}</span>
                  </div>
                  <div className="bvp-wbl-entry-title">{label}</div>
                  <p className="bvp-wbl-entry-desc">{desc}</p>
                  <div className="bvp-wbl-entry-foot">
                    <span className="bvp-wbl-entry-metric">
                      <i className="bvp-wbl-metric-dot" />
                      {displayMetric}
                    </span>
                    <span className="bvp-wbl-entry-arrow">
                      {iconSvg('M9 5l7 7-7 7', 16)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {moduleModal && (
        <div
          className="bvp-react-dialog-backdrop"
          onClick={() => setModuleModal(null)}
        >
          <dialog
            open
            className="bv-308h-confirm bvp-wbl-dialog"
            aria-label={moduleModal.title}
            onClick={(e) => e.stopPropagation()}
          >
            <strong>{moduleModal.title}</strong>
            <p>
              将跳转至企业内网弈举投标工作站（{normalizedUrl}）的「{moduleModal.title}」模块继续操作。
            </p>
            <form
              method="dialog"
              onSubmit={(e) => {
                e.preventDefault();
                openWorkstationInNewTab();
              }}
            >
              <button type="button" onClick={() => setModuleModal(null)}>
                返回
              </button>
              <button type="submit">打开工作站</button>
            </form>
          </dialog>
        </div>
      )}
    </div>
  );
};
