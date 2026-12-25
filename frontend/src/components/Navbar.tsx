import React, { useEffect, useRef, useState } from 'react';
import { fetchSettlementMobile } from '../api/ukey';
import lightLockup from '../assets/yiju-lockup-light.svg';
import lockup from '../assets/yiju-lockup.svg';
import { NAV_ELASTIC_PILL_SPRING, useFluidSlidingPill } from '../lib/fluidPhysics';
import { warmRouteOnIntent } from '../lib/routePrefetch';
import type { WorkbenchSession } from '../lib/workbenchSession';
import type { BidbotBridgeStatus, PortalRoute } from '../types/api';
import { ThemeSwitch } from './NoticeControls';
import { ProtoIcon } from './ProtoIcons';

interface NavbarProps {
  currentRoute: PortalRoute;
  darkHeader: boolean;
  showThemeSwitch?: boolean;
  theme?: 'light' | 'dark';
  onThemeChange?: (theme: 'light' | 'dark') => void;
  bidbotStatus: BidbotBridgeStatus;
  workbenchSession: WorkbenchSession | null;
  portalSignedOut: boolean;
  onSignOut: () => void;
  onRestoreAssistant: () => void;
  onNavigate: (route: PortalRoute) => void;
  onOpenWorkbenchNav: () => void;
  onOpenBidbotSettings: () => void;
  onOpenLocalRootFolder: () => void;
}

const NAV_TABS: Array<{ route: PortalRoute; label: string }> = [
  { route: 'home', label: '首页' },
  { route: 'notices', label: '标讯智能展厅' },
  { route: 'product', label: '产品介绍' },
  { route: 'support', label: '产品支持' },
  { route: 'workbench', label: '弈举投标工作台' },
];

