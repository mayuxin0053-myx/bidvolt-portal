import React, { useEffect, useRef, useState } from 'react';
import { PortalDarkFooter, StationStage } from '../components/NoticeControls';
import type { PortalRoute } from '../types/api';
import type { BVBox3DHandle } from '../types/prototypeGlobals';

interface ProductPageProps {
  theme: 'light' | 'dark';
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
    detail: '在国网标讯大厅选定公告，弈举投标助手一键拉取招标文件并自动逐层解压。',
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
        <div className="bvp-pv2-face-switch" role="group" aria-label={spec.name + ' 视角'}>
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
  return (
    <svg className="bvp-pv2-globe-watermark" viewBox="0 0 230 230" aria-hidden="true">
      <defs>
        <radialGradient id="bvp-pv2-globe-fill" cx="38%" cy="32%" r="74%">
          <stop offset="0" stopColor="currentColor" stopOpacity=".22" />
          <stop offset=".58" stopColor="currentColor" stopOpacity=".08" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
        <clipPath id="bvp-pv2-globe-clip"><circle cx="115" cy="115" r="95" /></clipPath>
      </defs>
      <circle cx="115" cy="115" r="95" fill="url(#bvp-pv2-globe-fill)" stroke="currentColor" strokeOpacity=".28" strokeWidth=".8" />
      <g clipPath="url(#bvp-pv2-globe-clip)" fill="none" stroke="currentColor" strokeOpacity=".44" strokeWidth=".75" strokeDasharray="1.2 4.5">
        <ellipse cx="115" cy="115" rx="40" ry="95" />
        <ellipse cx="115" cy="115" rx="70" ry="95" />
        <ellipse cx="115" cy="115" rx="95" ry="38" />
        <ellipse cx="115" cy="115" rx="95" ry="68" />
        <path d="M20 115h190M28 72h174M28 158h174" />
      </g>
      <g clipPath="url(#bvp-pv2-globe-clip)" fill="currentColor" opacity=".62">
        {Array.from({ length: 34 }, (_, index) => {
          const x = 34 + ((index * 29) % 164);
          const y = 45 + ((index * 47) % 140);
          return <circle key={index} cx={x} cy={y} r={index % 4 === 0 ? 1.4 : .85} />;
        })}
      </g>
    </svg>
  );
}

function SignalBroadcastIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" />
      <path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.5 4.5a10.6 10.6 0 0 0 0 15M19.5 4.5a10.6 10.6 0 0 1 0 15" />
    </svg>
  );
}

function DocMiniIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 3.5h8l4 4V20.5H6z" /><path d="M14 3.5v4h4M9 11h6M9 14.5h6M9 18h4" />
    </svg>
  );
}

function FolderMiniIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 7.5h6l1.8 2h9.2v9.5H3.5z" /><path d="M3.5 7.5v-2h6l1.8 2" />
    </svg>
  );
}

function VaultLockIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8.5 10V7.6a3.5 3.5 0 0 1 7 0V10M12 14v3" />
    </svg>
  );
}

function TinyLockIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.2" y="7" width="9.6" height="6.2" rx="1.2" /><path d="M5.3 7V5.2a2.7 2.7 0 0 1 5.4 0V7" />
    </svg>
  );
}

function RedPadlockIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8.5 10V7.6a3.5 3.5 0 0 1 7 0V10M12 14v3" />
    </svg>
  );
}

