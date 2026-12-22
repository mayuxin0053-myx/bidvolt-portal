import React, { useEffect, useRef, useState } from 'react';

type Theme = 'light' | 'dark';

export interface NoticeThemeProps {
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
}

export function ThemeSwitch({ theme, onThemeChange }: NoticeThemeProps) {
  return (
    <div className="bvp-nh-theme-switch" role="group" aria-label="标讯大厅主题">
      <button type="button" aria-pressed={theme === 'light'} onClick={() => onThemeChange('light')}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5" />
        </svg>
        浅色
      </button>
      <button type="button" aria-pressed={theme === 'dark'} onClick={() => onThemeChange('dark')}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" fill="currentColor" />
        </svg>
        深色
      </button>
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
