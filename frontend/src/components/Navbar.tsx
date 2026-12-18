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

const TABS: Array<{ route: PortalRoute; label: string; externalIcon?: boolean }> = [
  { route: 'home', label: '首页' },
  { route: 'product', label: '产品介绍' },
  { route: 'notices', label: '标讯大厅' },
  { route: 'download_extract', label: '下载与解压' },
  { route: 'support', label: '产品支持' },
  { route: 'workbench', label: '弈举工作台', externalIcon: true },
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
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  const activeTab: PortalRoute = currentRoute === 'notice_detail' ? 'notices' : currentRoute;

  return (
    <header className="bvp-header">
      <div className="bvp-header-inner">
        <a
          href="#home"
          className="bvp-brand"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('home');
          }}
        >
          <img src="/assets/brand-logo.png" alt="弈举智能投标" className="bvp-brand-logo" />
          <span className="bvp-brand-text">
            弈举智能投标
            <small>BIDVOLT</small>
          </span>
        </a>

        <nav className="bvp-nav" aria-label="主导航">
          {TABS.map((tab) => {
            const isActive = activeTab === tab.route;
            return (
              <a
                key={tab.route}
                href={`#${tab.route}`}
                className={`bvp-nav-link${isActive ? ' is-active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(tab.route);
                }}
              >
                <span>{tab.label}</span>
                {tab.externalIcon && (
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M7 17 17 7M9 7h8v8" />
                  </svg>
                )}
              </a>
            );
          })}
        </nav>

        <div className="bvp-header-right">
          <button
            type="button"
            className="bvp-icon-btn"
            title={`已下载招标文件 (${bucketCount})`}
            aria-label={`已下载招标文件 (${bucketCount})`}
            onClick={onOpenBucket}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 6a2 2 0 0 1 2-2h5l2.5 2.5H20a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" />
              <path d="M12 10v6m-3-3 3 3 3-3" />
            </svg>
            {bucketCount > 0 && <span className="bvp-badge-count">{bucketCount}</span>}
          </button>

          {user ? (
            <div className={`bvp-user-menu${menuOpen ? ' is-open' : ''}`} ref={dropdownRef}>
              <button
                type="button"
                className="bvp-user-trigger"
                onClick={() => setMenuOpen((v) => !v)}
              >
                <span className="bvp-avatar">{(user.display_name || user.username).slice(0, 1)}</span>
                <span className="bvp-user-name">{user.display_name || user.username}</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>

              {menuOpen && (
                <div className="bvp-dropdown">
                  <div className="bvp-dropdown-org">
                    <strong>{enterprise?.name || (user.is_super_admin ? '系统管理员（全局视图）' : '未绑定企业')}</strong>
                    <span>
                      {user.username}
                      {enterprise?.credit_code ? ` · ${enterprise.credit_code}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="bvp-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenBucket();
                    }}
                  >
                    已下载招标文件 ({bucketCount})
                  </button>
                  <button
                    type="button"
                    className="bvp-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenUKeySettings();
                    }}
                  >
                    UKey 与下载助手设置
                  </button>
                  <button
                    type="button"
                    className="bvp-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigate('download_extract');
                    }}
                  >
                    下载与解压管理
                  </button>
                  <hr />
                  <button
                    type="button"
                    className="bvp-dropdown-item is-danger"
                    onClick={() => {
                      setMenuOpen(false);
                      onLogout();
                    }}
                  >
                    退出登录
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button type="button" className="bvp-login-btn" onClick={onOpenLogin}>
              登录
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
