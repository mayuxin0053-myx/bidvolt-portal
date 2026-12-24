import React, { useEffect, useRef, useState } from 'react';
import { PortalDarkFooter } from '../components/NoticeControls';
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
              <p>{local ? 'Pro 专属本地模型方案，企业资料与大模型推理全程不出企业内网。' : 'Mini 与 Pro 均支持官方 API 方案，主流旗舰模型随调随换、免本地算力运维。'}</p>
            </div>
            {renderPlanSwitch(true)}
          </header>
          <div className="bvp-pv2-arch-zones">
            <div className="bvp-pv2-domain is-public">
              <div className="bvp-pv2-domain-label">🌐 公网侧 · 仅下行采集公开标讯</div>
              <div className="bvp-pv2-domain-flow">
                <article className="bvp-pv2-arch-node"><ArchIcon kind="notice" /><span>公网标讯大厅</span><small>免费检索国网公告 · 核分包门槛</small></article>
                <Arrow />
                <article className="bvp-pv2-arch-node"><ArchIcon kind="assistant" /><span>办公电脑 · 弈举投标助手</span><small>自动拉取招标原包 · 逐层解压</small></article>
              </div>
            </div>
            <div className="bvp-pv2-barrier" aria-label="企业内网安全边界">
              <div className="bvp-pv2-barrier-line" aria-hidden="true" />
              <div className="bvp-pv2-shield" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2.5 19 5.5v6c0 4.8-3 8.4-7 10-4-1.6-7-5.2-7-10v-6Z" /><path d="m9 12.2 2.1 2.1 4.2-4.3" /></svg></div>
              <strong>企业内网安全边界</strong><small>单向传入原包 · 底价与业绩不出网</small>
            </div>
            <div className="bvp-pv2-domain is-intranet">
              <div className="bvp-pv2-domain-label">🔒 企业内网 · 核心资产私有隔离区{local && <span>支持物理隔网</span>}</div>
              <article className="bvp-pv2-arch-intranet">
                <div className="bvp-pv2-mini-pair" aria-hidden="true"><img src="/assets/miniFront.webp" alt="" /><img src="/assets/proFront.webp" alt="" /></div>
                <span>企业内网 · 弈举投标工作站</span>
                <small>{local ? '私有资料库 · 本地私有算力大模型（可物理隔网）' : '私有资料库 · 加密通道调用统一多模型 API'}</small>
              </article>
            </div>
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
