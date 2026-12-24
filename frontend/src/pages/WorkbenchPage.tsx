import React, { useEffect, useRef, useState } from 'react';
import { ResolveWorkstationError, resolveWorkstationByAccount } from '../api/portal';
import {
  fetchBidbotStatus,
  helperWorkbenchLogin,
  LocalBridgeError,
} from '../api/ukey';
import {
  WORKBENCH_WINDOW_NAME,
  buildWorkbenchDirectPathUrl,
  buildWorkbenchFallbackLoginUrl,
  buildWorkbenchSsoUrl,
  normalizeWorkbenchOrigin,
  openWorkbenchTab,
  rememberWorkbenchOrigin,
  type WorkbenchSession,
} from '../lib/workbenchSession';
import type { HelperLoginResponse, WorkstationCandidate } from '../types/api';
import { rememberLoginCompany, type RecoveryLogin } from '../lib/workbenchRecovery';

interface WorkbenchPageProps {
  workbenchUrl: string;
  session: WorkbenchSession | null;
  onLoginSuccess: (res: HelperLoginResponse) => void;
  onOpenWorkbenchHome: () => void;
  onSignOut: () => void;
  onInstallBidbot: () => void;
}

export const WorkbenchLogo = () => (
  <svg className="bvp-wbl-login-logo" viewBox="1721 -172.5 945 945" aria-hidden="true" fill="#fff">
    <rect x="1721" y="-172.5" width="945" height="945" rx="142" fill="#006B58" />
    <path d="M1763 31 H1952 L2066 208 L2180 31 H2369 C2299 146 2221 247 2147 352 V569 H1975 V345 Z" />
    <path d="M2414 31 H2624 V392 C2624 490 2545 569 2447 569 H2187 L2264 423 H2406 C2437 423 2452 403 2452 368 V190 H2315 Z" />
  </svg>
);

const icon = (path: string) => (
  <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={path} />
  </svg>
);

export interface WorkbenchLoginFormProps {
  initialWorkbenchUrl?: string;
  recovery?: RecoveryLogin;
  submitLabel?: string;
  disabled?: boolean;
  onLoginSuccess: (res: HelperLoginResponse) => void;
  onInstallBidbot?: () => void;
  onCancel?: () => void;
  renderActions?: (ctx: {
    submitting: boolean;
    submitLabel: string;
    disabled: boolean;
  }) => React.ReactNode;
}

