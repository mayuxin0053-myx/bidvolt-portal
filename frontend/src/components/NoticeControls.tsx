import React, { useEffect, useRef, useState } from 'react';
import lockup from '../assets/yiju-lockup.svg';
import lightLockup from '../assets/yiju-lockup-light.svg';
import { NAV_ELASTIC_PILL_SPRING, useFluidSlidingPill } from '../lib/fluidPhysics';
import type { PortalRoute } from '../types/api';

type Theme = 'light' | 'dark';

const PORTAL_FOOTER_NAV: Array<[PortalRoute, string]> = [
  ['home', '首页'],
  ['notices', '标讯大厅'],
  ['product', '产品介绍'],
  ['support', '产品支持'],
  ['download_extract', '获取招标文件'],
  ['workbench', '弈举投标工作台'],
];

export interface NoticeThemeProps {
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
}

export function ThemeSwitch({
  theme,
  onThemeChange,
  variant = 'default',
}: NoticeThemeProps & { variant?: 'default' | 'navbar' }) {
  const isNav = variant === 'navbar';
  const { containerRef, thumbRef } = useFluidSlidingPill<HTMLDivElement>(
    'button[aria-pressed="true"]',
    theme,
    isNav ? NAV_ELASTIC_PILL_SPRING : undefined,
    isNav ? { itemSelector: 'button', magneticPull: 0.12, liquidDroplet: true } : undefined,
  );
  return (
    <div
      ref={containerRef}
      className={`bvp-nh-theme-switch bvp-lg-pill-track${isNav ? ' bvp-nh-theme-switch--nav' : ''}`}
      role="group"
      aria-label="页面主题切换"
    >
      <button
        type="button"
        aria-pressed={theme === 'light'}
        aria-label="切换为浅色主题"
        title="浅色主题"
        onClick={() => onThemeChange('light')}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5" />
        </svg>
        <span>浅色</span>
      </button>
      <button
        type="button"
        aria-pressed={theme === 'dark'}
        aria-label="切换为深色主题"
        title="深色主题"
        onClick={() => onThemeChange('dark')}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" fill="currentColor" />
        </svg>
        <span>深色</span>
      </button>
      <span className="bvp-lg-pill-thumb" ref={thumbRef} aria-hidden="true" />
    </div>
  );
}

export function useNoticeRail(promoKey: string) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem(promoKey);
      return saved === null
        ? window.matchMedia('(min-width: 960px) and (max-width: 1179px)').matches
        : saved === '1';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setCollapsed(!collapsed);
    try {
      localStorage.setItem(promoKey, collapsed ? '0' : '1');
    } catch {
      // The rail still works without persistent storage.
    }
  };

  return [collapsed, toggle] as const;
}

export function StationStage({ className }: { className: string }) {
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!stageRef.current) return;
    const viewer = window.BVBox3D?.mount(stageRef.current, { initialModel: 'both', theme: 'dark' });
    return () => {
      if (typeof viewer === 'function') viewer();
      else viewer?.destroy?.();
    };
  }, []);

  return <div className={className} ref={stageRef} />;
}

export function noticeDeadline(notice: { bid_doc_sell_end: string; ended: boolean }) {
  let end = (notice.bid_doc_sell_end || '').trim().replace(' ', 'T');
  if (end.length === 10) end += 'T23:59:59';
  if (/T[0-9:.]+$/.test(end)) end += '+08:00';
  const days = Math.ceil((Date.parse(end) - Date.now()) / 86400000);
  const ended = notice.ended || days <= 0;
  return { days, ended };
}

export function PortalDarkFooter({
  onNavigate,
  theme = 'dark',
}: {
  onNavigate: (route: PortalRoute) => void;
  theme?: Theme;
}) {
  return (
    <footer className="bvp-hv2-footer" data-footer-theme={theme}>
      <img src={theme === 'light' ? lockup : lightLockup} alt="YIJU 弈举智能投标" />
      <div>
        {PORTAL_FOOTER_NAV.map(([route, label]) => (
          <button key={route} type="button" onClick={() => onNavigate(route)}>
            {label}
          </button>
        ))}
      </div>
      <a href="tel:15312065105">服务热线　15312065105</a>
      <span>© 2026 YIJU 弈举智能投标 · 南京东弈未来科技有限公司</span>
    </footer>
  );
}
