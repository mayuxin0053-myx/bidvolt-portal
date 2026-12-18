import React, { useEffect, useState } from 'react';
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

const WORKBENCH_CARDS = [
  {
    key: 'notices',
    title: '标讯智能监控',
    desc: '跟踪招标公告，派发 UKey 下载并自动解压招标文件。',
    route: 'notices' as PortalRoute,
    hash: '',
  },
  {
    key: 'writing',
    title: '标书智能撰写',
    desc: '解析招标要求，准备投标资料并在线撰写标书正文。',
    route: null,
    hash: '#/projects',
  },
  {
    key: 'review',
    title: '标书智能审核',
    desc: '逐条核查否决项，对照评分细则复核投标文件。',
    route: null,
    hash: '#/review',
  },
  {
    key: 'assets',
    title: '企业资料',
    desc: '维护资质、产品、厂家、业绩和人员档案库。',
    route: null,
    hash: '#/company-assets',
  },
  {
    key: 'training',
    title: '训练平台',
    desc: '标注招投标样本，管理企业专有模型训练与版本。',
    route: null,
    hash: '#/training',
  },
  {
    key: 'admin',
    title: '系统管理',
    desc: '管理员工账号与用量，查看本机工作站运行状态。',
    route: null,
    hash: '#/settings',
  },
];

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
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [boxInput, setBoxInput] = useState(workbenchUrl);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setBoxInput(workbenchUrl);
  }, [workbenchUrl]);

  const cleanBoxBase = boxInput.trim().replace(/\/+$/, '');

  const handleSaveBoxUrl = () => {
    if (!/^https?:\/\/.+/.test(cleanBoxBase)) {
      setError('请填写以 http:// 或 https:// 开头的企业工作站地址');
      return;
    }
    setError('');
    saveWorkbenchUrl(cleanBoxBase);
    onChangeWorkbenchUrl(cleanBoxBase);
    onNotify(`已保存工作站地址：${cleanBoxBase}`, 'success');
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!username.trim() || !password) {
      setError('请填写账号和密码');
      return;
    }
    if (!/^https?:\/\/.+/.test(cleanBoxBase)) {
      setError('请填写有效的工作站地址（如 http://192.168.1.100:8000）');
      return;
    }
    setSubmitting(true);
    try {
      const res = await loginPortal({
        username: username.trim(),
        password,
        remember: true,
      });
      if (res.ok && res.user) {
        saveWorkbenchUrl(cleanBoxBase);
        onChangeWorkbenchUrl(cleanBoxBase);
        onLoginSuccess(res.user, res.enterprise);
        setPassword('');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '登录失败，请检查后端服务');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenModule = (card: (typeof WORKBENCH_CARDS)[number]) => {
    if (card.route) {
      onNavigate(card.route);
      return;
    }
    if (!/^https?:\/\/.+/.test(cleanBoxBase)) {
      onNotify('请先配置有效的企业内网工作站地址', 'error');
      return;
    }
    const targetUrl = `${cleanBoxBase}/${card.hash}`;
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
    onNotify(`已在新标签页打开企业工作站「${card.title}」(${targetUrl})`, 'info');
  };

  if (!user) {
    return (
      <div className="bvp-wbl-login-shell">
        <form className="bvp-wbl-login-card" onSubmit={handleLogin} noValidate>
          <div className="bvp-wbl-login-brand">
            <img src="/assets/brand-logo.png" alt="" className="bvp-wbl-login-logo" />
            <div>
              <strong>弈举智能投标 · 工作台入口</strong>
              <p>登录后可配置本企业内网弈举投标工作站地址并一键直达各业务模块</p>
            </div>
          </div>

          <div className="bvp-field">
            <label htmlFor="wbl-account">账号 / 用户名</label>
            <input
              id="wbl-account"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例如示范账号 zhanggong"
            />
          </div>

          <div className="bvp-field">
            <label htmlFor="wbl-pwd">密码</label>
            <div className="bvp-inline-input">
              <input
                id="wbl-pwd"
                type={showPwd ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入登录密码"
              />
              <button
                type="button"
                className="bvp-btn bvp-btn--secondary bvp-btn--sm"
                onClick={() => setShowPwd((v) => !v)}
              >
                {showPwd ? '隐藏' : '显示'}
              </button>
            </div>
          </div>

          <div className="bvp-field">
            <label htmlFor="wbl-box">连接工作站地址（企业内网盒子 IP / 工作台 URL）</label>
            <input
              id="wbl-box"
              type="url"
              value={boxInput}
              onChange={(e) => setBoxInput(e.target.value)}
              placeholder="http://127.0.0.1:8000"
            />
            <span className="bvp-tiny">
              由本机浏览器保存；待接入 <code>bidvolt-ops</code> 后将自动按企业账号拉取获准盒子列表。
            </span>
          </div>

          {error && (
            <div className="bvp-banner bvp-banner--error" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="bvp-btn bvp-btn--primary bvp-btn--block" disabled={submitting}>
            {submitting ? '正在登录…' : '登录工作台'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="bvp-wbl-home-shell">
      <div className="bvp-wrap">
        <div className="bvp-wbl-home-top">
          <div className="bvp-wbl-box-bar">
            <span>当前目标工作站：</span>
            <input
              type="url"
              aria-label="目标工作站地址"
              value={boxInput}
              onChange={(e) => setBoxInput(e.target.value)}
            />
            <button type="button" className="bvp-btn bvp-btn--secondary bvp-btn--xs" onClick={handleSaveBoxUrl}>
              保存地址
            </button>
          </div>
          <button type="button" className="bvp-btn bvp-btn--secondary bvp-btn--xs" onClick={onLogout}>
            退出登录
          </button>
        </div>

        <div className="bvp-wbl-home-hero">
          <div className="bvp-wbl-eyebrow">
            <img src="/assets/brand-logo.png" alt="" />
            <span>弈举智能投标</span>
          </div>
          <h1>智能投标工作台</h1>
          <p>
            {enterprise?.name || '当前企业'} · 操作员：{user.display_name}（{user.username}）
          </p>
        </div>

        <div className="bvp-wbl-grid">
          {WORKBENCH_CARDS.map((card) => (
            <button
              key={card.key}
              type="button"
              className="bvp-wbl-card"
              onClick={() => handleOpenModule(card)}
            >
              <h3>{card.title}</h3>
              <p>{card.desc}</p>
              <div className="bvp-wbl-card-foot">
                <span>
                  {card.key === 'notices'
                    ? `${stats?.notice_count ?? 0} 条公告 · ${bidTaskCount} 条下载任务`
                    : `直达 ${cleanBoxBase || config?.workbench_default_url || '企业工作站'}`}
                </span>
                <span>&rarr;</span>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
