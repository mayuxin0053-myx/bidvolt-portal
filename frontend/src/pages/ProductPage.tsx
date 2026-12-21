import React, { useEffect, useRef, useState } from 'react';
import type { BVBox3DHandle } from '../types/prototypeGlobals';

interface ProductPageProps {
  onOpenBuy: (model: 'both' | 'mini' | 'pro', plan?: 'api' | 'local') => void;
  onOpenVideo: () => void;
}

type StageKey = 'step1' | 'step2' | 'step3' | 'step4';

const STAGES: Array<{
  key: StageKey;
  title: string;
  detail: string;
  caption: string;
  src: string;
}> = [
  {
    key: 'step1',
    title: '免费查标 & 助手自动拆包',
    detail:
      '在国网标讯大厅选择公告，弈举投标助手会下载招标文件并自动逐层解压。',
    caption: '已下载招标文件（弈举投标助手与招标文件预览）',
    src: '/assets/step1.webp',
  },
  {
    key: 'step2',
    title: '标包解析 & ★ 否决项预警',
    detail:
      '自动拆解各标包限价、工期质保与强制门槛。逐条关联招标原文依据，开标前把废标红线一一核清。',
    caption: '标书智能撰写第 1 步（标包结构化解析与要点汇总）',
    src: '/assets/step2.webp',
  },
  {
    key: 'step3',
    title: '企业资料智能匹配 & 6 步核稿',
    detail:
      '按产品、厂家、人员与业绩库自动匹配并量化匹配度。缺件一目了然、就地补传，锁定目录后再成稿。',
    caption: '标书智能撰写第 2 步（产品要求与企业资料匹配）',
    src: '/assets/step3.webp',
  },
  {
    key: 'step4',
    title: '纯净 Word 撰稿 & 原文同屏对照',
    detail:
      '正文回归纯净标书排版。右侧贴边书签直连招标文件原文暖黄亮显，每处响应都有据可查。',
    caption: '标书智能撰写第 3 步（正文与招标原文同屏对照）',
    src: '/assets/step4.webp',
  },
];

const ARCH_NODES: Array<[string, string, string, string]> = [
  [
    'M2 12h20M12 2c6 5 6 15 0 20C6 17 6 7 12 2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
    '公网标讯源',
    '国网标讯大厅',
    '免费检索国网招标公告，按分标、分包快速核对资格门槛。',
  ],
  [
    'M2 4h20v13H2zM12 17v4m-5 0h10M9 10h6m-2-2 2 2-2 2',
    '投标人办公电脑',
    '弈举投标助手',
    '在投标人办公电脑上使用弈举投标助手拉取国网招标文件并自动逐层解压。',
  ],
  [
    'M2 7l10-5 10 5v10l-10 5-10-5zM2 7l10 5 10-5M12 12v10',
    '企业内网',
    '弈举投标工作站',
    '企业资料私有存储在内网工作站。模型推理经加密通道调用弈举统一多模型 API。',
  ],
];

const DEVICE_SPECS = {
  mini: {
    name: 'Mini',
    subtitle: '石墨黑尼龙 · 提前起弧大圆角 · 底部环形风口 · 顶盖同色浅凹 YIJU 横标',
    size: '12 × 12 × 4 cm',
    storage: '32GB 内存 / 6TB 存储',
    capacity: '支持 10～15 份标书同时撰写',
    team: '适合小型团队',
  },
  pro: {
    name: 'Pro',
    subtitle: '石墨黑尼龙 · 整圈 228 片柔弧竖栅 · 顶盖同色浅凹 YIJU 横标',
    size: '18 × 18 × 10 cm',
    storage: '64GB 内存 / 30TB 存储',
    capacity: '支持 30～40 份标书同时撰写',
    team: '中大型团队 · 追求即开即用与前沿大模型效果',
  },
} as const;