function EmeraldGlassShield() {
  return (
    <svg className="bvp-pv2-emerald-shield" viewBox="0 0 76 90" aria-hidden="true">
      <defs>
        <linearGradient id="bvp-pv2-shield-left" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#9af8e7" stopOpacity=".88" /><stop offset="1" stopColor="#0f766e" stopOpacity=".74" /></linearGradient>
        <linearGradient id="bvp-pv2-shield-right" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#d7fff7" stopOpacity=".66" /><stop offset="1" stopColor="#087f70" stopOpacity=".72" /></linearGradient>
        <radialGradient id="bvp-pv2-shield-glow"><stop stopColor="#8ef6e2" stopOpacity=".34" /><stop offset="1" stopColor="#8ef6e2" stopOpacity="0" /></radialGradient>
      </defs>
      <ellipse cx="38" cy="45" rx="36" ry="42" fill="url(#bvp-pv2-shield-glow)" />
      <path d="M38 8 65 19v23c0 18-10.7 31.1-27 39-16.3-7.9-27-21-27-39V19Z" fill="url(#bvp-pv2-shield-left)" stroke="#b4fff1" strokeOpacity=".86" strokeWidth="1.5" />
      <path d="M38 8v73c16.3-7.9 27-21 27-39V19Z" fill="url(#bvp-pv2-shield-right)" opacity=".7" />
      <path d="m25 43 8.2 8.2L52 32.5" fill="none" stroke="#e3fffa" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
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

export const ProductPage: React.FC<ProductPageProps> = ({ theme, onNavigate, onOpenBuy, onOpenVideo }) => {
  const [activeStage, setActiveStage] = useState<StageKey>('step1');
  const [plan, setPlan] = useState<Plan>('api');
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; actualSize: boolean } | null>(null);
  const currentStage = STAGES.find((stage) => stage.key === activeStage) ?? STAGES[0];
  const local = plan === 'local';

  useEffect(() => {
    if (!lightbox) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null);
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [lightbox]);

  const renderPlanSwitch = (architecture = false) => (
    <div className="bvp-pv2-switch" role="group" aria-label={architecture ? '部署方案' : 'Pro 模型方案'}>
      <button type="button" aria-pressed={plan === 'api'} onClick={() => setPlan('api')}>
        {architecture ? '官方 API 方案' : '官方 API 版'}
      </button>
      <button type="button" aria-pressed={plan === 'local'} onClick={() => setPlan('local')}>
        {architecture ? '本地模型方案 · 纯内网' : '本地模型版·纯内网'}
      </button>
    </div>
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
    local ? '定制本地推理算力 / 30TB+ 海量存储' : proStorage + '（支持定制算力）',
    '支持 30~40 份+ 标书高并发智能编审',
    `${proSize} 立式静音工作站`,
    '包含 Mini 全部编审与★废标核验能力',
    local ? '已选纯内网本地私有大模型部署（免外网 API）' : '可选纯内网本地私有大模型部署',
    '支持物理隔网，底价与推理不出内网',
    '专属技术顾问一对一上架配网支持',
  ];

  return (
    <div className="bvp-pv2-root" data-theme={theme}>
      <section id="pv2-act-01" className="bvp-pv2-act bvp-pv2-act--01" aria-labelledby="product-hero-title">
        <div className="bvp-pv2-container">
          <ChapterBar number="01" name="核心功能实景">
            <nav className="bvp-pv2-act-nav" aria-label="产品介绍章节导航">
              <button type="button" onClick={() => document.getElementById('pv2-act-01')?.scrollIntoView({ behavior: 'smooth' })}>01 功能实景</button>
              <button type="button" onClick={() => document.getElementById('pv2-act-02')?.scrollIntoView({ behavior: 'smooth' })}>02 安全架构</button>
              <button type="button" onClick={() => document.getElementById('pv2-act-03')?.scrollIntoView({ behavior: 'smooth' })}>03 硬件选型</button>
            </nav>
          </ChapterBar>
          <header className="bvp-pv2-hero-head">
            <div>
              <h1 id="product-hero-title">从查标拆包到成稿核验，软硬一体闭环</h1>
              <p className="bvp-pv2-subtitle">公网助手自动拉包解压 · 企业内网工作站智能匹配编审</p>
            </div>
            <div className="bvp-pv2-hero-cta">
              <button type="button" className="bvp-pv2-cta-primary" data-buy="both" onClick={() => onOpenBuy('both')}>立即选购</button>
              <button type="button" className="bvp-pv2-cta-secondary" data-video="" onClick={onOpenVideo}>
                <svg aria-hidden="true" width="11" height="13" viewBox="0 0 14 16" fill="currentColor"><path d="M2 2a1 1 0 0 1 1.52-.85l9.5 6a1 1 0 0 1 0 1.7l-9.5 6A1 1 0 0 1 2 14Z" /></svg>
                产品介绍视频
              </button>
            </div>
          </header>

          <div className="bvp-pv2-tabs" role="tablist" aria-label="产品功能实景">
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
          </div>
          <p className="bvp-pv2-step-desc" role="status">{currentStage.detail}</p>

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
          <ChapterBar number="02" name="跨网安全架构"><span className="bvp-pv2-chapter-note">内外网物理 / 逻辑隔离</span></ChapterBar>
          <header className="bvp-pv2-arch-head bvp-pv2-act-head">
            <div>
              <h2 id="product-arch-title">公网标讯进入内网，资料与底价留在企业</h2>
              <p>{local ? '单向采集公开招标包，企业核心资信、底价与大模型推理全程不出内网' : '单向采集公开招标包，企业核心资信与底价留存内网，加密调用多旗舰大模型'}</p>
            </div>
            {renderPlanSwitch(true)}
          </header>
          <div className="bvp-pv2-security-board" data-plan={plan}>
            <article className="bvp-pv2-vault is-public" aria-label="公网公开采集域">
              <PublicGlobeWatermark />
              <header className="bvp-pv2-vault-head">
                <SignalBroadcastIcon />
                <span>公网公开采集域 · 免费查标与拆包</span>
              </header>
              <div className="bvp-pv2-vault-stage">
                <div className="bvp-pv2-laptop-scene" aria-hidden="true">
                  <div className="bvp-pv2-laptop-unit">
                    <div className="bvp-pv2-laptop-lid">
                      <i className="bvp-pv2-laptop-cam" />
                      <div className="bvp-pv2-laptop-screen">
                        <div className="bvp-pv2-mini-ui-top"><span /><em /></div>
                        <div className="bvp-pv2-mini-ui-body">
                          <div className="bvp-pv2-mini-ui-side"><i /><i /><i /><i /></div>
                          <div className="bvp-pv2-mini-ui-rows"><b /><i /><i /><i /><i /></div>
                        </div>
                      </div>
                    </div>
                    <div className="bvp-pv2-laptop-deck"><span /></div>
                    <div className="bvp-pv2-laptop-plinth" />
                  </div>
                  <div className="bvp-pv2-float-cards">
                    <div className="bvp-pv2-float-card is-hall"><DocMiniIcon /><span>国网标讯大厅</span></div>
                    <div className="bvp-pv2-float-down" aria-hidden="true"><svg viewBox="0 0 12 16" width="11" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 1.5v12m-3.5-3.5L6 14l3.5-4" /></svg></div>
                    <div className="bvp-pv2-float-card is-unpack"><FolderMiniIcon /><span>弈举投标助手 · 自动多层解压</span></div>
                  </div>
                </div>
              </div>
              <div className="bvp-pv2-vault-meta">
                <h3>办公电脑 · 标讯大厅与投标助手</h3>
                <ul className="bvp-pv2-vault-pills"><li>免费查国网公告</li><li>分包资质速览</li><li>嵌套原包自动解压</li></ul>
                <div className="bvp-pv2-vault-foot">仅下行拉取公开招标文件 · 办公端即装即用</div>
              </div>
            </article>

            <div className="bvp-pv2-diode-gate" aria-label="企业内网安全边界">
              <div className="bvp-pv2-laser-spine" aria-hidden="true" />
              <div className="bvp-pv2-gate-pass">
                <span className="bvp-pv2-gate-pill is-pass"><svg className="bvp-pv2-gate-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8.2 3.1 3.1L13 4.8" /></svg>招标原包 · 单向静默直传</span>
                <div className="bvp-pv2-pass-beam" aria-hidden="true"><span className="bvp-pv2-pass-shaft" /><svg viewBox="0 0 16 18" width="15" height="17" fill="currentColor"><path d="M1 2.2 14.5 9 1 15.8 3.6 9Z" /></svg></div>
              </div>
              <div className="bvp-pv2-gate-core"><EmeraldGlassShield /><strong>企业内网安全边界</strong></div>
              <div className="bvp-pv2-gate-block">
                <div className="bvp-pv2-block-visual" aria-hidden="true"><span className="bvp-pv2-block-wall" /><span className="bvp-pv2-block-attempt" /><RedPadlockIcon /></div>
                <span className="bvp-pv2-gate-pill is-block"><svg className="bvp-pv2-gate-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg>投标底价与业绩 · 严禁出网</span>
              </div>
            </div>

            <article className="bvp-pv2-vault is-intranet" aria-label="企业内网核心隔离域">
              <header className="bvp-pv2-vault-head"><VaultLockIcon /><span>{local ? '企业内网核心隔离域 · 支持物理隔网' : '企业内网核心隔离域 · 局域网私有隔离'}</span></header>
              <div className="bvp-pv2-vault-stage">
                <div className="bvp-pv2-turntable-scene">
                  <StationStage className="bvp-pv2-arch-3d" />
                  <div className="bvp-pv2-emerald-turntable" aria-hidden="true" />
                </div>
              </div>
              <div className="bvp-pv2-vault-meta">
                <h3>弈举投标工作站（Mini / Pro）</h3>
                <ul className="bvp-pv2-vault-pills is-locked"><li><TinyLockIcon />私有业绩资料库</li><li><TinyLockIcon />商务底价核算</li><li><TinyLockIcon />★废标红线核验</li></ul>
                <div className="bvp-pv2-vault-foot">{local ? '纯内网本地私有算力大模型 · 零外网连接' : '资料与底价留存内网 · TLS 加密调用统一多模型 API'}</div>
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
              <article className="bvp-pv2-pod bvp-pv2-pod--mini" data-device="mini">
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

              <article className="bvp-pv2-pod bvp-pv2-pod--pro is-featured" data-device="pro">
                <div className="bvp-pv2-pro-canopy">
                  <DevicePreview id="pro" flagshipBadge="主推旗舰" />
                  <div className="bvp-pv2-pro-meta-row">
                    <div className="bvp-pv2-capacity-num"><strong>{local ? '30~40+' : '30~40'}</strong><span>份并发</span></div>
                    {renderPlanSwitch()}
                  </div>
                  <button type="button" className="bvp-pv2-buy bvp-pv2-buy--pro" data-buy="pro" onClick={() => onOpenBuy('pro', plan)}>
                    <span className="bvp-pv2-pro-buy-pill">选购 Pro 旗舰版{local ? ' · 本地模型' : ''}</span>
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

      {lightbox && (
        <div className="bvp-pv2-lightbox-backdrop" role="presentation" onClick={() => setLightbox(null)}>
          <dialog open className="bvp-pv2-lightbox" aria-label={lightbox.alt} onClick={(event) => event.stopPropagation()}>
            <button type="button" aria-label="关闭" onClick={() => setLightbox(null)}>×</button>
            <img src={lightbox.src} alt={lightbox.alt} className={lightbox.actualSize ? 'actual-size' : undefined} onClick={() => setLightbox((current) => current ? { ...current, actualSize: !current.actualSize } : null)} />
            <span>点击图片切换原始尺寸</span>
          </dialog>
        </div>
      )}
    </div>
  );
};