export const WorkbenchLoginForm: React.FC<WorkbenchLoginFormProps> = ({
  initialWorkbenchUrl = '',
  recovery,
  submitLabel = '登录',
  disabled = false,
  onLoginSuccess,
  onInstallBidbot,
  renderActions,
}) => {
  const [account, setAccount] = useState(recovery?.username || '');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);

  // 409 ACCOUNT_AMBIGUOUS 时原地动态展开 1 个企业全称输入框（绝不做下拉联想）
  const [showCompanyField, setShowCompanyField] = useState(Boolean(recovery?.requireCompany));
  const [companyName, setCompanyName] = useState('');

  // 多台工作站候选（选定前绝不向工作站发送密码）
  const [candidates, setCandidates] = useState<WorkstationCandidate[]>(recovery?.candidates || []);
  const [selectedUrl, setSelectedUrl] = useState('');

  // 底部极小折叠「自定义工作站地址」
  const [showCustomBox, setShowCustomBox] = useState(false);
  const [customUrl, setCustomUrl] = useState(initialWorkbenchUrl);
  const [updatedOrigin, setUpdatedOrigin] = useState(recovery?.updatedOrigin);

  // 无助手 / LNA 拒绝时的兜底面板（清空密码，仅预填账号跳工作台）
  const [fallbackStation, setFallbackStation] = useState<{
    name: string;
    workbench_url: string;
    username: string;
  } | null>(null);

  const [fieldErrors, setFieldErrors] = useState<{
    account?: string;
    password?: string;
    company?: string;
    custom?: string;
  }>({});
  const [formNotice, setFormNotice] = useState<{ type: 'error' | 'info'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const companyInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  // 组件卸载时立即清空内存中的密码
  useEffect(() => {
    return () => {
      setPassword('');
    };
  }, []);

  const clearPassword = () => {
    setPassword('');
    setVisible(false);
    if (passwordInputRef.current) {
      passwordInputRef.current.value = '';
    }
  };

  const resetResolveContext = () => {
    setUpdatedOrigin(undefined);
    setCandidates([]);
    setSelectedUrl('');
    setFallbackStation(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || disabled) return;

    const cleanAccount = account.trim();
    const rawPassword = password;
    const cleanCompany = companyName.trim();
    const errs: typeof fieldErrors = {};

    if (!cleanAccount) errs.account = '请输入账号';
    if (!rawPassword.trim()) errs.password = '请输入密码';
    if (showCompanyField && !cleanCompany) {
      errs.company = '请输入所在企业全称';
    }

    let customOrigin = '';
    if (showCustomBox && customUrl.trim()) {
      customOrigin = normalizeWorkbenchOrigin(customUrl);
      if (!customOrigin) {
        errs.custom = '请输入有效的 http:// 或 https:// 工作站 origin 地址（不含路径与参数）';
      }
    }

    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setFormNotice(null);
    setFallbackStation(null);
    setSubmitting(true);

    try {
      let targetUrl = '';
      let targetName = '';

      if (customOrigin) {
        targetUrl = customOrigin;
        targetName = customOrigin;
      } else if (updatedOrigin && cleanAccount === recovery?.username) {
        // 盒子重启时直接登录助手已确认的新地址，避免再次查到旧心跳。
        targetUrl = targetName = updatedOrigin;
      } else if (candidates.length > 1 && !selectedUrl) {
        setFormNotice({ type: 'info', text: '请选择要连接的企业工作站' });
        return;
      } else if (candidates.length > 1 && selectedUrl) {
        const picked = candidates.find((c) => c.workbench_url === selectedUrl);
        targetUrl = selectedUrl;
        targetName = picked?.name || selectedUrl;
      } else {
        // 第 1 步：仅传 username（及重名展开后的 company_name）到同源官网后端查址，严禁上传密码！
        const resolved = await resolveWorkstationByAccount(
          cleanAccount,
          showCompanyField ? cleanCompany : undefined,
        );
        const list = resolved.workstations || [];
        if (list.length === 0) {
          setFormNotice({
            type: 'error',
            text: '请检查账号或企业名称是否填写正确，或确认公司工作站是否在线',
          });
          return;
        }
        if (list.length > 1) {
          // 多台在线工作站：原地列出名称与地址供用户点选，选定前绝不发送密码！
          setCandidates(list);
          setSelectedUrl(list[0].workbench_url);
          setFormNotice({
            type: 'info',
            text: `检测到 ${list.length} 台在线工作站，请选择要连接的工作站后再次点击「${submitLabel}」`,
          });
          return;
        }
        targetUrl = list[0].workbench_url;
        targetName = list[0].name;
      }

      // 第 2 步：探测本机弈举投标助手是否可用
      const helperStatus = await fetchBidbotStatus(1800);
      if (!helperStatus.reachable || !helperStatus.running) {
        // 无助手 / LNA 拒绝兜底：立即清空密码，展示工作站地址与「前往工作台登录」（URL 仅带 username）
        clearPassword();
        rememberWorkbenchOrigin(targetUrl);
        setFallbackStation({
          name: targetName || targetUrl,
          workbench_url: targetUrl,
          username: cleanAccount,
        });
        setFormNotice({
          type: 'info',
          text: '未检测到本机弈举投标助手运行，已为您查到工作站地址。可点击下方按钮前往工作台手动登录；安装并启动助手即可开启一键免登与静默送标。',
        });
        return;
      }

      // 第 3 步：助手可用，仅向本机 127.0.0.1:58910/workbench/login 提交账密，成功/失败均立即清空密码
      try {
        const loginRes = await helperWorkbenchLogin({
          workbench_url: targetUrl,
          username: cleanAccount,
          password: rawPassword,
        });
        clearPassword();
        rememberWorkbenchOrigin(loginRes.workbench_url || targetUrl);
        rememberLoginCompany(loginRes, showCompanyField ? cleanCompany
          : !customOrigin && cleanAccount === recovery?.username ? recovery.companyName : undefined);
        onLoginSuccess(loginRes);
      } catch (err) {
        clearPassword();
        if (err instanceof LocalBridgeError) {
          if (err.code === 'OFFLINE') {
            rememberWorkbenchOrigin(targetUrl);
            setFallbackStation({
              name: targetName || targetUrl,
              workbench_url: targetUrl,
              username: cleanAccount,
            });
            setFormNotice({
              type: 'info',
              text: '未能连接到本机弈举投标助手（可能未启动或本地网络访问权限被拒绝），您可直接前往工作台登录。',
            });
          } else {
            setFormNotice({ type: 'error', text: err.message });
          }
        } else {
          setFormNotice({ type: 'error', text: '连接工作站认证失败，请确认已接入企业局域网' });
        }
      }
    } catch (err) {
      if (err instanceof ResolveWorkstationError) {
        if (err.status === 409 && err.code === 'ACCOUNT_AMBIGUOUS') {
          // 跨公司重名：原地动态展开 1 个企业全称输入框（绝不做下拉联想）
          setShowCompanyField(true);
          setCandidates([]);
          setSelectedUrl('');
          setFormNotice({
            type: 'info',
            text: '该账号在多家企业存在重名，请输入所在企业全称',
          });
          window.setTimeout(() => companyInputRef.current?.focus(), 30);
          return;
        }
        if (err.status === 404 || err.code === 'WORKSTATION_UNAVAILABLE') {
          setFormNotice({
            type: 'error',
            text: '请检查账号或企业名称是否填写正确，或确认公司工作站是否在线',
          });
          return;
        }
        if (err.status === 429 || err.code === 'RATE_LIMITED') {
          const waitTip = err.retryAfter ? `（请 ${err.retryAfter} 秒后重试）` : '';
          setFormNotice({
            type: 'error',
            text: `查询过于频繁，请稍后再试${waitTip}`,
          });
          return;
        }
        setFormNotice({ type: 'error', text: err.message || '查址服务暂不可用，请稍后重试' });
      } else {
        setFormNotice({ type: 'error', text: '查询企业工作站地址失败，请检查网络连接' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const fallbackHref = fallbackStation
    ? buildWorkbenchFallbackLoginUrl(fallbackStation.workbench_url, fallbackStation.username)
    : '';

  return (
    <form noValidate onSubmit={(e) => void handleSubmit(e)}>
      <div className="bvp-wbl-login-field">
        <label className="bvp-wbl-login-label" htmlFor="bvp-login-account">账号</label>
        <div className="bvp-wbl-login-input-wrap">
          <span className="bvp-wbl-fi">{icon('M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0')}</span>
          <input
            id="bvp-login-account"
            name="account"
            type="text"
            autoComplete="username"
            placeholder="请输入工作台账号或手机号"
            value={account}
            aria-invalid={Boolean(fieldErrors.account)}
            onChange={(e) => {
              setAccount(e.target.value);
              resetResolveContext();
              setShowCompanyField(false);
              setCompanyName('');
              if (fieldErrors.account) setFieldErrors((prev) => ({ ...prev, account: undefined }));
              if (formNotice) setFormNotice(null);
            }}
          />
        </div>
        {fieldErrors.account && <div className="bvp-wbl-error" role="alert">{fieldErrors.account}</div>}
      </div>

      {showCompanyField && (
        <div className="bvp-wbl-login-field" data-ambiguous-company-field="true">
          <label className="bvp-wbl-login-label" htmlFor="bvp-login-company">企业名称</label>
          <div className="bvp-wbl-login-input-wrap">
            <span className="bvp-wbl-fi">{icon('M3 21h18M5 21V7l7-4 7 4v14M9 9h2M13 9h2M9 13h2M13 13h2')}</span>
            <input
              ref={companyInputRef}
              id="bvp-login-company"
              name="company_name"
              type="text"
              autoComplete="off"
              list=""
              placeholder="请输入所在企业全称"
              value={companyName}
              aria-invalid={Boolean(fieldErrors.company)}
              onChange={(e) => {
                setCompanyName(e.target.value);
                resetResolveContext();
                if (fieldErrors.company) setFieldErrors((prev) => ({ ...prev, company: undefined }));
              }}
            />
          </div>
          {fieldErrors.company && <div className="bvp-wbl-error" role="alert">{fieldErrors.company}</div>}
        </div>
      )}

      <div className="bvp-wbl-login-field">
        <label className="bvp-wbl-login-label" htmlFor="bvp-login-password">密码</label>
        <div className="bvp-wbl-login-input-wrap">
          <span className="bvp-wbl-fi">{icon('M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3')}</span>
          <input
            ref={passwordInputRef}
            id="bvp-login-password"
            name="password"
            type={visible ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="请输入密码"
            value={password}
            aria-invalid={Boolean(fieldErrors.password)}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
            }}
          />
          <button
            type="button"
            className="bvp-wbl-inp-act"
            aria-label={visible ? '隐藏密码' : '显示密码'}
            onClick={() => setVisible((v) => !v)}
          >
            {icon('M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0' + (visible ? 'M3 3l18 18' : ''))}
          </button>
        </div>
        {fieldErrors.password && <div className="bvp-wbl-error" role="alert">{fieldErrors.password}</div>}
      </div>

      {/* 多台工作站选择列表（选定前绝不向工作站发密） */}
      {candidates.length > 1 && (
        <div
          className="bvp-workbench-info"
          data-workstation-picker="true"
          style={{ marginBottom: 14, padding: '10px 12px' }}
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#0B5D4B', marginBottom: 8 }}>
            请选择要连接的企业工作站：
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {candidates.map((ws) => {
              const checked = selectedUrl === ws.workbench_url;
              return (
                <label
                  key={ws.workbench_url}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: checked ? '1px solid #0F766E' : '1px solid #D6E3DF',
                    background: checked ? '#EEF9F6' : '#FFFFFF',
                    cursor: 'pointer',
                    fontSize: 13,
                  }}
                >
                  <input
                    type="radio"
                    name="workstation_choice"
                    checked={checked}
                    onChange={() => setSelectedUrl(ws.workbench_url)}
                  />
                  <span style={{ fontWeight: 600, color: '#142120' }}>{ws.name}</span>
                  <span style={{ fontSize: 12, color: '#64748B', marginLeft: 'auto' }}>
                    {ws.workbench_url}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* 提示 / 错误反馈 */}
      {formNotice && (
        <div
          role="alert"
          data-login-notice={formNotice.type}
          style={{
            marginBottom: 12,
            padding: '9px 12px',
            borderRadius: 8,
            fontSize: 13,
            lineHeight: 1.5,
            background: formNotice.type === 'error' ? '#FEF2F2' : '#F0FDF9',
            border: formNotice.type === 'error' ? '1px solid #FECACA' : '1px solid #A7F3D0',
            color: formNotice.type === 'error' ? '#B91C1C' : '#0B5D4B',
          }}
        >
          {formNotice.text}
        </div>
      )}

      {/* 助手未装/未开/LNA 拒绝兜底区 */}
      {fallbackStation && (
        <div
          className="bvp-workbench-info"
          data-no-helper-fallback="true"
          style={{ marginBottom: 14, padding: '12px 14px', background: '#F8FBFA' }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, color: '#142120', marginBottom: 4 }}>
            {fallbackStation.name}
          </div>
          <div style={{ fontSize: 12, color: '#5B6E72', marginBottom: 10 }}>
            地址：<bdi>{fallbackStation.workbench_url}</bdi>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <a
              className="bvp-wbl-submit"
              href={fallbackHref}
              target={WORKBENCH_WINDOW_NAME}
              data-fallback-workbench-link="true"
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none', width: 'auto', padding: '0 16px', height: 36, fontSize: 13 }}
              onClick={(e) => {
                e.preventDefault();
                openWorkbenchTab(fallbackHref);
              }}
            >
              前往工作台登录
            </a>
            {onInstallBidbot && (
              <button
                type="button"
                className="bvp-workbench-secondary"
                style={{ width: 'auto', padding: '0 12px', height: 36, fontSize: 12, marginTop: 0 }}
                onClick={onInstallBidbot}
              >
                下载弈举投标助手
              </button>
            )}
          </div>
        </div>
      )}

      {renderActions ? (
        renderActions({ submitting, submitLabel, disabled })
      ) : (
        <button className="bvp-wbl-submit" type="submit" disabled={submitting || disabled}>
          {submitting ? '正在连接…' : submitLabel}
        </button>
      )}

      {/* 底部极小折叠「自定义工作站地址」 */}
      <div style={{ marginTop: 10, textAlign: 'right' }}>
        <button
          type="button"
          data-toggle-custom-url="true"
          onClick={() => {
            setShowCustomBox((v) => !v);
            setFieldErrors((prev) => ({ ...prev, custom: undefined }));
          }}
          style={{
            background: 'none',
            border: 0,
            padding: 0,
            color: '#7C8D8B',
            fontSize: 12,
            cursor: 'pointer',
            textDecoration: 'underline',
          }}
        >
          {showCustomBox ? '收起自定义工作站地址' : '使用自定义工作站地址'}
        </button>
      </div>

      {showCustomBox && (
        <div className="bvp-wbl-login-field" style={{ marginTop: 8 }}>
          <label className="bvp-wbl-login-label" htmlFor="bvp-login-custom-box">
            自定义工作站地址（跳过云查址）
          </label>
          <div className="bvp-wbl-login-input-wrap">
            <span className="bvp-wbl-fi">{icon('M3 4h18v13H3zM8 21h8M12 17v4')}</span>
            <input
              id="bvp-login-custom-box"
              name="box"
              type="text"
              autoComplete="off"
              placeholder="例如 http://192.168.10.88 或 http://192.168.10.88:8000"
              value={customUrl}
              onChange={(e) => {
                setCustomUrl(e.target.value);
                if (fieldErrors.custom) setFieldErrors((prev) => ({ ...prev, custom: undefined }));
              }}
            />
          </div>
          {fieldErrors.custom && <div className="bvp-wbl-error" role="alert">{fieldErrors.custom}</div>}
        </div>
      )}
    </form>
  );
};

export const WorkbenchPage: React.FC<WorkbenchPageProps> = ({
  workbenchUrl,
  session,
  onLoginSuccess,
  onOpenWorkbenchHome,
  onSignOut,
  onInstallBidbot,
}) => {
  const isLoggedIn = Boolean(session?.authenticated && session.user?.username);
  const directHomeUrl = isLoggedIn && session?.workbench_url
    ? buildWorkbenchDirectPathUrl(session.workbench_url, '/home')
    : '';

  return (
    <div className="bvp-wbl-page bvp-wbl-login-shell" style={{ flexDirection: 'column' }}>
      <section className="bvp-wbl-login-card">
        <div className="bvp-wbl-login-brand">
          <WorkbenchLogo />
          <strong>弈举投标工作台</strong>
          {isLoggedIn && <span className="bvp-workbench-badge">已登录</span>}
        </div>
        {isLoggedIn && session ? (
          <div className="bvp-workbench-connected">
            <div className="bvp-workbench-info">
              <div>账号：<strong>{session.user?.username}</strong></div>
              <div>工作站地址：<bdi>{session.workbench_url}</bdi></div>
              {session.must_change_password && (
                <div style={{ color: '#B45309', marginTop: 4, fontSize: 12 }}>
                  当前账号首次登录需先在工作台修改初始密码
                </div>
              )}
            </div>
            <p>
              当前已与企业内网工作台建立实时会话。在标讯大厅或已下载列表点击「去投标」，将留在官网由助手后台静默传包。
            </p>
            <a
              className="bvp-wbl-submit"
              href={directHomeUrl || '#workbench'}
              target={WORKBENCH_WINDOW_NAME}
              onClick={(event) => {
                event.preventDefault();
                onOpenWorkbenchHome();
              }}
            >
              打开弈举投标工作台
            </a>
            <button className="bvp-workbench-secondary" type="button" onClick={onSignOut}>
              切换账号 / 退出登录
            </button>
          </div>
        ) : (
          <WorkbenchLoginForm
            initialWorkbenchUrl={workbenchUrl}
            submitLabel="登录"
            onInstallBidbot={onInstallBidbot}
            onLoginSuccess={(res) => {
              onLoginSuccess(res);
              const ssoUrl = res.sso_ticket
                ? buildWorkbenchSsoUrl(res.workbench_url, res.sso_ticket, '/home')
                : buildWorkbenchDirectPathUrl(res.workbench_url, '/home');
              if (ssoUrl) {
                openWorkbenchTab(ssoUrl);
              }
            }}
          />
        )}
      </section>
      <p style={{ margin: '16px 0 0', fontSize: 12, color: '#7C8D8B', textAlign: 'center' }}>
        密码仅由本机助手在企业局域网直连工作站认证，绝不上传云端{window.BVBoxAssets?.hotline && ` · 技术支持 ${window.BVBoxAssets.hotline}`}
      </p>
    </div>
  );
};
