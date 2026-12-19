import React, { useRef, useState } from 'react';
import {
  signOutPortalSession,
  normalizeWorkbenchUrl,
  openWorkstationUrl,
  saveWorkbenchLogin,
  type WorkbenchSession,
} from '../lib/workbenchSession';

interface WorkbenchPageProps {
  workbenchUrl: string;
  session: WorkbenchSession | null;
  onSessionChange: (session: WorkbenchSession | null) => void;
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

const fields = [
  ['account', '账号', '请输入企业内网工作台账号', 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0'],
  ['password', '密码', '请输入密码', 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3'],
  ['box', '连接工作站地址', 'http://192.168.1.88:8000', 'M3 4h18v13H3zM8 21h8M12 17v4'],
] as const;

type Field = typeof fields[number][0];

interface WorkbenchLoginFormProps {
  workbenchUrl: string;
  onLogin: (session: WorkbenchSession) => void;
  children: React.ReactNode;
}

export const WorkbenchLoginForm: React.FC<WorkbenchLoginFormProps> = ({
  workbenchUrl,
  onLogin,
  children,
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const addressRef = useRef<HTMLInputElement>(null);
  const address = draft ?? workbenchUrl;
  const normalizedUrl = normalizeWorkbenchUrl(address);
  const pending = !normalizedUrl || address !== workbenchUrl;

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = (name: Field) => form.elements.namedItem(name) as HTMLInputElement;
    const next: typeof errors = {};
    const account = input('account').value.trim();
    if (!account) next.account = '请输入账号';
    if (!input('password').value.trim()) next.password = '请输入密码';
    if (!normalizedUrl) next.box = '请输入有效的 http:// 或 https:// 工作站地址';
    setErrors(next);
    const first = fields.find(([name]) => next[name]);
    if (first) {
      input(first[0]).focus();
      return;
    }

    // 凭据仅用于本地非空校验，实际认证由内网工作站完成。
    const session = saveWorkbenchLogin({ account, workstationUrl: normalizedUrl });
    input('password').value = '';
    setVisible(false);
    onLogin(session);
  };

  return (
    <form noValidate onSubmit={submit}>
      {fields.map(([name, label, placeholder, path]) => (
        <div className="bvp-wbl-login-field" key={name}>
          <label className="bvp-wbl-login-label" htmlFor={name}>{label}</label>
          <div className="bvp-wbl-login-input-wrap">
            <span className="bvp-wbl-fi">{icon(path)}</span>
            <input
              id={name}
              name={name}
              type={name === 'password' && !visible ? 'password' : 'text'}
              autoComplete="off"
              placeholder={placeholder}
              ref={name === 'box' ? addressRef : undefined}
              value={name === 'box' ? address : undefined}
              aria-invalid={Boolean(errors[name])}
              aria-describedby={errors[name] ? name + '-error' : undefined}
              onChange={(event) => {
                if (name === 'box') setDraft(event.target.value);
                if (errors[name]) setErrors({ ...errors, [name]: undefined });
              }}
            />
            {name === 'password' && (
              <button type="button" className="bvp-wbl-inp-act" aria-label={visible ? '隐藏密码' : '显示密码'}
                onClick={() => setVisible(!visible)}>
                {icon('M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0' + (visible ? 'M3 3l18 18' : ''))}
              </button>
            )}
            {name === 'box' && (
              <>
                <span className="bvp-wbl-box-status" data-pending={pending || undefined}>
                  {pending ? '待确认' : '已配置'}
                </span>
                <button type="button" className="bvp-wbl-inp-act" aria-label="切换工作站地址"
                  onClick={() => {
                    addressRef.current?.focus();
                    addressRef.current?.select();
                  }}>
                  {icon('M3 7h18l-4-4M21 17H3l4 4')}
                </button>
              </>
            )}
          </div>
          {errors[name] && <div className="bvp-wbl-error" role="alert" id={name + '-error'}>{errors[name]}</div>}
        </div>
      ))}
      {children}
    </form>
  );
};

export const WorkbenchPage: React.FC<WorkbenchPageProps> = ({
  workbenchUrl,
  session,
  onSessionChange,
}) => (
  <div className="bvp-wbl-page bvp-wbl-login-shell" style={{ flexDirection: 'column' }}>
    <section className="bvp-wbl-login-card">
      <div className="bvp-wbl-login-brand">
        <WorkbenchLogo />
        <strong>弈举投标工作台</strong>
        {session && <span className="bvp-workbench-badge">已登录</span>}
      </div>
      {session ? (
        <div className="bvp-workbench-connected">
          <div className="bvp-workbench-info">
            <div>账号：<strong>{session.account}</strong></div>
            <div>工作站地址：<bdi>{session.workstationUrl}</bdi></div>
          </div>
          <p>已记住本机工作台登录状态，在标讯大厅或已下载列表点击「去投标」将直接跳转工作台。</p>
          <a className="bvp-wbl-submit" href={session.workstationUrl} target="_blank" rel="noopener noreferrer">
            打开弈举投标工作台
          </a>
          <button className="bvp-workbench-secondary" type="button" onClick={() => {
            signOutPortalSession();
            onSessionChange(null);
          }}>切换账号 / 退出登录</button>
        </div>
      ) : (
        <WorkbenchLoginForm workbenchUrl={workbenchUrl} onLogin={(login) => {
          onSessionChange(login);
          openWorkstationUrl(login.workstationUrl);
        }}>
          <button className="bvp-wbl-submit" type="submit">登录工作台</button>
        </WorkbenchLoginForm>
      )}
    </section>
    <p style={{ margin: '16px 0 0', fontSize: 12, color: '#7C8D8B', textAlign: 'center' }}>
      企业内网工作站账号由所属企业分配，登录认证在企业内网完成 · 技术支持 15312065105
    </p>
  </div>
);