function SettlementMobile({ identity }: { identity: BidbotBridgeStatus }) {
  const [mobile, setMobile] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => { controller.abort(); setMobile('暂不可用'); }, 1800);
    void fetchSettlementMobile(identity, controller.signal).then(value => {
      window.clearTimeout(timer);
      if (!controller.signal.aborted) setMobile(value);
    });
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [identity]);
  return <><br />手机：{mobile || '读取中…'}</>;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentRoute,
  darkHeader,
  showThemeSwitch = false,
  theme = 'light',
  onThemeChange,
  bidbotStatus,
  workbenchSession,
  portalSignedOut,
  onSignOut,
  onRestoreAssistant,
  onNavigate,
  onOpenWorkbenchNav,
  onOpenBidbotSettings,
  onOpenLocalRootFolder,
}) => {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const warmTimerRef = useRef<number | null>(null);

  const handleIntentEnter = (targetRoute: PortalRoute) => {
    if (warmTimerRef.current !== null) {
      window.clearTimeout(warmTimerRef.current);
    }
    warmTimerRef.current = window.setTimeout(() => {
      warmTimerRef.current = null;
      warmRouteOnIntent(targetRoute);
    }, 65);
  };

  const handleIntentLeave = () => {
    if (warmTimerRef.current !== null) {
      window.clearTimeout(warmTimerRef.current);
      warmTimerRef.current = null;
    }
  };

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpenFor(null);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => {
      document.removeEventListener('click', onDocClick);
      if (warmTimerRef.current !== null) {
        window.clearTimeout(warmTimerRef.current);
      }
    };
  }, []);

  const activeNav = currentRoute === 'notice_detail' ? 'notices' : currentRoute;
  const { containerRef: navLinksRef, thumbRef: navThumbRef } = useFluidSlidingPill<HTMLUListElement>(
    'a.active',
    activeNav,
    NAV_ELASTIC_PILL_SPRING,
    { itemSelector: 'a[data-nav]', magneticPull: 0.14, liquidDroplet: true },
  );
  const hasAssistantIdentity = bidbotStatus.reachable && bidbotStatus.running &&
    bidbotStatus.configured && bidbotStatus.local_ready;
  const wbUsername = workbenchSession?.authenticated ? (workbenchSession.user?.username || '') : '';
  const hasWorkbenchIdentity = Boolean(wbUsername);
  const showIdentity = hasWorkbenchIdentity || (!portalSignedOut && hasAssistantIdentity);

  const owner = hasWorkbenchIdentity
    ? `workbench:${wbUsername}:${workbenchSession?.workbench_url || ''}`
    : JSON.stringify([bidbotStatus.enterprise_name, bidbotStatus.user_name, bidbotStatus.credit_code_masked]);
  const menuOpen = showIdentity && openFor === owner;
  useEffect(() => {
    if (!menuOpen) setOpenFor(null);
  }, [menuOpen]);

  const shortLabel = hasWorkbenchIdentity
    ? `已登录（${wbUsername}）`
    : ([bidbotStatus.user_name, bidbotStatus.enterprise_name].filter(Boolean).join(' · ')
      || bidbotStatus.display_name || '助手已配置');
  const avatarChar = (wbUsername || shortLabel).slice(0, 1).toUpperCase();
  const saveDirText =
    bidbotStatus.download_dir || bidbotStatus.default_download_dir || '下载\\弈举招标文件';

  return (
    <header id="copilot-header">
      <nav>
        <div className="container bvp-lg-surface" id="copilot-nav-container">
          <div className="bvp-nav-left">
            <a
              href="#home"
              className="logo yiju-brand"
              aria-label="弈举智能投标首页"
              data-nav="home"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('home');
              }}
            >
              <img className="yiju-lockup" alt="YIJU" src={darkHeader ? lightLockup : lockup} />
              <span className="yiju-brand-name">弈举智能投标</span>
            </a>
          </div>

          <ul className="nav-links bvp-lg-pill-track" ref={navLinksRef}>
            {NAV_TABS.map((tab) => {
              const isActive = tab.route === activeNav;
              return (
                <li key={tab.route}>
                  <a
                    href={`#${tab.route}`}
                    data-nav={tab.route}
                    className={isActive ? 'active' : undefined}
                    aria-current={isActive ? 'page' : undefined}
                    onPointerEnter={() => handleIntentEnter(tab.route)}
                    onPointerLeave={handleIntentLeave}
                    onFocus={() => warmRouteOnIntent(tab.route)}
                    onClick={(e) => {
                      e.preventDefault();
                      if (tab.route === 'workbench') {
                        onOpenWorkbenchNav();
                      } else {
                        onNavigate(tab.route);
                      }
                    }}
                  >
                    {tab.label}
                    {tab.route === 'workbench' && <ProtoIcon name="external" size={14} />}
                  </a>
                </li>
              );
            })}
            <span className="bvp-lg-pill-thumb" ref={navThumbRef} aria-hidden="true" />
          </ul>

          <div className="nav-right">
            {showThemeSwitch && onThemeChange && (
              <>
                <ThemeSwitch theme={theme} onThemeChange={onThemeChange} variant="navbar" />
                <span className="bvp-nav-brand-sep" aria-hidden="true" />
              </>
            )}
            {showIdentity ? (
              <div className={`user-dropdown ${menuOpen ? 'open' : ''}`} ref={dropdownRef}>
                <button
                  type="button"
                  className="user-dropdown-toggle"
                  id="copilot-user-dropdown-btn"
                  title={shortLabel}
                  aria-expanded={menuOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenFor(menuOpen ? null : owner);
                  }}
                >
                  <span className="user-avatar">{avatarChar}</span>
                  <span className="user-name">{shortLabel}</span>
                  <span className="dropdown-arrow">
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </span>
                </button>

                <div className="user-dropdown-menu">
                  <div id="home-logged-user-pill" className="b196-company">
                    <strong>{hasAssistantIdentity ? bidbotStatus.enterprise_name || '本机企业' : '弈举投标工作台'}</strong>
                    <br />
                    {hasAssistantIdentity ? `联系人：${bidbotStatus.user_name || '未填写'}` : `账号：${wbUsername}`}
                    {menuOpen && hasAssistantIdentity && bidbotStatus.running && (
                      <SettlementMobile identity={bidbotStatus} />
                    )}
                    {hasAssistantIdentity && hasWorkbenchIdentity && (
                      <>
                        <br />
                        工作台账号：{wbUsername}
                      </>
                    )}
                    <div>
                      <span className="bvp-ukey-status-tag">
                        {hasAssistantIdentity
                          ? (hasWorkbenchIdentity ? '助手已配置 · 工作台已登录' : '助手已配置 · 工作台未登录')
                          : '工作台已登录'}
                      </span>
                    </div>
                  </div>

                  {hasWorkbenchIdentity && (
                    <a
                      href="#workbench-home"
                      onClick={(e) => {
                        e.preventDefault();
                        setOpenFor(null);
                        onOpenWorkbenchNav();
                      }}
                    >
                      <ProtoIcon name="external" size={15} />
                      <span>进入弈举投标工作台</span>
                    </a>
                  )}

                  <a
                    href={bidbotStatus.reachable ? '#open-save-dir' : undefined}
                    aria-disabled={!bidbotStatus.reachable}
                    style={bidbotStatus.reachable ? undefined : { opacity: 0.5, cursor: 'not-allowed' }}
                    id="dropdown-open-save-dir-link"
                    title={bidbotStatus.reachable ? saveDirText : '请先启动弈举投标助手'}
                    onClick={(e) => {
                      e.preventDefault();
                      if (!bidbotStatus.reachable) return;
                      setOpenFor(null);
                      onOpenLocalRootFolder();
                    }}
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                    </svg>
                    <span>打开本地保存目录</span>
                  </a>

                  <a
                    href="#ukey-settings"
                    id="dropdown-open-ukey-settings-link"
                    onClick={(e) => {
                      e.preventDefault();
                      setOpenFor(null);
                      onOpenBidbotSettings();
                    }}
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M10 2h4l.6 2.6 2.1 1.2 2.6-.8 2 3.5-2 1.8v3.4l2 1.8-2 3.5-2.6-.8-2.1 1.2L14 22h-4l-.6-2.6-2.1-1.2-2.6.8-2-3.5 2-1.8v-3.4l-2-1.8 2-3.5 2.6.8 2.1-1.2z" />
                      <circle cx="12" cy="12" r="3.5" />
                    </svg>
                    <span>打开弈举投标助手设置</span>
                  </a>
                  <hr className="portal-signout-divider" />
                  <a href="#sign-out" className="portal-signout" onClick={(e) => {
                    e.preventDefault();
                    setOpenFor(null);
                    onSignOut();
                  }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5" />
                    </svg>
                    <span>退出登录</span>
                  </a>
                </div>
              </div>
            ) : portalSignedOut ? (
              <>
                {hasAssistantIdentity && (
                  <button
                    type="button"
                    data-nav="restore-assistant"
                    className="bvp-restore-assistant-btn bvp-nav-ghost-action"
                    onClick={onRestoreAssistant}
                    title="仅显示本机助手配置的企业和用户，无需登录工作台"
                  >
                    显示本机用户
                  </button>
                )}
                <a href="#workbench" data-nav="login" className="bvp-nav-ghost-action" onClick={(e) => {
                  e.preventDefault();
                  onNavigate('workbench');
                }}>登录</a>
              </>
            ) : (
              <a
                href="#ukey-settings"
                data-nav="login"
                id="nav-ukey-config-btn"
                className="bvp-nav-ghost-action"
                title={
                  bidbotStatus.reachable
                    ? '打开弈举投标助手设置'
                    : '下载或启动弈举投标助手'
                }
                onClick={(e) => {
                  e.preventDefault();
                  onOpenBidbotSettings();
                }}
              >
                {bidbotStatus.reachable ? '配置助手' : '获取助手'}
              </a>
            )}
            <a
              className="yiju-downloads"
              href="#download_extract"
              data-nav="download_extract"
              aria-current={activeNav === 'download_extract' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                onNavigate('download_extract');
              }}
            >
              获取招标文件
            </a>
          </div>
        </div>
      </nav>
    </header>
  );
};
