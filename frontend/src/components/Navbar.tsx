import React, { useEffect, useRef, useState } from 'react';
import type { BidbotBridgeStatus, PortalRoute } from '../types/api';

interface NavbarProps {
  currentRoute: PortalRoute;
  bidbotStatus: BidbotBridgeStatus;
  bucketCount: number;
  onNavigate: (route: PortalRoute) => void;
  onOpenBucket: () => void;
  onOpenBidbotSettings: () => void;
  onOpenLocalRootFolder: () => void;
}

const NAV_TABS: Array<{ route: PortalRoute; label: string; external?: boolean }> = [
  { route: 'home', label: '首页' },
  { route: 'product', label: '产品介绍' },
  { route: 'notices', label: '标讯大厅' },
  { route: 'download_extract', label: '下载与解压' },
  { route: 'support', label: '产品支持' },
  { route: 'workbench', label: '弈举工作台', external: true },
];

export const Navbar: React.FC<NavbarProps> = ({
  currentRoute,
  bidbotStatus,
  bucketCount,
  onNavigate,
  onOpenBucket,
  onOpenBidbotSettings,
  onOpenLocalRootFolder,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  const activeNav = currentRoute === 'notice_detail' ? 'notices' : currentRoute;
  const bucketLabel = `已下载招标文件 (${bucketCount})`;

  // 右上角始终只展示本机 bidbot (UKey) 用户信息，彻底解除工作台账号耦合：
  // 1) bidbot 在线且已配置：始终显示 UKey 配置的联系人 / 企业名称
  // 2) bidbot 未运行或未配置：显示简洁的 UKey 配置入口，点击直接唤起/引导本机配置
  const hasUKeyIdentity = bidbotStatus.reachable && bidbotStatus.configured;
  const ukeyShortLabel = bidbotStatus.user_name
    ? bidbotStatus.enterprise_name
      ? `${bidbotStatus.user_name} · ${bidbotStatus.enterprise_name}`
      : bidbotStatus.user_name
    : bidbotStatus.enterprise_name || bidbotStatus.display_name || 'UKey 已配置';
  const ukeyFullTitle = [bidbotStatus.enterprise_name, bidbotStatus.user_name]
    .filter(Boolean)
    .join(' · ');
  const avatarChar = (bidbotStatus.user_name || bidbotStatus.enterprise_name || 'U')
    .slice(0, 1)
    .toUpperCase();
  const saveDirText =
    bidbotStatus.download_dir || bidbotStatus.default_download_dir || '下载\\弈举招标文件';

  return (
    <header id="copilot-header">
      <nav>
        <div className="container" id="copilot-nav-container">
          <a
            href="#home"
            className="logo"
            data-nav="home"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('home');
            }}
          >
            <img className="brand__mark bv329" alt="" src="/assets/brand-logo.png" />
            <span className="logo-text">
              弈举智能投标<small>BIDVOLT</small>
            </span>
          </a>

          <ul className="nav-links">
            {NAV_TABS.map((tab) => {
              const isActive = tab.route === activeNav;
              return (
                <li key={tab.route}>
                  <a
                    href={`#${tab.route}`}
                    data-nav={tab.route}
                    className={isActive ? 'active' : undefined}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate(tab.route);
                    }}
                  >
                    {tab.label}
                    {tab.external && (
                      <svg
                        width="11"
                        height="11"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                        <polyline points="15 3 21 3 21 9" />
                        <line x1="10" y1="14" x2="21" y2="3" />
                      </svg>
                    )}
                  </a>
                </li>
              );
            })}
          </ul>

          <div className="nav-right">
            <button
              type="button"
              className="bv-nav-bucket-btn"
              id="nav-download-bucket-btn"
              title={bucketLabel}
              aria-label={bucketLabel}
              aria-controls="bv-download-bucket-drawer"
              onClick={onOpenBucket}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                stroke="currentColor"
                fill="none"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 6a2 2 0 0 1 2-2h5l2.5 2.5H20a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM12 10v6m-3-3 3 3 3-3" />
              </svg>
              <span
                className="bv-bucket-count-badge"
                id="nav-download-bucket-count"
                hidden={!bucketCount}
              >
                {bucketCount}
              </span>
            </button>

            {hasUKeyIdentity ? (
              <div className={`user-dropdown ${menuOpen ? 'open' : ''}`} ref={dropdownRef}>
                <button
                  type="button"
                  className="user-dropdown-toggle"
                  id="copilot-user-dropdown-btn"
                  title={ukeyFullTitle || 'UKey 已配置'}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen((prev) => !prev);
                  }}
                >
                  <span className="user-avatar">{avatarChar}</span>
                  <span className="user-name">{ukeyShortLabel}</span>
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
                    <strong>{bidbotStatus.enterprise_name || '本地 UKey 企业'}</strong>
                    {bidbotStatus.user_name && (
                      <>
                        <br />
                        联系人：{bidbotStatus.user_name}
                      </>
                    )}
                    <div>
                      <span className="bvp-ukey-status-tag">UKey 已配置 · 本机直连</span>
                    </div>
                  </div>

                  <a
                    href="#open-save-dir"
                    id="dropdown-open-save-dir-link"
                    title={saveDirText}
                    onClick={(e) => {
                      e.preventDefault();
                      setMenuOpen(false);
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
                      setMenuOpen(false);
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
                      <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                    </svg>
                    <span>重新配置 UKey 信息</span>
                  </a>

                  <a
                    href="#download_extract"
                    id="dropdown-open-bucket-link"
                    onClick={(e) => {
                      e.preventDefault();
                      setMenuOpen(false);
                      onOpenBucket();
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
                      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                    </svg>
                    <span>
                      已下载招标文件{bucketCount > 0 ? ` (${bucketCount})` : ''}
                    </span>
                  </a>
                </div>
              </div>
            ) : (
              <a
                href="#ukey-settings"
                data-nav="login"
                id="nav-ukey-config-btn"
                title={
                  bidbotStatus.reachable
                    ? '点击打开本机投标助手配置 UKey 与企业结算信息'
                    : '未检测到本地投标助手，点击下载或启动后配置 UKey'
                }
                onClick={(e) => {
                  e.preventDefault();
                  onOpenBidbotSettings();
                }}
              >
                {bidbotStatus.reachable ? '配置 UKey' : '未配置 UKey'}
              </a>
            )}
          </div>
        </div>
      </nav>
    </header>
  );
};
