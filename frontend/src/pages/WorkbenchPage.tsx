import React, { useEffect, useRef, useState } from 'react';
import { ResolveWorkstationError, resolveWorkstationByAccount } from '../api/portal';
import type { NoticeThemeProps } from '../components/NoticeControls';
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
  openWorkbenchTab,
  rememberWorkbenchOrigin,
  type WorkbenchSession,
} from '../lib/workbenchSession';
import { rememberLoginCompany, type RecoveryLogin } from '../lib/workbenchRecovery';
import type { BidbotBridgeStatus, HelperLoginResponse, WorkstationCandidate } from '../types/api';

interface WorkbenchPageProps extends NoticeThemeProps {
  workbenchUrl: string;
  session: WorkbenchSession | null;
  bidbotStatus: BidbotBridgeStatus;
  onLoginSuccess: (res: HelperLoginResponse) => void;
  onOpenWorkbenchHome: () => void;
  onSignOut: () => void;
  onInstallBidbot: () => void;
  onOpenBuy: (model: 'both') => void;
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
  const [updatedOrigin, setUpdatedOrigin] = useState(recovery?.updatedOrigin);

  // 输入账密后自动匹配写入企业工作站地址（只读回显，非手动自定义地址；查址仅传 username/company_name，绝不发送密码）
  const [autoResolving, setAutoResolving] = useState(false);
  const [autoResolvedStation, setAutoResolvedStation] = useState<{
    name: string;
    workbench_url: string;
    key: string;
  } | null>(null);
  const [autoResolveHint, setAutoResolveHint] = useState<'idle' | 'ambiguous' | 'not_found' | 'error'>('idle');
  const resolveCacheRef = useRef<Map<string, WorkstationCandidate[]>>(new Map());
  const resolveSeqRef = useRef(0);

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
  }>({});
  const [shakeSeq, setShakeSeq] = useState<{
    account: number;
    password: number;
    company: number;
  }>({ account: 0, password: 0, company: 0 });
  const [formNotice, setFormNotice] = useState<{ type: 'error' | 'info'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const accountInputRef = useRef<HTMLInputElement>(null);
  const companyInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const triggerShake = (fields: Array<'account' | 'password' | 'company'>) => {
    setShakeSeq((prev) => {
      const next = { ...prev };
      for (const f of fields) {
        next[f] = (next[f] || 0) + 1;
      }
      return next;
    });
  };

  const getShakeClass = (count: number) => {
    if (!count) return '';
    return count % 2 === 1 ? ' is-shake-a' : ' is-shake-b';
  };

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
    resolveSeqRef.current++;
    setUpdatedOrigin(undefined);
    setAutoResolving(false);
    setAutoResolvedStation(null);
    setAutoResolveHint('idle');
    setCandidates([]);
    setSelectedUrl('');
    setFallbackStation(null);
  };

  const applyResolvedList = (list: WorkstationCandidate[], cacheKey: string) => {
    if (list.length === 0) {
      setAutoResolvedStation(null);
      setCandidates([]);
      setSelectedUrl('');
      setAutoResolveHint('not_found');
      return;
    }
    resolveCacheRef.current.set(cacheKey, list);
    setAutoResolveHint('idle');
    if (list.length === 1) {
      setCandidates([]);
      setSelectedUrl(list[0].workbench_url);
      setAutoResolvedStation({
        name: list[0].name,
        workbench_url: list[0].workbench_url,
        key: cacheKey,
      });
      return;
    }
    setCandidates(list);
    setSelectedUrl((prev) => {
      const nextUrl = list.some((ws) => ws.workbench_url === prev) ? prev : list[0].workbench_url;
      const picked = list.find((ws) => ws.workbench_url === nextUrl) || list[0];
      setAutoResolvedStation({
        name: picked.name,
        workbench_url: picked.workbench_url,
        key: cacheKey,
      });
      return nextUrl;
    });
  };

  // 当用户输入账号与密码后，自动只读查询并写入对应的企业内网工作站地址（仅发送 username，绝不发送密码）
  useEffect(() => {
    const cleanAccount = account.trim();
    const hasPassword = password.trim().length > 0;
    const cleanCompany = showCompanyField ? companyName.trim() : '';

    if (
      !cleanAccount
      || !hasPassword
      || (showCompanyField && !cleanCompany)
      || (updatedOrigin && cleanAccount === recovery?.username)
      || candidates.length > 1
    ) {
      setAutoResolving(false);
      return undefined;
    }

    const cacheKey = `${cleanAccount}::${cleanCompany}`;
    if (autoResolvedStation?.key === cacheKey) {
      setAutoResolving(false);
      return undefined;
    }

    const cached = resolveCacheRef.current.get(cacheKey);
    if (cached) {
      setAutoResolving(false);
      applyResolvedList(cached, cacheKey);
      return undefined;
    }

    const seq = ++resolveSeqRef.current;
    setAutoResolving(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const resolved = await resolveWorkstationByAccount(
            cleanAccount,
            showCompanyField ? cleanCompany : undefined,
          );
          if (seq !== resolveSeqRef.current) return;
          applyResolvedList(resolved.workstations || [], cacheKey);
        } catch (err) {
          if (seq !== resolveSeqRef.current) return;
          if (err instanceof ResolveWorkstationError) {
            if (err.status === 409 && err.code === 'ACCOUNT_AMBIGUOUS') {
              setShowCompanyField(true);
              setCandidates([]);
              setSelectedUrl('');
              setAutoResolvedStation(null);
              setAutoResolveHint('ambiguous');
              setFormNotice({
                type: 'info',
                text: '该账号在多家企业存在重名，请输入所在企业全称以自动匹配工作站地址',
              });
            } else if (err.status === 404 || err.code === 'WORKSTATION_UNAVAILABLE') {
              setAutoResolvedStation(null);
              setAutoResolveHint('not_found');
            } else {
              setAutoResolvedStation(null);
              setAutoResolveHint('error');
            }
          } else {
            setAutoResolvedStation(null);
            setAutoResolveHint('error');
          }
        } finally {
          if (seq === resolveSeqRef.current) {
            setAutoResolving(false);
          }
        }
      })();
    }, 360);

    return () => {
      window.clearTimeout(timer);
    };
  }, [account, password, companyName, showCompanyField, autoResolvedStation?.key, updatedOrigin, recovery?.username, candidates.length]);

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

    setFieldErrors(errs);
    const errKeys = Object.keys(errs) as Array<'account' | 'password' | 'company'>;
    if (errKeys.length > 0) {
      triggerShake(errKeys);
      if (errs.account) accountInputRef.current?.focus();
      else if (errs.company) companyInputRef.current?.focus();
      else if (errs.password) passwordInputRef.current?.focus();
      return;
    }

    setFormNotice(null);
    setFallbackStation(null);
    setSubmitting(true);

    const cacheKey = `${cleanAccount}::${showCompanyField ? cleanCompany : ''}`;

    try {
      let targetUrl = '';
      let targetName = '';

      if (updatedOrigin && cleanAccount === recovery?.username) {
        // 盒子重启时直接登录助手已确认的新地址，避免再次查到旧心跳。
        targetUrl = targetName = updatedOrigin;
      } else if (candidates.length > 1 && !selectedUrl) {
        setFormNotice({ type: 'info', text: '请选择要连接的企业工作站' });
        return;
      } else if (candidates.length > 1 && selectedUrl) {
        const picked = candidates.find((c) => c.workbench_url === selectedUrl);
        targetUrl = selectedUrl;
        targetName = picked?.name || selectedUrl;
      } else if (autoResolvedStation && autoResolvedStation.key === cacheKey) {
        targetUrl = autoResolvedStation.workbench_url;
        targetName = autoResolvedStation.name;
      } else {
        // 第 1 步：仅传 username（及重名展开后的 company_name）到同源官网后端查址，严禁上传密码！
        const resolved = await resolveWorkstationByAccount(
          cleanAccount,
          showCompanyField ? cleanCompany : undefined,
        );
        const list = resolved.workstations || [];
        applyResolvedList(list, cacheKey);
        if (list.length === 0) {
          setFieldErrors(
            showCompanyField
              ? { account: ' ', company: '请核对所在企业全称或确认工作站在线', password: ' ' }
              : { account: '账号或密码填写有误，或企业工作站未在线', password: ' ' },
          );
          triggerShake(showCompanyField ? ['account', 'company', 'password'] : ['account', 'password']);
          setFormNotice({
            type: 'error',
            text: '请检查账号密码或企业名称是否填写正确，并确认公司工作站在线',
          });
          return;
        }
        if (list.length > 1) {
          // 多台在线工作站：原地列出名称与地址供用户点选，选定前绝不发送密码！
          setFormNotice({
            type: 'info',
            text: `检测到 ${list.length} 台在线工作站，已自动写入默认地址；确认所选工作站后请再次点击「${submitLabel}」`,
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
        rememberLoginCompany(
          loginRes,
          showCompanyField
            ? cleanCompany
            : cleanAccount === recovery?.username
              ? recovery?.companyName
              : undefined,
        );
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
            setFieldErrors({
              account: ' ',
              password: err.message || '账号或密码错误，请重新输入',
            });
            triggerShake(['account', 'password']);
            setFormNotice({ type: 'error', text: err.message || '账号或密码错误，请重新输入' });
            window.setTimeout(() => passwordInputRef.current?.focus(), 20);
          }
        } else {
          setFieldErrors({
            account: ' ',
            password: '连接工作站认证失败，请核对账号密码并确认已接入企业局域网',
          });
          triggerShake(['account', 'password']);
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
          setFieldErrors(
            showCompanyField
              ? { account: ' ', company: '请核对所在企业全称或确认工作站在线', password: ' ' }
              : { account: '账号或密码填写有误，或企业工作站未在线', password: ' ' },
          );
          triggerShake(showCompanyField ? ['account', 'company', 'password'] : ['account', 'password']);
          setFormNotice({
            type: 'error',
            text: '请检查账号密码或企业名称是否填写正确，并确认公司工作站在线',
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
        setFieldErrors({ account: ' ', password: ' ' });
        triggerShake(['account', 'password']);
        setFormNotice({ type: 'error', text: err.message || '账号校验暂不可用，请核对账密后重试' });
      } else {
        setFieldErrors({ account: ' ', password: ' ' });
        triggerShake(['account', 'password']);
        setFormNotice({ type: 'error', text: '无法校验账号密码，请检查网络连接或工作站状态' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const fallbackHref = fallbackStation
    ? buildWorkbenchFallbackLoginUrl(fallbackStation.workbench_url, fallbackStation.username)
    : '';

  const recoveredOrigin = updatedOrigin && account.trim() === recovery?.username ? updatedOrigin : '';
  const selectedCandidate = candidates.length > 1
    ? candidates.find((ws) => ws.workbench_url === selectedUrl) || null
    : null;
  const displayedWorkstationUrl = recoveredOrigin
    || selectedCandidate?.workbench_url
    || (candidates.length <= 1 ? autoResolvedStation?.workbench_url : '')
    || fallbackStation?.workbench_url
    || '';
  const matchedStationName = recoveredOrigin
    || selectedCandidate?.name
    || (candidates.length <= 1 ? autoResolvedStation?.name : '')
    || fallbackStation?.name
    || '';

  let addressStatusState: 'idle' | 'resolving' | 'matched' | 'pending' | 'warn' = 'idle';
  let addressStatusLabel = '自动匹配写入';
  let addressPlaceholder = '输入账号与密码后自动匹配写入';

  if (displayedWorkstationUrl) {
    addressStatusState = 'matched';
    addressStatusLabel = matchedStationName && matchedStationName !== displayedWorkstationUrl
      ? `✓ 已自动写入 · ${matchedStationName}`
      : '✓ 已自动写入';
  } else if (candidates.length > 1 && !selectedUrl) {
    addressStatusState = 'pending';
    addressStatusLabel = '待选择工作站';
    addressPlaceholder = '请在下方列表选择要连接的企业工作站';
  } else if (autoResolving) {
    addressStatusState = 'resolving';
    addressStatusLabel = '正在自动匹配…';
    addressPlaceholder = '正在根据账号匹配企业内网工作站…';
  } else if (autoResolveHint === 'ambiguous') {
    addressStatusState = 'pending';
    addressStatusLabel = '待补充企业名称';
    addressPlaceholder = '输入企业全称后自动匹配写入';
  } else if (autoResolveHint === 'not_found') {
    addressStatusState = 'warn';
    addressStatusLabel = '未查到在线工作站';
    addressPlaceholder = '请核对账号或确认企业工作站在线';
  }

  return (
    <form noValidate onSubmit={(e) => void handleSubmit(e)}>
      <div className={`bvp-wbl-login-field${fieldErrors.account ? ' has-error' : ''}`}>
        <label className="bvp-wbl-login-label" htmlFor="bvp-login-account">账号</label>
        <div className={`bvp-wbl-login-input-wrap${fieldErrors.account ? ' is-invalid' : ''}${getShakeClass(shakeSeq.account)}`}>
          <span className="bvp-wbl-fi">{icon('M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0')}</span>
          <input
            ref={accountInputRef}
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
              if (fieldErrors.account || fieldErrors.password === ' ') {
                setFieldErrors((prev) => ({
                  ...prev,
                  account: undefined,
                  password: prev.password === ' ' ? undefined : prev.password,
                }));
              }
              if (formNotice) setFormNotice(null);
            }}
          />
        </div>
        {fieldErrors.account && fieldErrors.account.trim() && (
          <div className="bvp-wbl-error" role="alert">{fieldErrors.account}</div>
        )}
      </div>

      {showCompanyField && (
        <div className={`bvp-wbl-login-field${fieldErrors.company ? ' has-error' : ''}`} data-ambiguous-company-field="true">
          <label className="bvp-wbl-login-label" htmlFor="bvp-login-company">企业名称</label>
          <div className={`bvp-wbl-login-input-wrap${fieldErrors.company ? ' is-invalid' : ''}${getShakeClass(shakeSeq.company)}`}>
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
                if (formNotice) setFormNotice(null);
              }}
            />
          </div>
          {fieldErrors.company && fieldErrors.company.trim() && (
            <div className="bvp-wbl-error" role="alert">{fieldErrors.company}</div>
          )}
        </div>
      )}

      <div className={`bvp-wbl-login-field${fieldErrors.password ? ' has-error' : ''}`}>
        <label className="bvp-wbl-login-label" htmlFor="bvp-login-password">密码</label>
        <div className={`bvp-wbl-login-input-wrap${fieldErrors.password ? ' is-invalid' : ''}${getShakeClass(shakeSeq.password)}`}>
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
              if (fieldErrors.password || fieldErrors.account === ' ') {
                setFieldErrors((prev) => ({
                  ...prev,
                  password: undefined,
                  account: prev.account === ' ' ? undefined : prev.account,
                }));
              }
              if (formNotice) setFormNotice(null);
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
        {fieldErrors.password && fieldErrors.password.trim() && (
          <div className="bvp-wbl-error" role="alert">{fieldErrors.password}</div>
        )}
      </div>

      <div className="bvp-wbl-login-field bvp-wbl-auto-address-field">
        <div className="bvp-wbl-label-row">
          <label className="bvp-wbl-login-label" htmlFor="bvp-login-workstation-url">工作站地址</label>
          <span className={`bvp-wbl-auto-tag is-${addressStatusState}`} aria-live="polite">
            {addressStatusLabel}
          </span>
        </div>
        <div
          className={`bvp-wbl-login-input-wrap is-readonly${displayedWorkstationUrl ? ' is-matched' : ''}`}
          data-auto-workstation-box={addressStatusState}
        >
          <span className="bvp-wbl-fi">{icon('M3 5h18v10H3zM7 19h10M12 15v4M7 10h.01M10 10h.01')}</span>
          <input
            id="bvp-login-workstation-url"
            name="workstation_url"
            type="text"
            readOnly
            aria-readonly="true"
            value={displayedWorkstationUrl}
            placeholder={addressPlaceholder}
          />
        </div>
      </div>

      {/* 多台工作站选择列表（选定前绝不向工作站发密） */}
      {candidates.length > 1 && (
        <div
          className="bvp-workbench-info bvp-wbl-candidate-picker"
          data-workstation-picker="true"
        >
          <div className="bvp-wbl-candidate-title">
            请选择要连接的企业工作站：
          </div>
          <div className="bvp-wbl-candidate-list">
            {candidates.map((ws) => {
              const checked = selectedUrl === ws.workbench_url;
              return (
                <label
                  key={ws.workbench_url}
                  className={`bvp-wbl-candidate${checked ? ' is-selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="workstation_choice"
                    checked={checked}
                    onChange={() => {
                      setSelectedUrl(ws.workbench_url);
                      setAutoResolvedStation((prev) => ({
                        name: ws.name,
                        workbench_url: ws.workbench_url,
                        key: prev?.key || `${account.trim()}::${showCompanyField ? companyName.trim() : ''}`,
                      }));
                    }}
                  />
                  <span className="bvp-wbl-candidate-name">{ws.name}</span>
                  <span className="bvp-wbl-candidate-url">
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
          className={`bvp-wbl-notice bvp-wbl-notice-${formNotice.type}`}
        >
          {formNotice.text}
        </div>
      )}

      {/* 助手未装/未开/LNA 拒绝兜底区 */}
      {fallbackStation && (
        <div
          className="bvp-workbench-info bvp-wbl-fallback"
          data-no-helper-fallback="true"
        >
          <div className="bvp-wbl-fallback-name">
            {fallbackStation.name}
          </div>
          <div className="bvp-wbl-fallback-address">
            地址：<bdi>{fallbackStation.workbench_url}</bdi>
          </div>
          <div className="bvp-wbl-fallback-actions">
            <a
              className="bvp-wbl-submit"
              href={fallbackHref}
              target={WORKBENCH_WINDOW_NAME}
              data-fallback-workbench-link="true"
              data-fallback-action="workbench"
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
                data-fallback-action="install"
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
    </form>
  );
};

export const WorkbenchPage: React.FC<WorkbenchPageProps> = ({
  workbenchUrl,
  session,
  bidbotStatus,
  onLoginSuccess,
  onOpenWorkbenchHome,
  onSignOut,
  onInstallBidbot,
  onOpenBuy,
  theme,
}) => {
  const isLoggedIn = Boolean(session?.authenticated && session.user?.username);
  const stageRef = useRef<HTMLDivElement>(null);
  const directHomeUrl = isLoggedIn && session?.workbench_url
    ? buildWorkbenchDirectPathUrl(session.workbench_url, '/home')
    : '';
  const assistantReady = Boolean(bidbotStatus.reachable && bidbotStatus.running);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    stage.replaceChildren();
    const handle = window.BVBox3D?.mount(stage, { initialModel: 'both', theme: 'dark' });
    return () => {
      if (typeof handle === 'function') handle();
      else handle?.destroy?.();
      stage.replaceChildren();
    };
  }, []);

  return (
    <div className="bvp-wbl-page bvp-wb2-page" data-theme={theme}>
      <div className="bvp-wb2-wrap">
        <section className="bvp-wb2-card" aria-label="弈举投标工作台连接门户">
          <div className="bvp-wb2-showcase">
            <div className="bvp-wb2-kicker"><span aria-hidden="true" />企业内网专属编标中枢</div>
            <div className="bvp-wb2-stage" ref={stageRef} aria-label="Mini 与 Pro 工作站 3D 模型" />
            <div className="bvp-wb2-pitch">
              <h1>连接企业内网工作站</h1>
              <p>输入账密自动匹配地址 · 原包静默直传 · 底价不出内网</p>
            </div>
            <div className="bvp-wb2-convert">
              <span>企业尚未部署工作站？</span>
              <button type="button" onClick={() => onOpenBuy('both')}>选购咨询 <span aria-hidden="true">→</span></button>
            </div>
          </div>

          <div className="bvp-wb2-auth">
            <div className="bvp-wb2-head">
              <div className="bvp-wb2-brand">
                <WorkbenchLogo />
                <strong className="bvp-wb2-brand-title">弈举投标工作台</strong>
              </div>
              {isLoggedIn ? (
                <span className="bvp-workbench-badge bvp-wb2-status">✓ 已登录</span>
              ) : assistantReady ? (
                <span className="bvp-wb2-status is-ready"><span aria-hidden="true">●</span> 助手已就绪</span>
              ) : (
                <button className="bvp-wb2-status is-offline" type="button" onClick={onInstallBidbot} title="点击下载或启动弈举投标助手">
                  <span aria-hidden="true">○</span> 助手未启动
                </button>
              )}
            </div>

            {isLoggedIn && session ? (
              <div className="bvp-workbench-connected bvp-wb2-connected">
                <div className="bvp-workbench-info bvp-wb2-session-info">
                  <div>账号：<strong>{session.user?.username}</strong></div>
                  <div>工作站地址：<bdi>{session.workbench_url}</bdi></div>
                  {session.must_change_password && (
                    <div className="bvp-wb2-password-note">当前账号首次登录需先在工作台修改初始密码</div>
                  )}
                </div>
                <p>当前已与企业内网工作台建立实时会话。在标讯智能展厅或已下载列表点击「去投标」，将留在官网由助手后台静默传包。</p>
                <a
                  className="bvp-wbl-submit bvp-wb2-primary-action"
                  href={directHomeUrl || '#workbench'}
                  target={WORKBENCH_WINDOW_NAME}
                  onClick={(event) => {
                    event.preventDefault();
                    onOpenWorkbenchHome();
                  }}
                >
                  打开弈举投标工作台
                </a>
                <button className="bvp-workbench-secondary bvp-wb2-secondary-action" type="button" onClick={onSignOut}>
                  切换账号 / 退出登录
                </button>
              </div>
            ) : (
              <div className="bvp-wb2-login">
                <WorkbenchLoginForm
                  initialWorkbenchUrl={workbenchUrl}
                  submitLabel="登录工作台"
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
              </div>
            )}
            <p className="bvp-wb2-trust">输入账密自动写入工作站地址 · 密码仅局域网直连认证，绝不上传云端</p>
          </div>
        </section>
      </div>
    </div>
  );
};
