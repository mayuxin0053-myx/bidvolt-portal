import React, { useEffect, useRef, useState } from 'react';
import type { Enterprise, PortalRoute, PortalUser } from '../types/api';

interface NavbarProps {
  currentRoute: PortalRoute;
  user: PortalUser | null;
  enterprise: Enterprise | null;
  bucketCount: number;
  onNavigate: (route: PortalRoute) => void;
  onOpenBucket: () => void;
  onOpenLogin: () => void;
  onOpenUKeySettings: () => void;
  onLogout: () => void;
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
  user,
  enterprise,
  bucketCount,
  onNavigate,
  onOpenBucket,
  onOpenLogin,
  onOpenUKeySettings,
  onLogout,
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
  const avatarChar = (user?.display_name || user?.username || 'U').slice(0, 1).toUpperCase();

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

            {user ? (
              <div className={`user-dropdown ${menuOpen ? 'open' : ''}`} ref={dropdownRef}>
                <button
                  type="button"
                  className="user-dropdown-toggle"
                  id="copilot-user-dropdown-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen((prev) => !prev);
                  }}
                >
                  <span className="user-avatar">{avatarChar}</span>
                  <span className="user-name">{user.display_name || user.username}</span>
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
                  {enterprise && (enterprise.name || enterprise.short_name) && (
                    <div id="home-logged-user-pill" className="b196-company">
                      {enterprise.name || enterprise.short_name}
                      {enterprise.short_name &&
                        enterprise.name &&
                        enterprise.short_name !== enterprise.name && (
                          <>
                            <br />
                            {enterprise.short_name}
                          </>
                        )}
                    </div>
                  )}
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
                      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                    </svg>
                    <span>
                      已下载招标文件{bucketCount > 0 ? ` (${bucketCount})` : ''}
                    </span>
                  </a>
                  <a
                    href="#ukey-settings"
                    id="dropdown-open-ukey-settings-link"
                    onClick={(e) => {
                      e.preventDefault();
                      setMenuOpen(false);
                      onOpenUKeySettings();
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
                    <span>UKey 检测与助手配置</span>
                  </a>
                  <hr />
                  <a
                    href="#logout"
                    id="dropdown-logout-link"
                    onClick={(e) => {
                      e.preventDefault();
                      setMenuOpen(false);
                      onLogout();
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
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <polyline points="16 17 21 12 16 7" />
                      <line x1="21" y1="12" x2="9" y2="12" />
                    </svg>
                    <span>退出登录</span>
                  </a>
                </div>
              </div>
            ) : (
              <a
                href="#login"
                data-nav="login"
                aria-haspopup="dialog"
                onClick={(e) => {
                  e.preventDefault();
                  onOpenLogin();
                }}
              >
                登录
              </a>
            )}
          </div>
        </div>
      </nav>
    </header>
  );
};
