import React, { useEffect, useRef, useState } from 'react';
import { PortalDarkFooter, StationStage } from '../components/NoticeControls';
import { useFluidCardTilt, useFluidMagneticButton, useFluidSlidingPill } from '../lib/fluidPhysics';
import { smoothScrollToElement } from '../lib/smoothScroll';
import type { PortalRoute } from '../types/api';
import type { BVBox3DHandle } from '../types/prototypeGlobals';

interface ProductPageProps {
  theme: 'light' | 'dark';
  initialSection?: { id: string; seq: number } | null;
  onNavigate: (route: PortalRoute) => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro', plan?: 'api' | 'local') => void;
  onOpenVideo: () => void;
}

type StageKey = 'step1' | 'step2' | 'step3' | 'step4';
type Plan = 'api' | 'local';

const STAGES: Array<{
  key: StageKey;
  tab: string;
  detail: string;
  caption: string;
  src: string;
  zone: 'public' | 'intranet';
  url: string;
  badge: string;
}> = [
  {
    key: 'step1',
    tab: '01 免费查标拆包',
    detail: '在标讯智能展厅选定公告，弈举投标助手一键拉取招标文件并自动逐层解压。',
    caption: '已下载招标文件（弈举投标助手与招标文件预览）',
    src: '/assets/step1.webp',
    zone: 'public',
    url: 'portal.bidvolt.cn/#download_extract',
    badge: '公网标讯门户',
  },
  {
    key: 'step2',
    tab: '02 ★废标红线预警',
    detail: '自动拆解各标包限价、工期质保与强制门槛，逐条关联招标原文依据，开标前核清废标红线。',
    caption: '标书智能撰写第 1 步（标包结构化解析与要点汇总）',
    src: '/assets/step2.webp',
    zone: 'intranet',
    url: '192.168.10.88/projects/482613/parse',
    badge: '企业内网 · 局域网直连',
  },
  {
    key: 'step3',
    tab: '03 企业资料智能匹配',
    detail: '按产品、厂家、人员与业绩库自动量化匹配度，缺件一目了然、就地补传，锁定目录后再成稿。',
    caption: '标书智能撰写第 2 步（产品要求与企业资料匹配）',
    src: '/assets/step3.webp',
    zone: 'intranet',
    url: '192.168.10.88/projects/482613/materials',
    badge: '企业内网 · 资料不出网',
  },
  {
    key: 'step4',
    tab: '04 原文同屏纯净成稿',
    detail: '正文回归纯净 Word 标书排版，右侧直连招标文件原文暖黄高亮对照，每处响应有据可查。',
    caption: '标书智能撰写第 3 步（正文与招标原文同屏对照）',
    src: '/assets/step4.webp',
    zone: 'intranet',
    url: '192.168.10.88/projects/482613/editor',
    badge: '企业内网 · 纯净编审',
  },
];

const DEVICE_SPECS = {
  mini: {
    name: 'Mini',
    team: '小型投标团队',
    size: '12×12×4 cm',
    storage: '32GB / 6TB',
    capacity: '10~15 份并发',
  },
  pro: {
    name: 'Pro',
    team: '中大型投标团队',
    size: '18×18×10 cm',
    storage: '64GB / 30TB',
    capacity: '30~40 份并发',
  },
} as const;

function DevicePreview({ id, flagshipBadge }: { id: keyof typeof DEVICE_SPECS; flagshipBadge?: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const viewer = useRef<BVBox3DHandle | null>(null);
  const [face, setFace] = useState<'front' | 'back' | '3d'>('front');
  const { containerRef: faceSwitchRef, thumbRef: faceThumbRef } = useFluidSlidingPill<HTMLDivElement>(
    'button[aria-pressed="true"]',
    face,
  );
  const spec = DEVICE_SPECS[id];

  useEffect(() => {
    if (!stage.current) return undefined;
    const handle = window.BVBox3D?.mount(stage.current, {
      initialModel: id,
      theme: 'dark',
      compact: true,
      onViewChange: setFace,
    });
    if (typeof handle === 'function') return handle;
    viewer.current = handle ?? null;
    return () => {
      handle?.destroy?.();
      viewer.current = null;
    };
  }, [id]);

  return (
    <>
      <div className="bvp-pv2-device-head">
        <div>
          <div className="bvp-pv2-device-title-row">
            <h3>工作站 {spec.name}</h3>
            {flagshipBadge && <span className="bvp-pv2-flagship-badge"><i aria-hidden="true">✦</i> {flagshipBadge}</span>}
          </div>
          {!flagshipBadge && <span>{spec.team}</span>}
        </div>
        <div ref={faceSwitchRef} className="bvp-pv2-face-switch bvp-lg-pill-track" role="group" aria-label={spec.name + ' 视角'}>
          {(['front', 'back'] as const).map((view) => (
            <button
              key={view}
              type="button"
              data-face={view === 'front' ? 'Front' : 'Back'}
              aria-pressed={face === view}
              onClick={() => viewer.current?.setView?.(view)}
            >
              {view === 'front' ? '正面' : '插口面'}
            </button>
          ))}
          <span className="bvp-lg-pill-thumb" ref={faceThumbRef} aria-hidden="true" />
        </div>
      </div>
      <div className="bvp-pv2-stage" ref={stage} aria-label={spec.name + ' 3D 模型'} />
    </>
  );
}

function CheckBadge() {
  return (
    <span className="bvp-pv2-check-icon" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
        <path d="m3.5 8.3 2.9 2.9 6.1-6.4" />
      </svg>
    </span>
  );
}

function UpRightArrow() {
  return (
    <svg className="bvp-pv2-upright-arrow" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 11.5 11.5 4.5M5.5 4.5h6v6" />
    </svg>
  );
}

function ArchIcon({ kind }: { kind: 'notice' | 'assistant' | 'station' }) {
  const paths = {
    notice: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
    assistant: 'M3 4h18v11H3zM9 19h6M12 15v4',
    station: 'M12 2 20 6v12l-8 4-8-4V6zM4 6l8 4 8-4M12 10v12',
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[kind]} />
    </svg>
  );
}

