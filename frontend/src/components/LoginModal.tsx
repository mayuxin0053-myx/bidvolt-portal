import React, { useState } from 'react';
import { ApiError } from '../api/client';
import { loginPortal } from '../api/portal';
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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!username.trim() || !password) {
      setError('请填写用户名和密码');
      return;
    }
    setSubmitting(true);
    try {
      const res = await loginPortal({
        username: username.trim(),
        password,
        remember,
      });
      if (res.ok && res.user) {
        onSuccess(res.user, res.enterprise);
        setPassword('');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('登录请求失败，请检查后端服务是否已启动');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bvp-modal-overlay" role="dialog" aria-modal="true" aria-label="登录弈举智能投标">
      <div className="bvp-modal bvp-modal--sm">
        <div className="bvp-modal-head">
          <div className="bvp-modal-title-group">
            <img src="/assets/brand-logo.png" alt="" className="bvp-modal-logo" />
            <div>
              <h3>登录弈举标讯平台</h3>
              <p>登录后可发起 UKey 标书下载任务、查看企业解压记录并一键前往工作台</p>
            </div>
          </div>
          <button type="button" className="bvp-modal-close" onClick={onClose} aria-label="关闭">
            &times;
          </button>
        </div>

        <form className="bvp-modal-body" onSubmit={handleSubmit}>
          {hint && <div className="bvp-banner bvp-banner--info">{hint}</div>}

          <div className="bvp-field">
            <label htmlFor="login-username">账号 / 用户名</label>
            <input
              id="login-username"
              type="text"
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例如企业示范账号 zhanggong"
            />
          </div>

          <div className="bvp-field">
            <label htmlFor="login-password">密码</label>
            <input
              id="login-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入登录密码"
            />
          </div>

          <label className="bvp-checkbox">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>记住当前会话（Flask Session Cookie）</span>
          </label>

          {error && <div className="bvp-banner bvp-banner--error" role="alert">{error}</div>}

          <div className="bvp-auth-note">
            <strong>账号体系说明：</strong>
            {config?.ops_auth_mode === 'bidvolt_ops' && config.ops_auth_url ? (
              <span>
                已配置统一账号中心{' '}
                <a href={config.ops_auth_url} target="_blank" rel="noreferrer">
                  前往统一登录
                </a>
              </span>
            ) : (
              <span>
                当前使用标讯平台本地 Session 认证（与 <code>bidbot</code> 桌面下载助手共用同一套企业账号）；后续将接入总部 <code>bidvolt-ops</code> 统一账号中心。
              </span>
            )}
          </div>

          <div className="bvp-modal-actions">
            <button type="button" className="bvp-btn bvp-btn--secondary" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="bvp-btn bvp-btn--primary" disabled={submitting}>
              {submitting ? '正在登录…' : '立即登录'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