function DevicePreview({ id }: { id: keyof typeof DEVICE_SPECS }) {
  const stage = useRef<HTMLDivElement>(null);
  const viewer = useRef<BVBox3DHandle | null>(null);
  const [face, setFace] = useState<'front' | 'back' | '3d'>('front');
  const name = DEVICE_SPECS[id].name;

  useEffect(() => {
    if (!stage.current) return;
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
      <div className="bvp-box-cardhead">
        <h3>弈举投标工作站 {name}</h3>
        <div className="bvp-box-switch" role="group" aria-label={`${name} 视角`}>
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
      <div className="bvp-box-stage" ref={stage} />
    </>
  );
}

export const ProductPage: React.FC<ProductPageProps> = ({ onOpenBuy, onOpenVideo }) => {
  const [plan, setPlan] = useState<'api' | 'local'>('api');
  const local = plan === 'local';
  const planSwitch = (architecture = false) => (
    <div className="bvp-box-switch bvp-plan" role="group" aria-label={architecture ? '部署架构' : 'Pro 模型部署方案'}>
      <button type="button" aria-pressed={!local} onClick={() => setPlan('api')}>
        {architecture ? '官方 API 方案' : '官方 API 版'}
      </button>
      <button type="button" aria-pressed={local} onClick={() => setPlan('local')}>
        {architecture ? '本地模型方案（Pro 专属）' : <>本地模型版 <small>纯内网推理</small></>}
      </button>
    </div>
  );
  const [activeStage, setActiveStage] = useState<StageKey>('step1');
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; actualSize: boolean } | null>(
    null,
  );

  const currentStage = STAGES.find((s) => s.key === activeStage) || STAGES[0];

  const renderDeviceCard = (id: 'mini' | 'pro') => {
    const spec = DEVICE_SPECS[id];
    const stationSpec = window.BVStationSpecs?.[id];
    const isLocal = id === 'pro' && local;
    const inference = id === 'mini'
      ? '调用弈举统一多模型 API（免本地算力运维）'
      : isLocal
        ? '企业内网本地部署算力模型（数据与推理全程不出内网，可隔网运行）'
        : '调用弈举统一多模型 API（多旗舰模型随调随换，即开即用）';
    const rows: Array<[string, string]> = [
      ['模型推理', inference],
      isLocal
        ? ['硬件配置', '支持本地部署算力模型，按团队并发与模型规模定制，联系顾问确认配置']
        : ['内存 / 存储', stationSpec?.storage || spec.storage],
      ['并发撰写', (stationSpec?.capacity || spec.capacity) + (isLocal ? '（按实际配置方案扩展）' : '')],
      ['机身尺寸', isLocal ? '按定制部署方案确定' : stationSpec ? `${stationSpec.size.join(' × ')} cm` : spec.size],
      ['适用团队', isLocal ? '高合规 / 涉密中大型企业 · 要求资料与模型推理均不出内网' : spec.team],
      ['预装软件', '标书智能撰写 / 智能审核 / 企业资料库'],
      ['部署方式', '企业内网部署，办公电脑通过弈举投标助手获取招标文件'],
      ['参考报价', '联系顾问获取报价'],
    ];

    return (
      <article key={id} data-device={id}>
        <DevicePreview id={id} />
        <h4>{spec.subtitle}</h4>
        {id === 'mini' ? (
          <div className="bvp-box-switch bvp-plan bvp-plan-static">模型方案：官方 API 版</div>
        ) : planSwitch()}
        <dl>
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <button
          type="button"
          className="bvp-box-primary"
          data-buy={id}
          onClick={() => onOpenBuy(id, id === 'pro' ? plan : undefined)}
        >
          {id === 'mini' ? '选购 Mini 版' : local ? '选购 Pro（本地模型版）' : '选购 Pro（官方 API 版）'}
        </button>
      </article>
    );
  };

  return (
    <div className="bvp-product-root bvp-box-page">
      <div className="bvp-box-wrap">
        <section className="bvp-product-overview">
          <header className="bvp-product-head">
            <div className="bvp-box-label">PRODUCT OVERVIEW · 弈举投标工作站</div>
            <h1>
              从查标到成稿，
              <br />
              <span>软硬一体把标书做稳</span>
            </h1>
            <p>免费查询国网标讯，用弈举投标助手下载并解压招标文件，搭配企业内网弈举投标工作站完成标书编审。</p>
          </header>

          <div className="bvp-product-tour">
            <div className="bvp-product-guide">
              {STAGES.map((stage, idx) => {
                const isActive = stage.key === activeStage;
                return (
                  <div className="bvp-product-step" key={stage.key}>
                    <button
                      type="button"
                      data-stage={stage.key}
                      aria-controls={`bvp-detail-${stage.key}`}
                      aria-expanded={isActive}
                      aria-disabled={isActive}
                      onClick={() => {
                        if (!isActive) setActiveStage(stage.key);
                      }}
                    >
                      <span>0{idx + 1}</span>
                      {stage.title}
                    </button>
                    <div id={`bvp-detail-${stage.key}`} aria-hidden={!isActive}>
                      <p>{stage.detail}</p>
                    </div>
                  </div>
                );
              })}

              <div className="bvp-box-actions">
                <button
                  type="button"
                  className="bvp-box-primary"
                  data-buy="both"
                  onClick={() => onOpenBuy('both')}
                >
                  立即购买
                </button>
                <button type="button" data-video="" onClick={onOpenVideo}>
                  ▶ 产品介绍视频
                </button>
              </div>
            </div>

            <figure>
              <button
                type="button"
                className="bvp-product-shot"
                data-zoom=""
                aria-haspopup="dialog"
                onClick={() =>
                  setLightbox({
                    src: currentStage.src,
                    alt: currentStage.caption,
                    actualSize: false,
                  })
                }
              >
                {STAGES.map((s) => (
                  <img
                    key={s.key}
                    data-shot={s.key}
                    src={s.src}
                    alt={s.caption}
                    aria-hidden={s.key !== activeStage}
                  />
                ))}
                <span>点击放大查看细节</span>
              </button>
              <figcaption role="status">实景界面 · {currentStage.caption}</figcaption>
            </figure>
          </div>
        </section>

        <section className="bvp-box-section">
          <div className="bvp-box-label">02　/　部署架构</div>
          <div className="bvp-arch-heading">
            <h2>从公网找标到内网编审</h2>
            {planSwitch(true)}
          </div>
          <p className="bvp-box-intro">
            {local
              ? 'Pro 本地模型版适用于涉密、高合规及内网隔离场景，企业资料存储与模型推理全程不出企业内网。'
              : 'Mini 与 Pro 均支持官方 API 方案，主流旗舰模型随调随换，即开即用，免本地算力运维。'}
          </p>
          <div className="bvp-box-flow">
            {ARCH_NODES.map(([path, title, tag, body], i) => (
              <React.Fragment key={title}>
                <article>
                  <svg
                    width="32"
                    height="32"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  >
                    <path d={path} />
                  </svg>
                  <small>{tag}</small>
                  <h3>{title}</h3>
                  <p>{i === 2 && local ? '在企业内网本地部署私有算力模型，资料存储、标书编审与模型推理均可隔网运行。' : body}</p>
                </article>
                {i < 2 && (
                  <svg aria-hidden="true" viewBox="0 0 52 20">
                    <path d="M0 10h50m-8-8 8 8-8 8" fill="none" stroke="currentColor" />
                  </svg>
                )}
              </React.Fragment>
            ))}
          </div>
        </section>

        <section className="bvp-box-section">
          <div className="bvp-box-label">03　/　机型对比</div>
          <h2>选择适合团队的弈举投标工作站</h2>
          <div className="bvp-box-grid">
            {renderDeviceCard('mini')}
            {renderDeviceCard('pro')}
          </div>
        </section>
      </div>

      {lightbox && (
        <div
          className="bvp-react-dialog-backdrop"
          onClick={() => setLightbox(null)}
        >
          <dialog
            open
            className="bvp-box-lightbox"
            aria-label={lightbox.alt}
            onClick={(e) => e.stopPropagation()}
            style={{ position: 'relative', display: 'grid' }}
          >
            <button
              type="button"
              aria-label="关闭"
              onClick={() => setLightbox(null)}
            >
              ×
            </button>
            <img
              src={lightbox.src}
              alt={lightbox.alt}
              className={lightbox.actualSize ? 'actual-size' : undefined}
              onClick={() =>
                setLightbox((prev) =>
                  prev ? { ...prev, actualSize: !prev.actualSize } : null,
                )
              }
            />
          </dialog>
        </div>
      )}
    </div>
  );
};
