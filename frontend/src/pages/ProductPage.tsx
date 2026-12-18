import React, { useState } from 'react';

interface ProductPageProps {
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onOpenVideo: () => void;
}

type StageKey = 'step1' | 'step2' | 'step3' | 'step4';
type DeviceFace = 'Front' | 'Back';

const STAGES: Array<{
  key: StageKey;
  title: string;
  detail: string;
  caption: string;
  src: string;
}> = [
  {
    key: 'step1',
    title: '免费查标 & UKey 自动拆包',
    detail:
      '办公电脑插接企业 UKey，经下载助手一键拉取招标包并自动多层解压。省去手工逐层翻找与乱码拆包。',
    caption: '下载与解压（UKey 下载助手与招标文件预览）',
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
    '标讯大厅',
    '免费检索全网招采公告，按分标、分包快速核对资格门槛。',
  ],
  [
    'M2 4h20v13H2zM12 17v4m-5 0h10M9 10h6m-2-2 2 2-2 2',
    '投标人办公电脑',
    'UKey 端',
    '在投标人办公电脑上插接企业电子钥匙（UKey），经弈举下载助手认证后拉取招标文件，自动逐层解压。',
  ],
  [
    'M2 7l10-5 10 5v10l-10 5-10-5zM2 7l10 5 10-5M12 12v10',
    '企业内网',
    '弈举投标工作站',
    '确认标包后导入局域网内的弈举投标工作站。团队通过同网段浏览器访问，积累企业私有资料，智能撰写标书并开展多模型审核。',
  ],
];

const DEVICE_SPECS = {
  mini: {
    name: 'Mini',
    subtitle: '大圆角机身 · 环形底栅 · Y2 弧页浅凹顶标 · 齐平开机键',
    size: '12 × 12 × 7 cm',
    storage: '64GB 统一内存 · 1TB 固态硬盘',
    capacity: '1–2 份标书并发',
    team: '1–5 人小微投标团队',
    Front: '/assets/miniFront.webp',
    Back: '/assets/miniBack.webp',
  },
  pro: {
    name: 'Pro',
    subtitle: '斜切上盖 · 立体竖栅 · Y2 弧页浅凹顶标 · 齐平开机键',
    size: '18 × 18 × 10 cm',
    storage: '128GB 统一内存 · 4TB 固态硬盘',
    capacity: '4–6 份标书并发',
    team: '5–20 人中大型投标部门',
    Front: '/assets/proFront.webp',
    Back: '/assets/proBack.webp',
  },
} as const;

export const ProductPage: React.FC<ProductPageProps> = ({ onOpenBuy, onOpenVideo }) => {
  const [activeStage, setActiveStage] = useState<StageKey>('step1');
  const [faces, setFaces] = useState<{ mini: DeviceFace; pro: DeviceFace }>({
    mini: 'Front',
    pro: 'Front',
  });
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; actualSize: boolean } | null>(
    null,
  );

  const currentStage = STAGES.find((s) => s.key === activeStage) || STAGES[0];

  const renderDeviceCard = (id: 'mini' | 'pro') => {
    const spec = DEVICE_SPECS[id];
    const stationSpec = window.BVStationSpecs?.[id];
    const face = faces[id];
    const imgSrc = spec[face];
    const imgAlt = `弈举投标工作站 ${spec.name} ${face === 'Front' ? '正面' : '插口面'}`;
    const rows: Array<[string, string]> = [
      ['内存 / 存储', stationSpec?.storage || spec.storage],
      ['并发撰写', stationSpec?.capacity || spec.capacity],
      [
        '机身尺寸',
        stationSpec?.size ? `${stationSpec.size.join(' × ')} cm` : spec.size,
      ],
      ['适用团队', stationSpec?.team || spec.team],
      ['预装软件', '标书智能撰写 / 智能审核 / 企业资料库'],
      ['部署方式', '企业内网部署，办公电脑通过 UKey 获取招标文件'],
      ['参考报价', '待核对 · 联系专属顾问获取'],
    ];

    return (
      <article key={id} data-device={id}>
        <div className="bvp-box-cardhead">
          <h3>弈举投标工作站 {spec.name}</h3>
          <div className="bvp-box-switch" role="group" aria-label={`${spec.name}设计图`}>
            {(['Front', 'Back'] as const).map((f) => (
              <button
                key={f}
                type="button"
                data-face={f}
                aria-pressed={face === f}
                onClick={() => setFaces((prev) => ({ ...prev, [id]: f }))}
              >
                {f === 'Front' ? '正面' : '插口面'}
              </button>
            ))}
          </div>
        </div>
        <figure>
          <button
            type="button"
            data-zoom=""
            className="bvp-box-photo"
            onClick={() => setLightbox({ src: imgSrc, alt: imgAlt, actualSize: false })}
          >
            <img src={imgSrc} alt={imgAlt} />
          </button>
        </figure>
        <h4>{spec.subtitle}</h4>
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
          onClick={() => onOpenBuy(id)}
        >
          选购 {spec.name} 版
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
            <p>公网免费找标讯与 UKey 解压，搭配企业内网弈举投标工作站完成标书编审。</p>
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
                  ▶ 观看产品视频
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
          <h2>从公网找标到内网编审</h2>
          <p className="bvp-box-intro">
            弈举投标工作站预装标书编制与审核软件，支持企业资料私有化部署，提供软硬件一体交付与部署服务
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
                  <p>{body}</p>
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
          <div className="bvp-box-foot">外观与接口为设计示意，具体配置以交付机型为准</div>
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
