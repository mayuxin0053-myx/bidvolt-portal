import React, { useState } from 'react';
import { ApiError } from '../api/client';
import { loginPortal } from '../api/portal';
import { ProtoIcon } from './ProtoIcons';
import type { Enterprise, PortalConfig, PortalUser } from '../types/api';

interface LoginModalProps {
  open: boolean;
  config: PortalConfig | null;
  hint?: string;
  onClose: () => void;
  onSuccess: (user: PortalUser, enterprise: Enterprise | null) => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({
  open,
  config,
  hint,
  onClose,
  onSuccess,
}) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPwd, setShowPwd] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  if (!open) return null;

  const submitLogin = async (u: string, p: string) => {
    setErrorMsg('');
    if (!u.trim() || !p) {
      setErrorMsg('请输入账号和密码');
      return;
    }
    setSubmitting(true);
    try {
      const res = await loginPortal({ username: u.trim(), password: p, remember });
      if (res.user) {
        onSuccess(res.user, res.enterprise);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : '登录失败，请检查账号密码');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitLogin(username, password);
  };

  const handleDemoFill = (u: string, p: string) => {
    setUsername(u);
    setPassword(p);
    void submitLogin(u, p);
  };

  return (
    <div className="bvp-react-dialog-backdrop" onClick={onClose}>
      <div
        className="bv-portal-auth"
        role="dialog"
        aria-modal="true"
        aria-label="登录或注册"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="bvp-auth-close-btn"
          aria-label="关闭"
          onClick={onClose}
        >
          ×
        </button>

        <div className="bv-auth-stage" data-auth-mode="login">
          <div className="bv-auth-inner">
            <aside className="bv-auth-story">
              <div className="bv-auth-story-brand">
                <img
                  src="/assets/brand-logo.png"
                  alt=""
                  style={{ width: 32, height: 32, borderRadius: 8 }}
                />
                <span>弈举智能投标 · BIDVOLT</span>
              </div>
              <h2>免费查标讯，在企业内网智能写标书</h2>
              <p>
                登录企业账号后可发起国网 ECP 标书下载与自动解压任务、管理企业已下载标书包并一键交接至内网工作台。
              </p>
              <ul className="bv-auth-story-points">
                <li>公开招标公告、分标分包与公开附件免登录免费查阅</li>
                <li>国网 UKey PIN 仅在本机桌面助手填写，网页绝不收集或保存明文口令</li>
                <li>
                  当前认证模式：
                  {config?.ops_auth_mode === 'bidvolt_ops'
                    ? '统一运维账号（bidvolt-ops）'
                    : '标讯平台本地企业会话'}
                </li>
              </ul>
            </aside>

            <section className="bv-auth-card" aria-label="企业账号登录">
              <div className="bv-auth-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  className="bv-auth-tab-btn is-active"
                  aria-selected="true"
                >
                  企业账号登录
                </button>
              </div>

              {hint && (
                <div
                  className="bv-auth-continuation"
                  style={{
                    marginBottom: 14,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#f0fdfa',
                    border: '1px solid #99f6e4',
                    color: '#0f766e',
                    fontSize: 13,
                  }}
                >
                  {hint}
                </div>
              )}

              {errorMsg && (
                <div
                  id="login-error-box"
                  role="alert"
                  style={{
                    marginBottom: 12,
                    padding: '9px 12px',
                    borderRadius: 8,
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#b91c1c',
                    fontSize: 13,
                  }}
                >
                  {errorMsg}
                </div>
              )}

              <form
                method="POST"
                className="bv-auth-form auth-form"
                id="copilot-login-form"
                noValidate
                onSubmit={handleSubmit}
              >
                <div className="bv-auth-field">
                  <label className="bv-auth-label" htmlFor="bv-login-username">
                    账号 / 企业邮箱
                  </label>
                  <div className="bv-auth-input-wrap">
                    <span className="bv-auth-field-icon">
                      <ProtoIcon name="user" size={16} />
                    </span>
                    <input
                      type="text"
                      id="bv-login-username"
                      name="username"
                      autoComplete="username"
                      required
                      placeholder="请输入企业账号（如 zhanggong）"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                    />
                  </div>
                </div>

                <div className="bv-auth-field">
                  <label className="bv-auth-label" htmlFor="bv-login-password">
                    密码
                  </label>
                  <div className="bv-auth-input-wrap">
                    <span className="bv-auth-field-icon">
                      <ProtoIcon name="lock" size={16} />
                    </span>
                    <input
                      type={showPwd ? 'text' : 'password'}
                      id="bv-login-password"
                      name="password"
                      autoComplete="current-password"
                      required
                      placeholder="请输入登录密码"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="bv-auth-eye-btn"
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPwd((v) => !v)}
                    >
                      <ProtoIcon name={showPwd ? 'eye' : 'eyeOff'} size={15} />
                    </button>
                  </div>
                </div>

                <div className="bv-auth-options-row">
                  <label className="bv-auth-remember" htmlFor="bv-login-remember">
                    <input
                      type="checkbox"
                      id="bv-login-remember"
                      name="remember"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                    />
                    <span>记住登录状态</span>
                  </label>
                </div>

                <button
                  type="submit"
                  className="bv-auth-submit-btn"
                  id="login-submit-btn"
                  disabled={submitting}
                >
                  {submitting ? '正在登录…' : '登录'}
                </button>

                <div className="bv-auth-demo-zone" aria-label="演示账号快捷登录">
                  <div className="bv-auth-demo-label">
                    本地演示账号快捷登录（点击即填入并调用真实后端 /api/portal/login）
                  </div>
                  <div className="bv-auth-demo-row copilot-demo-pills">
                    <button
                      type="button"
                      className="copilot-demo-pill bv-auth-demo-pill"
                      onClick={() => handleDemoFill('zhanggong', 'Demo@2026')}
                    >
                      张工 &middot; 企业管理员
                    </button>
                    <button
                      type="button"
                      className="copilot-demo-pill bv-auth-demo-pill"
                      onClick={() => handleDemoFill('linzhou', 'Demo@2026')}
                    >
                      林舟 &middot; 投标员
                    </button>
                  </div>
                </div>
              </form>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