function Arrow() {
  return (
    <svg className="bvp-pv2-flow-arrow" viewBox="0 0 58 20" aria-hidden="true">
      <path d="M2 10h48m-8-7 8 7-8 7" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PublicGlobeWatermark() {
  const landDots: Array<[number, number, number?]> = [
    // Europe & North Eurasia cluster
    [74, 58, 1.5], [82, 54], [90, 52, 1.5], [98, 55], [106, 50, 1.6], [115, 48], [124, 51, 1.5], [133, 54], [142, 57, 1.5], [151, 61],
    [68, 67], [77, 65, 1.6], [86, 63], [95, 62, 1.7], [104, 60], [113, 59, 1.6], [122, 60], [131, 62, 1.7], [140, 65], [149, 68, 1.5], [158, 72],
    // East Asia / China focal cluster
    [92, 73], [101, 71, 1.6], [110, 70, 1.8], [119, 71, 1.8], [128, 73, 1.9], [137, 75, 1.9], [146, 78, 1.7], [155, 81], [163, 85, 1.5],
    [98, 82], [107, 81, 1.7], [116, 80, 1.9], [125, 82, 2.1], [134, 84, 2.1], [143, 86, 1.9], [152, 89, 1.7], [160, 93],
    [104, 92], [113, 91, 1.7], [122, 92, 1.9], [131, 94, 2.0], [140, 96, 1.9], [148, 99, 1.6], [156, 103],
    [115, 102], [124, 103, 1.7], [133, 105, 1.8], [141, 108, 1.6], [149, 112],
    // South / SE Asia & Africa arc
    [62, 86], [70, 89, 1.5], [78, 93], [85, 98, 1.5], [66, 98], [74, 103, 1.6], [82, 108], [72, 115, 1.5], [79, 122], [76, 131],
    [126, 116, 1.5], [134, 119, 1.6], [142, 123], [150, 128, 1.5], [138, 133], [147, 139, 1.6], [156, 145], [164, 151, 1.5],
    // High-latitude & oceanic relay nodes
    [54, 74], [48, 92], [56, 112], [96, 118], [108, 126], [120, 138], [171, 106], [176, 118],
  ];
  return (
    <svg className="bvp-pv2-globe-watermark" viewBox="0 0 220 220" aria-hidden="true">
      <defs>
        <radialGradient id="bvp-pv2-globe-fill" cx="42%" cy="36%" r="68%">
          <stop offset="0" stopColor="currentColor" stopOpacity=".24" />
          <stop offset=".62" stopColor="currentColor" stopOpacity=".09" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
        </radialGradient>
        <clipPath id="bvp-pv2-globe-clip"><circle cx="112" cy="110" r="92" /></clipPath>
      </defs>
      <circle cx="112" cy="110" r="92" fill="url(#bvp-pv2-globe-fill)" stroke="currentColor" strokeOpacity=".34" strokeWidth="1" />
      <g clipPath="url(#bvp-pv2-globe-clip)" fill="none" stroke="currentColor" strokeOpacity=".3" strokeWidth=".8" strokeDasharray="1.6 3.6">
        <ellipse cx="112" cy="110" rx="34" ry="92" />
        <ellipse cx="112" cy="110" rx="64" ry="92" />
        <ellipse cx="112" cy="110" rx="92" ry="34" />
        <ellipse cx="112" cy="110" rx="92" ry="64" />
        <path d="M20 110h184M28 72h168M28 148h168" />
      </g>
      <g clipPath="url(#bvp-pv2-globe-clip)" fill="none" stroke="currentColor" strokeOpacity=".38" strokeWidth="1">
        <path d="M77 65Q108 46 134 84" />
        <path d="M95 62Q126 64 143 86" />
        <path d="M134 84Q152 108 147 139" />
      </g>
      <g clipPath="url(#bvp-pv2-globe-clip)" fill="currentColor">
        {landDots.map(([cx, cy, r = 1.2], index) => (
          <circle key={index} cx={cx} cy={cy} r={r} opacity={r >= 1.8 ? .82 : .56} />
        ))}
      </g>
    </svg>
  );
}

function PublicLaptopGraphic() {
  return (
    <svg className="bvp-pv2-laptop-svg" viewBox="0 0 332 198" aria-hidden="true">
      <defs>
        <linearGradient id="bvp-pv2-plinth-top" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--pv2-plinth-top-a)" />
          <stop offset="1" stopColor="var(--pv2-plinth-top-b)" />
        </linearGradient>
        <linearGradient id="bvp-pv2-plinth-side" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--pv2-plinth-side-a)" />
          <stop offset=".5" stopColor="var(--pv2-plinth-side-b)" />
          <stop offset="1" stopColor="var(--pv2-plinth-side-a)" />
        </linearGradient>
        <linearGradient id="bvp-pv2-alu-deck" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f3f6f9" />
          <stop offset=".68" stopColor="#cfd8e0" />
          <stop offset="1" stopColor="#aebbc6" />
        </linearGradient>
        <linearGradient id="bvp-pv2-alu-lip" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#8d9ca8" />
          <stop offset=".18" stopColor="#c7d1d9" />
          <stop offset=".5" stopColor="#e5ecf1" />
          <stop offset=".82" stopColor="#c2cdd6" />
          <stop offset="1" stopColor="#8897a3" />
        </linearGradient>
        <linearGradient id="bvp-pv2-lid-bezel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1b262f" />
          <stop offset="1" stopColor="#0d141a" />
        </linearGradient>
      </defs>

      {/* Plinth drop shadow */}
      <ellipse cx="152" cy="186" rx="134" ry="10" fill="var(--pv2-plinth-shadow)" />

      {/* 3D Perspective Beveled Plinth */}
      <path d="M20 165 L284 165 L284 176 Q284 184 272 184 L32 184 Q20 184 20 176 Z" fill="url(#bvp-pv2-plinth-side)" />
      <path d="M44 139 L260 139 Q267 139 271 144 L283 162 Q286 167 278 167 L26 167 Q18 167 21 162 L33 144 Q37 139 44 139 Z" fill="url(#bvp-pv2-plinth-top)" stroke="var(--pv2-plinth-stroke)" strokeWidth="1" />

      {/* Laptop contact shadow on plinth */}
      <ellipse cx="152" cy="159" rx="108" ry="6" fill="rgba(9, 24, 34, .24)" />

      {/* Display Lid (Retina Bezel) */}
      <rect x="61" y="12" width="182" height="118" rx="8" fill="url(#bvp-pv2-lid-bezel)" stroke="#687a88" strokeWidth="1" />
      <circle cx="152" cy="16.5" r="1.3" fill="#46c3a9" />

      {/* Screen Content: Miniature BidVolt Notice Hall UI */}
      <g transform="translate(67, 20)">
        <rect width="170" height="103" rx="3" fill="#f7faf9" />
        {/* Top Portal Navbar */}
        <rect width="170" height="13" rx="3" fill="#ffffff" />
        <rect y="12.5" width="170" height=".6" fill="#e1ebe8" />
        <rect x="6" y="4" width="11" height="5" rx="1.4" fill="#0f766e" />
        <rect x="20" y="5.2" width="22" height="2.6" rx="1.3" fill="#21403b" opacity=".75" />
        <rect x="62" y="4.5" width="44" height="4" rx="2" fill="#e6f4f0" />
        {/* Left Sidebar */}
        <rect y="13" width="29" height="90" fill="#eff6f4" />
        <rect x="28.6" y="13" width=".6" height="90" fill="#dde9e5" />
        <rect x="4" y="19" width="21" height="5.5" rx="2" fill="#d6efe8" />
        <rect x="6" y="20.8" width="12" height="2" rx="1" fill="#0f766e" />
        <rect x="6" y="29" width="15" height="2" rx="1" fill="#8ca8a3" />
        <rect x="6" y="35.5" width="17" height="2" rx="1" fill="#9fb7b2" />
        <rect x="6" y="42" width="13" height="2" rx="1" fill="#9fb7b2" />
        <rect x="6" y="48.5" width="16" height="2" rx="1" fill="#9fb7b2" />
        {/* Main Hall Table */}
        <rect x="36" y="19" width="26" height="4" rx="1.5" fill="#132e2a" opacity=".82" />
        <rect x="36" y="27" width="124" height="8" rx="2" fill="#ffffff" stroke="#e2ece9" strokeWidth=".6" />
        {/* Notice Rows */}
        {[39, 53, 67, 81].map((y, idx) => (
          <g key={y} transform={`translate(36, ${y})`}>
            <rect width="124" height="11" rx="2" fill="#ffffff" stroke="#e5efec" strokeWidth=".6" />
            <rect x="4" y="3" width="12" height="4.5" rx="1.5" fill={idx === 0 ? '#d8f3ec' : '#edf4f2'} />
            <rect x="19" y="3.3" width={idx % 2 === 0 ? 58 : 48} height="2.4" rx="1.2" fill="#284641" opacity=".78" />
            <rect x="19" y="7.1" width="32" height="1.7" rx=".8" fill="#94ada8" />
          </g>
        ))}
        {/* Subtle Glass Reflection */}
        <path d="M112 0 L170 0 L170 72 Z" fill="#ffffff" opacity=".2" />
      </g>

      {/* Hinge */}
      <rect x="76" y="128.5" width="152" height="2.5" rx="1" fill="#1d2730" />

      {/* Perspective Brushed-Aluminum Keyboard Deck */}
      <path d="M60 131 L244 131 L265 153 L39 153 Z" fill="url(#bvp-pv2-alu-deck)" stroke="#f8fbfd" strokeWidth=".7" />

      {/* Recessed Dark Chiclet Keywell */}
      <path d="M68 133.5 L236 133.5 L247 145.2 L57 145.2 Z" fill="#1e2730" />
      {/* Miniature Key Rows */}
      <g fill="#35424e">
        <path d="M70 134.8 L234 134.8 L235.5 136.4 L68.5 136.4 Z" />
        <path d="M67.5 137.3 L236.5 137.3 L238.5 139.3 L65.5 139.3 Z" />
        <path d="M64.8 140.2 L239.2 140.2 L241.3 142.2 L62.7 142.2 Z" />
        <path d="M62 143 L242 143 L243.8 144.6 L60.2 144.6 Z" />
      </g>

      {/* Perspective Trackpad */}
      <path d="M126 146.5 L178 146.5 L182 151.6 L122 151.6 Z" fill="#c1ccd5" stroke="#9aa8b4" strokeWidth=".6" />

      {/* Front Aluminum Lip + Thumb Notch */}
      <path d="M39 153 L265 153 L265 156.5 Q265 158.5 259 158.5 L45 158.5 Q39 158.5 39 156.5 Z" fill="url(#bvp-pv2-alu-lip)" />
      <path d="M136 153 L168 153 Q166 155.4 162 155.4 L142 155.4 Q138 155.4 136 153 Z" fill="#7c8b97" />
    </svg>
  );
}

function SignalBroadcastIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
      <path d="M8 8a5.7 5.7 0 0 0 0 8M16 8a5.7 5.7 0 0 1 0 8M5 5a9.9 9.9 0 0 0 0 14M19 5a9.9 9.9 0 0 1 0 14" />
    </svg>
  );
}

function DocMiniIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" fill="none">
      <path d="M4.5 2.5h7.2l3.8 3.8v11.2H4.5z" fill="currentColor" fillOpacity=".18" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M11.7 2.5v3.8h3.8M7 9.5h6M7 12.3h6M7 15h3.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function FolderMiniIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" fill="none">
      <path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h4l1.6 1.8H16a1.5 1.5 0 0 1 1.5 1.5v7.7A1.5 1.5 0 0 1 16 16.5H4A1.5 1.5 0 0 1 2.5 15z" fill="currentColor" fillOpacity=".26" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function VaultLockIcon() {
  return (
    <svg viewBox="0 0 22 22" aria-hidden="true" fill="none">
      <path d="M7.5 9.5V7.2a3.5 3.5 0 0 1 7 0v2.3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="4.5" y="9.2" width="13" height="9.8" rx="2.4" fill="currentColor" />
      <circle cx="11" cy="13.4" r="1.15" fill="var(--pv2-lock-cutout, #ffffff)" />
      <path d="M11 14.3v2" stroke="var(--pv2-lock-cutout, #ffffff)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function TinyLockIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none">
      <path d="M5.4 6.8V5.1a2.6 2.6 0 0 1 5.2 0v1.7" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      <rect x="3.4" y="6.6" width="9.2" height="6.8" rx="1.6" fill="currentColor" />
      <circle cx="8" cy="9.8" r=".85" fill="var(--pv2-pill-cutout, #ffffff)" />
    </svg>
  );
}

