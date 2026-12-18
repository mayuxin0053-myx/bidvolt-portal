import React, { useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { loginPortal } from '../api/portal';
import { saveWorkbenchUrl } from '../api/ukey';
import type {
  Enterprise,
  PortalConfig,
  PortalRoute,
  PortalStats,
  PortalUser,
} from '../types/api';

interface WorkbenchPageProps {
  user: PortalUser | null;
  enterprise: Enterprise | null;
  config: PortalConfig | null;
  workbenchUrl: string;
  stats: PortalStats | null;
  bidTaskCount: number;
  onChangeWorkbenchUrl: (url: string) => void;
  onLoginSuccess: (user: PortalUser, enterprise: Enterprise | null) => void;
  onLogout: () => void;
  onNavigate: (route: PortalRoute) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

const HUB_CARDS: Array<[string, string, string, string]> = [
  [
    '标讯智能监控',
    '跟踪招标公告，下载并解压招标文件。',
    '条招标公告',
    'M3 4h18v13H3zM8 21h8M12 17v4M6 12l4-4 4 4 4-5',
  ],
  [
    '标书智能撰写',
    '解析招标要求，准备投标资料并在线撰写。',
    '内网工作站',
    'M12 4H4v16h16v-8M9 15l1-4L19 2l3 3-9 9z',
  ],
  [
    '标书智能审核',
    '逐条核查否决项，对照评分细则复核标书。',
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
    '管理员工账号与用量，查看本机运行状态。',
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
  user,
  enterprise,
  config,
  workbenchUrl,
  stats,
  bidTaskCount,
  onChangeWorkbenchUrl,
  onLoginSuccess,
  onLogout,
  onNavigate,
  onNotify,
}) => {
  const [account, setAccount] = useState('zhanggong');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [boxInput, setBoxInput] = useState(workbenchUrl);
  const [boxDirty, setBoxDirty] = useState(false);
  const [errors, setErrors] = useState<{ account?: string; pwd?: string; box?: string }>({});
  const [submitting, setSubmitting] = useState(false);
  const [moduleModal, setModuleModal] = useState<{ title: string } | null>(null);

  const boxInputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextErr: { account?: string; pwd?: string; box?: string } = {};
    if (!account.trim()) nextErr.account = '请填写账号';
    if (!password.trim()) nextErr.pwd = '请填写密码';
    if (!boxInput.trim()) nextErr.box = '请填写工作站地址';
    setErrors(nextErr);
    if (Object.keys(nextErr).length > 0) return;

    const cleanBox = boxInput.trim();
    saveWorkbenchUrl(cleanBox);
    onChangeWorkbenchUrl(cleanBox);
    setBoxDirty(false);

    setSubmitting(true);
    try {
      const res = await loginPortal({
        username: account.trim(),
        password,
        remember: true,
      });
      if (res.user) {
        onLoginSuccess(res.user, res.enterprise);
      }
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : '登录失败，请核对账号与密码（演示账号 zhanggong / Demo@2026）';
      setErrors({ pwd: msg });
      onNotify(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const openWorkstationInNewTab = () => {
    const target = (workbenchUrl || config?.workbench_default_url || 'http://127.0.0.1:8000').trim();
    window.open(target, '_blank', 'noopener,noreferrer');
    setModuleModal(null);
  };

  if (!user) {
    return (
      <div className="bvp-wbl-page">
        <div className="bvp-wbl-login-shell">
          <form noValidate className="bvp-wbl-login-card" onSubmit={(e) => void handleSubmit(e)}>
            <div className="bvp-wbl-login-brand">
              <img className="bvp-wbl-login-logo" src="/assets/brand-logo.png" alt="" />
              <strong>弈举智能投标</strong>
            </div>

            <div className="bvp-wbl-login-field">
              <label className="bvp-wbl-login-label" htmlFor="bvp-wbl-account">
                账号
              </label>
              <div className="bvp-wbl-login-input-wrap">
                <span className="bvp-wbl-fi">
                  {iconSvg('M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0')}
                </span>
                <input
                  required
                  id="bvp-wbl-account"
                  name="account"
                  type="text"
                  value={account}
                  placeholder="请输入企业账号（演示：zhanggong）"
                  aria-invalid={Boolean(errors.account)}
                  onChange={(e) => {
                    setAccount(e.target.value);
                    if (errors.account) setErrors((p) => ({ ...p, account: undefined }));
                  }}
                />
              </div>
              <div className="bvp-wbl-error" id="bvp-wbl-account-error" role="alert">
                {errors.account || ''}
              </div>
            </div>

            <div className="bvp-wbl-login-field">
              <label className="bvp-wbl-login-label" htmlFor="bvp-wbl-pwd">
                密码
              </label>
              <div className="bvp-wbl-login-input-wrap">
                <span className="bvp-wbl-fi">
                  {iconSvg('M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3')}
                </span>
                <input
                  required
                  id="bvp-wbl-pwd"
                  name="pwd"
                  type={showPwd ? 'text' : 'password'}
                  value={password}
                  placeholder="请输入密码（演示：Demo@2026）"
                  aria-invalid={Boolean(errors.pwd)}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errors.pwd) setErrors((p) => ({ ...p, pwd: undefined }));
                  }}
                />
                <button
                  type="button"
                  className="bvp-wbl-inp-act"
                  aria-label="显示或隐藏密码"
                  onClick={() => setShowPwd((v) => !v)}
                >
                  {iconSvg('M2 12Q12-3 22 12Q12 27 2 12M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0')}
                </button>
              </div>
              <div className="bvp-wbl-error" id="bvp-wbl-pwd-error" role="alert">
                {errors.pwd || ''}
              </div>
            </div>

            <div className="bvp-wbl-login-field">
              <label className="bvp-wbl-login-label" htmlFor="bvp-wbl-box">
                连接工作站地址
              </label>
              <div className="bvp-wbl-login-input-wrap">
                <span className="bvp-wbl-fi">
                  {iconSvg('M3 4h18v7H3zM3 14h18v6H3zM7 7h1M7 17h1')}
                </span>
                <input
                  ref={boxInputRef}
                  required
                  id="bvp-wbl-box"
                  name="box"
                  type="text"
                  value={boxInput}
                  aria-invalid={Boolean(errors.box)}
                  onChange={(e) => {
                    setBoxInput(e.target.value);
                    setBoxDirty(true);
                    if (errors.box) setErrors((p) => ({ ...p, box: undefined }));
                  }}
                />
                <span className="bvp-wbl-box-status" data-pending={boxDirty ? '' : undefined}>
                  {boxDirty ? '待连接' : '已配置'}
                </span>
                <button
                  type="button"
                  className="bvp-wbl-inp-act"
                  aria-label="切换工作站地址"
                  onClick={() => {
                    boxInputRef.current?.focus();
                    boxInputRef.current?.select();
                  }}
                >
                  {iconSvg('M4 7h16l-4-4M20 17H4l4 4')}
                </button>
              </div>
              <div className="bvp-wbl-error" id="bvp-wbl-box-error" role="alert">
                {errors.box || ''}
              </div>
            </div>

            <button type="submit" className="bvp-wbl-submit" disabled={submitting}>
              {submitting ? '正在登录…' : '登录工作台'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="bvp-wbl-page">
      <div className="bvp-wbl-home-shell">
        <div className="bvp-wbl-home-top">
          <button type="button" className="bvp-wbl-exit" onClick={onLogout}>
            退出工作台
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
            <p className="bvp-wbl-home-sub">
              {enterprise?.name || `${user.display_name || user.username} · 工作站地址 ${workbenchUrl}`}
            </p>
          </div>

          <div className="bvp-wbl-home-grid6">
            {HUB_CARDS.map(([label, desc, metric, path], i) => {
              const displayMetric =
                i === 0
                  ? `${stats?.notice_count ?? 0} ${metric}`
                  : i === 1 && bidTaskCount > 0
                    ? `${bidTaskCount} 条已关联任务`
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
              将跳转至企业内网弈举投标工作站（{workbenchUrl}）的「{moduleModal.title}」模块继续操作。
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
