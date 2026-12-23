import React, { useEffect, useRef, useState } from 'react';
import { PortalDarkFooter } from '../components/NoticeControls';
import type { PortalRoute } from '../types/api';
import type { BVBox3DHandle } from '../types/prototypeGlobals';

interface ProductPageProps {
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
}> = [
  {
    key: 'step1',
    tab: '01 免费查标拆包',
    detail: '在国网标讯大厅选定公告，弈举投标助手一键拉取招标文件并自动逐层解压。',
    caption: '已下载招标文件（弈举投标助手与招标文件预览）',
    src: '/assets/step1.webp',
  },
  {
    key: 'step2',
    tab: '02 ★废标红线预警',
    detail: '自动拆解各标包限价、工期质保与强制门槛，逐条关联招标原文依据，开标前核清废标红线。',
    caption: '标书智能撰写第 1 步（标包结构化解析与要点汇总）',
    src: '/assets/step2.webp',
  },
  {
    key: 'step3',
    tab: '03 企业资料智能匹配',
    detail: '按产品、厂家、人员与业绩库自动量化匹配度，缺件一目了然、就地补传，锁定目录后再成稿。',
    caption: '标书智能撰写第 2 步（产品要求与企业资料匹配）',
    src: '/assets/step3.webp',
  },
  {
    key: 'step4',
    tab: '04 原文同屏纯净成稿',
    detail: '正文回归纯净 Word 标书排版，右侧直连招标文件原文暖黄高亮对照，每处响应有据可查。',
    caption: '标书智能撰写第 3 步（正文与招标原文同屏对照）',
    src: '/assets/step4.webp',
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

function DevicePreview({ id }: { id: keyof typeof DEVICE_SPECS }) {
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
          <h3>工作站 {spec.name}</h3>
          <span>{spec.team}</span>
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

export const ProductPage: React.FC<ProductPageProps> = ({ onNavigate, onOpenBuy, onOpenVideo }) => {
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
        {architecture ? '本地模型方案 · 纯内网' : '本地模型版'}
      </button>
    </div>
  );

  const renderDeviceCard = (id: 'mini' | 'pro') => {
    const spec = DEVICE_SPECS[id];
    const stationSpec = window.BVStationSpecs?.[id];
    const isLocal = id === 'pro' && local;
    const storage = stationSpec?.storage?.replace(/内存|存储/g, '').replace(/\s+/g, ' ').trim() || spec.storage;
    const specs = id === 'mini'
      ? [
        [storage, '内存 / 存储'],
        [stationSpec?.capacity || spec.capacity, '同时写标'],
        [stationSpec ? stationSpec.size.join('×') + ' cm' : spec.size, '迷你机身'],
      ]
      : isLocal
        ? [['定制本地算力', '按并发与模型定制'], ['30~40 份+扩展', '高并发写标'], ['支持纯内网大模型', '可物理隔网运行']]
        : [[storage, '内存 / 存储'], [stationSpec?.capacity || spec.capacity, '同时写标'], [stationSpec ? stationSpec.size.join('×') + ' cm' : spec.size, '立式静音机身']];
    const note = id === 'mini'
      ? '企业资料内网私有存储 · 调用弈举统一多模型 API 即开即用'
      : isLocal
        ? '企业资料与模型推理全程不出内网 · 联系专属顾问确认定制硬件配置'
        : '多旗舰大模型随调随换 · 追求即开即用与前沿大模型编标效果';

    return (
      <article className={'bvp-pv2-pod' + (id === 'pro' ? ' is-featured' : '')} data-device={id}>
        <DevicePreview id={id} />
        <div className="bvp-pv2-pod-mode">
          {id === 'mini' ? <span>模型方案：官方 API 版 · 免算力运维</span> : renderPlanSwitch()}
        </div>
        <div className="bvp-pv2-specs">
          {specs.map(([value, label]) => (
            <div key={label}>
              <strong>{value}</strong>
              <span>{label}</span>
            </div>
          ))}
        </div>
        <p className="bvp-pv2-pod-note">{note}</p>
        <button
          type="button"
          className="bvp-pv2-buy"
          data-buy={id}
          onClick={() => onOpenBuy(id, id === 'pro' ? plan : undefined)}
        >
          {id === 'mini' ? '选购 Mini 版' : local ? '选购 Pro 版（本地模型）' : '选购 Pro 版（官方 API）'}
        </button>
      </article>
    );
  };

  return (
    <div className="bvp-pv2-root">
      <div className="bvp-pv2-wrap">
        <section className="bvp-pv2-hero" aria-labelledby="product-hero-title">
          <header className="bvp-pv2-hero-head">
            <div>
              <p className="bvp-pv2-kicker">01 / 核心功能实景</p>
              <h1 id="product-hero-title">从查标拆包到成稿核验，软硬一体闭环</h1>
              <p className="bvp-pv2-subtitle">公网助手自动拉包解压 · 企业内网工作站智能匹配编审</p>
            </div>
            <div className="bvp-pv2-hero-cta">
              <button type="button" className="bvp-pv2-cta-primary" data-buy="both" onClick={() => onOpenBuy('both')}>立即选购</button>
              <button type="button" className="bvp-pv2-cta-secondary" data-video="" onClick={onOpenVideo}>
                <svg aria-hidden="true" width="11" height="13" viewBox="0 0 14 16" fill="currentColor">
                  <path d="M2 2a1 1 0 0 1 1.52-.85l9.5 6a1 1 0 0 1 0 1.7l-9.5 6A1 1 0 0 1 2 14Z" />
                </svg>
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
            <button
              type="button"
              className="bvp-pv2-shot"
              data-zoom=""
              aria-haspopup="dialog"
              aria-label={'放大查看' + currentStage.caption}
              onClick={() => setLightbox({ src: currentStage.src, alt: currentStage.caption, actualSize: false })}
            >
              {STAGES.map((stage) => (
                <img key={stage.key} data-shot={stage.key} src={stage.src} alt={stage.caption} aria-hidden={stage.key !== activeStage} />
              ))}
              <span>
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5M11 8v6M8 11h6" />
                </svg>
                点击放大查看细节
              </span>
            </button>
            <figcaption>实景界面 · {currentStage.caption}</figcaption>
          </figure>
        </section>

        <section className="bvp-pv2-section" aria-labelledby="product-arch-title">
          <div className="bvp-pv2-arch-card">
            <header className="bvp-pv2-arch-head">
              <div>
                <p className="bvp-pv2-kicker">02 / 跨网安全部署架构</p>
                <h2 id="product-arch-title">公网标讯进入内网，资料与底价留在企业</h2>
                <p>{local ? 'Pro 专属本地模型方案，企业资料与大模型推理全程不出企业内网。' : 'Mini 与 Pro 均支持官方 API 方案，主流旗舰模型随调随换、免本地算力运维。'}</p>
              </div>
              {renderPlanSwitch(true)}
            </header>
            <div className="bvp-pv2-arch-flow">
              <article className="bvp-pv2-arch-node">
                <ArchIcon kind="notice" />
                <span>公网标讯大厅</span>
                <small>免费检索国网公告 · 核分包门槛</small>
              </article>
              <Arrow />
              <article className="bvp-pv2-arch-node">
                <ArchIcon kind="assistant" />
                <span>办公电脑 · 弈举投标助手</span>
                <small>自动拉取招标原包 · 逐层解压</small>
              </article>
              <Arrow />
              <div className="bvp-pv2-barrier" aria-label="企业内网安全边界">
                <div className="bvp-pv2-shield" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2.5 19 5.5v6c0 4.8-3 8.4-7 10-4-1.6-7-5.2-7-10v-6Z" />
                    <path d="m9 12.2 2.1 2.1 4.2-4.3" />
                  </svg>
                </div>
                <strong>企业内网安全边界</strong>
                <small>标书底价与业绩不出网</small>
              </div>
              <Arrow />
              <article className="bvp-pv2-arch-intranet">
                <div className="bvp-pv2-mini-pair" aria-hidden="true">
                  <img src="/assets/miniFront.webp" alt="" />
                  <img src="/assets/proFront.webp" alt="" />
                </div>
                <span>企业内网 · 弈举投标工作站</span>
                <small>{local ? '私有资料库 · 本地私有算力大模型（可物理隔网）' : '私有资料库 · 加密通道调用统一多模型 API'}</small>
              </article>
            </div>
          </div>
        </section>

        <section className="bvp-pv2-section" aria-labelledby="product-device-title">
          <p className="bvp-pv2-kicker">03 / 选择弈举投标工作站</p>
          <h2 id="product-device-title" className="bvp-pv2-section-title">把合适的算力放进企业内网</h2>
          <div className="bvp-pv2-device-grid">
            {renderDeviceCard('mini')}
            {renderDeviceCard('pro')}
          </div>
          <p className="bvp-pv2-shared-foot">全系预装：标书智能撰写 · ★废标红线审核 · 企业私有资料库　｜　企业内网私有部署 · 联系专属顾问获取报价</p>
        </section>
      </div>

      <PortalDarkFooter onNavigate={onNavigate} />

      {lightbox && (
        <div className="bvp-pv2-lightbox-backdrop" role="presentation" onClick={() => setLightbox(null)}>
          <dialog open className="bvp-pv2-lightbox" aria-label={lightbox.alt} onClick={(event) => event.stopPropagation()}>
            <button type="button" aria-label="关闭" onClick={() => setLightbox(null)}>×</button>
            <img
              src={lightbox.src}
              alt={lightbox.alt}
              className={lightbox.actualSize ? 'actual-size' : undefined}
              onClick={() => setLightbox((current) => current ? { ...current, actualSize: !current.actualSize } : null)}
            />
            <span>点击图片切换原始尺寸</span>
          </dialog>
        </div>
      )}
    </div>
  );
};