function SolidRedPadlockIcon() {
  return (
    <svg className="bvp-pv2-red-padlock" viewBox="0 0 24 26" aria-hidden="true" fill="none">
      <path d="M7.8 11V7.8a4.2 4.2 0 0 1 8.4 0V11" stroke="#e04f5f" strokeWidth="2.2" strokeLinecap="round" />
      <rect x="4.5" y="10.5" width="15" height="12" rx="3" fill="url(#bvp-pv2-red-lock)" />
      <circle cx="12" cy="15.7" r="1.35" fill="#fff5f6" />
      <path d="M12 16.8v2.4" stroke="#fff5f6" strokeWidth="1.8" strokeLinecap="round" />
      <defs>
        <linearGradient id="bvp-pv2-red-lock" x1="4.5" y1="10.5" x2="19.5" y2="22.5" gradientUnits="userSpaceOnUse">
          <stop stopColor="#ff7483" />
          <stop offset="1" stopColor="#d92d43" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function EmeraldGlassShield() {
  return (
    <svg className="bvp-pv2-emerald-shield" viewBox="0 0 76 88" aria-hidden="true">
      <defs>
        <radialGradient id="bvp-pv2-shield-aura" cx="50%" cy="48%" r="52%">
          <stop offset="0" stopColor="#5eead4" stopOpacity=".42" />
          <stop offset="1" stopColor="#5eead4" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="bvp-pv2-shield-rim" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#d4fff5" />
          <stop offset=".5" stopColor="#6ee7cf" />
          <stop offset="1" stopColor="#177e6c" />
        </linearGradient>
        <linearGradient id="bvp-pv2-shield-facet-l" x1="0" y1="0" x2=".9" y2="1">
          <stop offset="0" stopColor="#a7f9e8" />
          <stop offset=".55" stopColor="#46c4a8" />
          <stop offset="1" stopColor="#1b8b75" />
        </linearGradient>
        <linearGradient id="bvp-pv2-shield-facet-r" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5fd4ba" />
          <stop offset=".55" stopColor="#1e947d" />
          <stop offset="1" stopColor="#0d5b4c" />
        </linearGradient>
      </defs>
      <ellipse cx="38" cy="45" rx="35" ry="41" fill="url(#bvp-pv2-shield-aura)" />
      {/* Outer 3D Beveled Rim */}
      <path d="M38 8 C47 13 56 15.5 64 17.5 V39.5 C64 56.5 53.2 69.5 38 78 C22.8 69.5 12 56.5 12 39.5 V17.5 C20 15.5 29 13 38 8 Z" fill="url(#bvp-pv2-shield-rim)" stroke="#e6fff9" strokeOpacity=".85" strokeWidth="1.2" />
      {/* Inner Faceted Crystal Core */}
      <path d="M38 13.2 C45.5 17.2 53 19.3 59.4 21 V39.3 C59.4 53.6 50.3 64.6 38 72.1 C25.7 64.6 16.6 53.6 16.6 39.3 V21 C23 19.3 30.5 17.2 38 13.2 Z" fill="url(#bvp-pv2-shield-facet-l)" />
      <path d="M38 13.2 C45.5 17.2 53 19.3 59.4 21 V39.3 C59.4 53.6 50.3 64.6 38 72.1 Z" fill="url(#bvp-pv2-shield-facet-r)" />
      {/* Center Ridge Highlight */}
      <path d="M38 13.5 V71.8" stroke="#d9fff6" strokeOpacity=".55" strokeWidth="1" />
      <path d="M18.5 22.2 C25 20.5 31.5 18.4 38 14.8" fill="none" stroke="#f0fffb" strokeOpacity=".7" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function ChapterBar({ number, name, children }: { number: string; name: string; children?: React.ReactNode }) {
  return (
    <div className="bvp-pv2-chapter-bar">
      <div className="bvp-pv2-chapter-tag">
        <span className="bvp-pv2-chapter-num">{number}</span>
        <span className="bvp-pv2-chapter-name">{name}</span>
      </div>
      <span className="bvp-pv2-chapter-rule" aria-hidden="true" />
      {children}
    </div>
  );
}

function PlanSegmentedSwitch({
  plan,
  onChange,
  architecture = false,
}: {
  plan: Plan;
  onChange: (next: Plan) => void;
  architecture?: boolean;
}) {
  const { containerRef, thumbRef } = useFluidSlidingPill<HTMLDivElement>(
    'button[aria-pressed="true"]',
    plan,
  );
  return (
    <div
      ref={containerRef}
      className="bvp-pv2-switch bvp-lg-pill-track bvp-lg-surface"
      role="group"
      aria-label={architecture ? '部署方案' : 'Pro 模型方案'}
    >
      <button type="button" aria-pressed={plan === 'api'} onClick={() => onChange('api')}>
        {architecture ? '官方 API 方案' : '官方 API 版'}
      </button>
      <button type="button" aria-pressed={plan === 'local'} onClick={() => onChange('local')}>
        {architecture ? '本地模型方案 · 纯内网' : '本地模型版·纯内网'}
      </button>
      <span className="bvp-lg-pill-thumb" ref={thumbRef} aria-hidden="true" />
    </div>
  );
}

export const ProductPage: React.FC<ProductPageProps> = ({
  theme,
  initialSection,
  onNavigate,
  onOpenBuy,
  onOpenVideo,
}) => {
  const [activeStage, setActiveStage] = useState<StageKey>('step1');
  const [plan, setPlan] = useState<Plan>('api');
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; actualSize: boolean } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const lightboxDialogRef = useRef<HTMLDialogElement>(null);
  const { containerRef: stageTabsRef, thumbRef: stageThumbRef } = useFluidSlidingPill<HTMLDivElement>(
    'button[aria-selected="true"]',
    activeStage,
  );
  const heroBuyMagRef = useFluidMagneticButton<HTMLButtonElement>(8.5, 5.5);
  const heroVideoMagRef = useFluidMagneticButton<HTMLButtonElement>(8.5, 5.5);
  const miniCardTiltRef = useFluidCardTilt<HTMLElement>(6.5);
  const proCardTiltRef = useFluidCardTilt<HTMLElement>(6.0);
  const currentStage = STAGES.find((stage) => stage.key === activeStage) ?? STAGES[0];
  const local = plan === 'local';

  useEffect(() => {
    const root = rootRef.current;
    if (!root || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const targets = Array.from(root.querySelectorAll<HTMLElement>('.bvp-pv2-act--02, .bvp-pv2-act--03'));
    if (!targets.length) return undefined;
    // When jumping directly to a target section (e.g. shared-element transition into pv2-act-03), reveal immediately
    if (initialSection?.id) {
      for (const el of targets) {
        el.classList.remove('will-reveal');
        el.classList.add('is-inview');
      }
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-inview');
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -40px 0px' },
    );
    for (const el of targets) {
      if (el.getBoundingClientRect().top < window.innerHeight * 0.92) {
        el.classList.add('is-inview');
      } else {
        el.classList.add('will-reveal');
        observer.observe(el);
      }
    }
    return () => observer.disconnect();
  }, [initialSection?.id, initialSection?.seq]);

  useEffect(() => {
    if (!initialSection?.id) return;
    // Ensure target section stays aligned in view (for non-VT fallback or same-page jump)
    if (document.documentElement.dataset.vtSharedCard === 'true') return;
    const target = document.getElementById(initialSection.id);
    if (target) {
      const top = target.getBoundingClientRect().top + window.scrollY - 82;
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
  }, [initialSection?.id, initialSection?.seq]);

  useEffect(() => {
    const dlg = lightboxDialogRef.current;
    if (!dlg) return;
    if (lightbox) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [lightbox]);

  const renderPlanSwitch = (architecture = false) => (
    <PlanSegmentedSwitch plan={plan} onChange={setPlan} architecture={architecture} />
  );

  const miniStationSpec = window.BVStationSpecs?.mini;
  const proStationSpec = window.BVStationSpecs?.pro;
  const miniStorage = miniStationSpec?.storage?.replace(/存储$/, '内网私有存储') || '32GB 内存 / 6TB 内网私有存储';
  const proStorage = proStationSpec?.storage?.replace(/存储$/, '海量存储') || '64GB 内存 / 30TB 海量存储';
  const miniSize = miniStationSpec ? `${miniStationSpec.size.join('×')} cm` : '12×12×4 cm';
  const proSize = proStationSpec ? `${proStationSpec.size.join('×')} cm` : '18×18×10 cm';
  const miniChecklist = [
    miniStorage,
    '支持 10~15 份标书并发智能编审',
    `${miniSize} 迷你静音机身，即插即用`,
    '预装智能写标与★废标红线核验',
    '统一多旗舰大模型 API 即开即用',
  ];
  const proChecklist = [
    proStorage,
    '支持 30~40 份标书高并发智能编审',
    `${proSize} 立式静音工作站，即插即用`,
    '包含 Mini 全部编审与★废标红线核验能力',
    '统一多旗舰大模型 API 即开即用',
    '支持按需额外部署独立本地算力服务器',
    '专属技术顾问一对一上架配网支持',
  ];

  return (
    <div className="bvp-pv2-root" data-theme={theme} ref={rootRef}>
      <section id="pv2-act-01" className="bvp-pv2-act bvp-pv2-act--01" aria-labelledby="product-hero-title">
        <div className="bvp-pv2-container">
          <ChapterBar number="01" name="核心功能实景">
            <nav className="bvp-pv2-act-nav" aria-label="产品介绍章节导航">
              <button type="button" onClick={() => smoothScrollToElement('pv2-act-01')}>01 功能实景</button>
              <button type="button" onClick={() => smoothScrollToElement('pv2-act-02')}>02 安全架构</button>
              <button type="button" onClick={() => smoothScrollToElement('pv2-act-03')}>03 硬件选型</button>
            </nav>
          </ChapterBar>
          <header className="bvp-pv2-hero-head">
            <div>
              <h1 id="product-hero-title">从查标拆包到成稿核验，软硬一体闭环</h1>
              <p className="bvp-pv2-subtitle">公网助手自动拉包解压 · 企业内网工作站智能匹配编审</p>
            </div>
            <div className="bvp-pv2-hero-cta">
              <button
                ref={heroBuyMagRef}
                type="button"
                className="bvp-pv2-cta-primary bvp-mag-btn"
                data-buy="both"
                onClick={() => onOpenBuy('both')}
              >
                <span className="bvp-mag-inner">立即选购</span>
              </button>
              <button
                ref={heroVideoMagRef}
                type="button"
                className="bvp-pv2-cta-secondary bvp-mag-btn"
                data-video=""
                onClick={onOpenVideo}
              >
                <span className="bvp-mag-inner">
                  <svg aria-hidden="true" width="11" height="13" viewBox="0 0 14 16" fill="currentColor"><path d="M2 2a1 1 0 0 1 1.52-.85l9.5 6a1 1 0 0 1 0 1.7l-9.5 6A1 1 0 0 1 2 14Z" /></svg>
                  产品介绍视频
                </span>
              </button>
            </div>
          </header>

          <div ref={stageTabsRef} className="bvp-pv2-tabs bvp-lg-pill-track bvp-lg-surface" role="tablist" aria-label="产品功能实景">
            {STAGES.map((stage) => (
              <button
                key={stage.key}
                type="button"
                role="tab"
                data-stage={stage.key}
                aria-selected={stage.key === activeStage}
                onClick={() => setActiveStage(stage.key)}
              >
                {stage.tab}
              </button>
            ))}
            <span className="bvp-lg-pill-thumb" ref={stageThumbRef} aria-hidden="true" />
          </div>
          <p key={activeStage} className="bvp-pv2-step-desc" role="status">{currentStage.detail}</p>

          <figure className="bvp-pv2-showcase">
            <div className="bvp-pv2-browser" data-zone={currentStage.zone}>
              <div className="bvp-pv2-browser-bar">
                <div className="bvp-pv2-browser-left" aria-hidden="true">
                  <div className="bvp-pv2-traffic"><i data-dot="close" /><i data-dot="min" /><i data-dot="max" /></div>
                  <div className="bvp-pv2-browser-nav">
                    <svg viewBox="0 0 20 16" width="16" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><rect x="1.5" y="1.5" width="17" height="13" rx="2.5" /><path d="M7 2v12" /></svg>
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
                  </div>
                </div>
                <div className="bvp-pv2-address" aria-label={`当前演示环境：${currentStage.badge}（${currentStage.url}）`}>
                  {currentStage.zone === 'intranet' ? (
                    <svg className="bvp-pv2-addr-icon is-lock" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="7.2" width="10" height="6.8" rx="1.8" /><path d="M5.2 7.2V5a2.8 2.8 0 0 1 5.6 0v2.2" /></svg>
                  ) : (
                    <svg className="bvp-pv2-addr-icon is-globe" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6" /><path d="M2.3 8h11.4M8 2c1.8 1.7 2.7 3.7 2.7 6S9.8 12.3 8 14c-1.8-1.7-2.7-6.2-2.7-6S6.2 3.7 8 2Z" /></svg>
                  )}
                  <span className="bvp-pv2-addr-url">{currentStage.url}</span>
                  <span className="bvp-pv2-addr-badge">{currentStage.badge}</span>
                </div>
                <div className="bvp-pv2-browser-right">
                  <button type="button" className="bvp-pv2-zoom-btn" aria-haspopup="dialog" aria-label={'放大查看' + currentStage.caption} onClick={() => setLightbox({ src: currentStage.src, alt: currentStage.caption, actualSize: false })}>
                    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
                    <span>放大预览</span>
                  </button>
                </div>
              </div>
              <button type="button" className="bvp-pv2-shot" data-zoom="" aria-haspopup="dialog" aria-label={'放大查看' + currentStage.caption} onClick={() => setLightbox({ src: currentStage.src, alt: currentStage.caption, actualSize: false })}>
                {STAGES.map((stage) => <img key={stage.key} data-shot={stage.key} src={stage.src} alt={stage.caption} aria-hidden={stage.key !== activeStage} />)}
              </button>
            </div>
            <figcaption>实景界面 · {currentStage.caption}（点击画面可放大查看原图）</figcaption>
          </figure>
        </div>
      </section>

      <section id="pv2-act-02" className="bvp-pv2-act bvp-pv2-act--02" aria-labelledby="product-arch-title">
        <div className="bvp-pv2-container">
          <ChapterBar number="02" name="跨网安全架构" />
          <header className="bvp-pv2-arch-head bvp-pv2-act-head">
            <div>
              <h2 id="product-arch-title">公网标讯进入内网，资料与底价留在企业</h2>
              <p>{local ? '单向采集公开招标包，企业核心资信与底价全程不出内网' : '单向采集公开招标包，企业核心资信与底价留存内网，加密调用多旗舰大模型'}</p>
            </div>
            {renderPlanSwitch(true)}
          </header>
          <div className="bvp-pv2-security-board" data-plan={plan}>
            <article className="bvp-pv2-vault is-public" aria-label="公网公开采集域">
              <div className="bvp-pv2-vault-bg" aria-hidden="true">
                <PublicGlobeWatermark />
              </div>
              <header className="bvp-pv2-vault-head">
                <SignalBroadcastIcon />
                <span>公网公开采集域 · 免费查标与拆包</span>
              </header>
              <div className="bvp-pv2-vault-stage">
                <div className="bvp-pv2-laptop-scene" aria-hidden="true">
                  <PublicLaptopGraphic />
                  <div className="bvp-pv2-float-cards">
                    <div className="bvp-pv2-float-card is-hall"><DocMiniIcon /><span>标讯智能展厅</span></div>
                    <div className="bvp-pv2-float-down" aria-hidden="true">
                      <svg viewBox="0 0 12 15" width="11" height="13" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M6 1.5v11m-3.2-3.2L6 13l3.2-3.7" />
                      </svg>
                    </div>
                    <div className="bvp-pv2-float-card is-unpack"><FolderMiniIcon /><span>弈举投标助手 · 自动多层解压</span></div>
                  </div>
                </div>
              </div>
              <div className="bvp-pv2-vault-meta">
                <h3>办公电脑 · 标讯智能展厅与投标助手</h3>
                <ul className="bvp-pv2-vault-pills">
                  <li>免费查国网公告</li>
                  <li>分包资质速览</li>
                  <li>嵌套原包自动解压</li>
                </ul>
                <div className="bvp-pv2-vault-foot">仅下行拉取公开招标文件 · 办公端即装即用</div>
              </div>
            </article>

            <div className="bvp-pv2-diode-gate" aria-label="企业内网安全边界">
              <div className="bvp-pv2-laser-spine" aria-hidden="true" />
              <div className="bvp-pv2-gate-pass">
                <span className="bvp-pv2-gate-pill is-pass">
                  <svg className="bvp-pv2-gate-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8.2 3.1 3.1L13 4.8" /></svg>
                  招标原包 · 单向静默直传
                </span>
                <svg className="bvp-pv2-pass-beam-svg" viewBox="0 0 298 24" aria-hidden="true">
                  <defs>
                    <linearGradient id="bvp-pv2-pass-grad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0" stopColor="#34d399" stopOpacity=".04" />
                      <stop offset=".24" stopColor="#34d399" stopOpacity=".40" />
                      <stop offset=".70" stopColor="#2dc8a0" stopOpacity=".88" />
                      <stop offset="1" stopColor="#1fb992" stopOpacity=".98" />
                    </linearGradient>
                  </defs>
                  <path d="M2 8.5 H274 V3.5 L295 12 L274 20.5 V15.5 H2 Z" fill="url(#bvp-pv2-pass-grad)" />
                  <path d="M26 12 H276" stroke="#dcfff6" strokeOpacity=".78" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              </div>
              <div className="bvp-pv2-gate-core">
                <EmeraldGlassShield />
                <strong>企业内网安全边界</strong>
              </div>
              <div className="bvp-pv2-gate-block">
                <div className="bvp-pv2-block-visual" aria-hidden="true">
                  <svg className="bvp-pv2-block-arrow-svg" viewBox="0 0 118 22">
                    <defs>
                      <linearGradient id="bvp-pv2-block-grad" x1="1" y1="0" x2="0" y2="0">
                        <stop offset="0" stopColor="#e85d70" stopOpacity=".52" />
                        <stop offset=".38" stopColor="#94a3b0" stopOpacity=".55" />
                        <stop offset="1" stopColor="#94a3b0" stopOpacity=".82" />
                      </linearGradient>
                    </defs>
                    <path d="M116 7.5 H20 V2.5 L2 11 L20 19.5 V14.5 H116 Z" fill="url(#bvp-pv2-block-grad)" />
                  </svg>
                  <span className="bvp-pv2-block-wall" />
                  <SolidRedPadlockIcon />
                </div>
                <span className="bvp-pv2-gate-pill is-block">
                  <svg className="bvp-pv2-gate-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="m4.2 4.2 7.6 7.6m0-7.6-7.6 7.6" /></svg>
                  投标底价与业绩 · 严禁出网
                </span>
              </div>
            </div>

            <article className="bvp-pv2-vault is-intranet" aria-label="企业内网核心隔离域">
              <header className="bvp-pv2-vault-head">
                <VaultLockIcon />
                <span>{local ? '企业内网核心隔离域 · 支持物理隔网' : '企业内网核心隔离域 · 局域网私有隔离'}</span>
              </header>
              <div className="bvp-pv2-vault-stage">
                <div className="bvp-pv2-turntable-scene">
                  <StationStage className="bvp-pv2-arch-3d" />
                  <div className="bvp-pv2-emerald-turntable" aria-hidden="true">
                    <span className="bvp-pv2-turntable-wall" />
                    <span className="bvp-pv2-turntable-top" />
                  </div>
                </div>
              </div>
              <div className="bvp-pv2-vault-meta">
                <h3>弈举投标工作站（Mini / Pro）</h3>
                <ul className="bvp-pv2-vault-pills is-locked">
                  <li><TinyLockIcon />私有业绩资料库</li>
                  <li><TinyLockIcon />商务底价核算</li>
                  <li><TinyLockIcon />★废标红线核验</li>
                </ul>
                <div className="bvp-pv2-vault-foot">{local ? '额外部署独立本地算力服务器 · 零外网连接' : '资料与底价留存内网 · TLS 加密调用统一多模型 API'}</div>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section id="pv2-act-03" className="bvp-pv2-act bvp-pv2-act--03" aria-labelledby="product-device-title">
        <div className="bvp-pv2-container">
          <ChapterBar number="03" name="选择弈举投标工作站"><span className="bvp-pv2-chapter-note">全系内网私有部署</span></ChapterBar>
          <header className="bvp-pv2-act-head bvp-pv2-device-headline">
            <div>
              <h2 id="product-device-title">把合适的算力放进企业内网</h2>
              <p>全系预装企业私有资料库与★废标红线核验，按团队并发写标规模灵活选型</p>
            </div>
          </header>
          <div className="bvp-pv2-act03-stage">
            <div className="bvp-pv2-device-grid">
              <article ref={miniCardTiltRef} className="bvp-pv2-pod bvp-pv2-pod--mini bvp-pv2-tilt-pod" data-device="mini">
                <div className="bvp-pv2-mini-upper">
                  <DevicePreview id="mini" />
                  <div className="bvp-pv2-capacity-hero">
                    <div className="bvp-pv2-capacity-num"><strong>10~15</strong><span>份并发</span></div>
                    <p>官方 API 版 · 免算力运维</p>
                  </div>
                  <button type="button" className="bvp-pv2-buy bvp-pv2-buy--mini" data-buy="mini" onClick={() => onOpenBuy('mini')}>
                    <span>选购 Mini 版</span><UpRightArrow />
                  </button>
                </div>
                <div className="bvp-pv2-checklist-zone">
                  <ul className="bvp-pv2-checklist" aria-label="工作站 Mini 核心配置清单">
                    {miniChecklist.map((text) => <li key={text}><CheckBadge /><span>{text}</span></li>)}
                  </ul>
                </div>
              </article>

              <article ref={proCardTiltRef} className="bvp-pv2-pod bvp-pv2-pod--pro is-featured bvp-pv2-tilt-pod" data-device="pro">
                <div className="bvp-pv2-pro-canopy">
                  <DevicePreview id="pro" flagshipBadge="主推旗舰" />
                  <div className="bvp-pv2-capacity-hero bvp-pv2-pro-capacity-hero">
                    <div className="bvp-pv2-capacity-num"><strong>30~40</strong><span>份并发</span></div>
                    <p>官方 API 版 · 中大型团队高并发协同</p>
                  </div>
                  <button type="button" className="bvp-pv2-buy bvp-pv2-buy--pro" data-buy="pro" onClick={() => onOpenBuy('pro')}>
                    <span className="bvp-pv2-pro-buy-pill">选购 Pro 旗舰版</span>
                    <span className="bvp-pv2-pro-buy-disc" aria-hidden="true"><UpRightArrow /></span>
                  </button>
                </div>
                <div className="bvp-pv2-checklist-zone">
                  <ul className="bvp-pv2-checklist" aria-label="工作站 Pro 核心配置清单">
                    {proChecklist.map((text) => <li key={text}><CheckBadge /><span>{text}</span></li>)}
                  </ul>
                </div>
              </article>
            </div>
          </div>
        </div>
      </section>

      <PortalDarkFooter onNavigate={onNavigate} theme={theme} />

      <dialog
        ref={lightboxDialogRef}
        className="bvp-pv2-lightbox-dialog"
        data-theme={theme}
        aria-label={lightbox?.alt || '产品实景界面放大预览'}
        onClose={() => setLightbox(null)}
        onCancel={(event) => {
          event.preventDefault();
          setLightbox(null);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) setLightbox(null);
        }}
      >
        {lightbox && (
          <div className="bvp-pv2-lightbox-shell">
            <div className="bvp-pv2-lightbox-head">
              <div className="bvp-pv2-lightbox-title">
                <span className="bvp-pv2-lightbox-badge">实景放大预览</span>
                <strong>{lightbox.alt}</strong>
              </div>
              <div className="bvp-pv2-lightbox-controls">
                <button
                  type="button"
                  className="bvp-pv2-lightbox-scale-btn"
                  onClick={() =>
                    setLightbox((current) =>
                      current ? { ...current, actualSize: !current.actualSize } : null,
                    )
                  }
                >
                  {lightbox.actualSize ? '适应窗口大小' : '1:1 原始尺寸'}
                </button>
                <button
                  type="button"
                  className="bvp-pv2-lightbox-close"
                  aria-label="关闭放大预览"
                  onClick={() => setLightbox(null)}
                >
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                    <path d="M5 5l10 10M15 5 5 15" />
                  </svg>
                </button>
              </div>
            </div>
            <div className={`bvp-pv2-lightbox-stage${lightbox.actualSize ? ' is-actual' : ''}`}>
              <img
                src={lightbox.src}
                alt={lightbox.alt}
                className={lightbox.actualSize ? 'actual-size' : undefined}
                onClick={() =>
                  setLightbox((current) =>
                    current ? { ...current, actualSize: !current.actualSize } : null,
                  )
                }
              />
            </div>
            <div className="bvp-pv2-lightbox-foot">
              点击画面可切换原始尺寸与适应窗口 · 按 Esc 或点击外侧空白处关闭
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
};
