import React, { useState } from 'react';

interface ProductPageProps {
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
}

const STAGES = [
  {
    key: 'step1',
    num: '01',
    title: '免费查标 & UKey 自动拆包',
    detail: '办公电脑插接企业 UKey，经下载助手一键拉取招标包并自动多层解压。省去手工逐层翻找与乱码拆包。',
    caption: '下载与解压（UKey 下载助手与招标文件预览）',
    image: '/assets/step1.webp',
  },
  {
    key: 'step2',
    num: '02',
    title: '标包解析 & ★ 否决项预警',
    detail: '自动拆解各标包限价、工期质保与强制门槛。逐条关联招标原文依据，开标前把废标红线一一核清。',
    caption: '标书智能撰写第 1 步（标包结构化解析与要点汇总）',
    image: '/assets/step2.webp',
  },
  {
    key: 'step3',
    num: '03',
    title: '企业资料智能匹配 & 6 步核稿',
    detail: '按产品、厂家、人员与业绩库自动匹配并量化匹配度。缺件一目了然、就地补传，锁定目录后再成稿。',
    caption: '标书智能撰写第 2 步（产品要求与企业资料匹配）',
    image: '/assets/step3.webp',
  },
  {
    key: 'step4',
    num: '04',
    title: '纯净 Word 撰稿 & 原文同屏对照',
    detail: '正文回归纯净标书排版。右侧贴边书签直连招标文件原文暖黄亮显，每处响应都有据可查。',
    caption: '标书智能撰写第 3 步（正文与招标原文同屏对照）',
    image: '/assets/step4.webp',
  },
];

const ARCH_NODES = [
  {
    tag: '标讯大厅',
    title: '公网标讯源',
    body: '免费检索全网招采公告，按分标、分包快速核对资格门槛与公开附件。',
  },
  {
    tag: 'UKey 端',
    title: '投标人办公电脑',
    body: '在投标人办公电脑上插接企业电子钥匙（UKey），经弈举下载助手（bidbot）认证后拉取招标文件，自动逐层解压。',
  },
  {
    tag: '弈举投标工作站',
    title: '企业内网部署',
    body: '确认标包后导入局域网内的弈举投标工作站。团队通过同网段浏览器访问，积累企业私有资料，智能撰写标书并开展审核。',
  },
];

const DEVICES = {
  mini: {
    name: 'Mini',
    subtitle: '大圆角机身 · 环形底栅 · 齐平开机键',
    front: '/assets/miniFront.webp',
    back: '/assets/miniBack.webp',
    rows: [
      ['内存 / 存储', '32GB 内存 / 6TB 存储'],
      ['并发撰写', '支持 10～15 份标书同时撰写'],
      ['机身尺寸', '12 × 12 × 7 cm'],
      ['适用团队', '适合小型团队'],
      ['预装软件', '标书智能撰写 / 智能审核 / 企业资料库'],
      ['部署方式', '企业内网部署，办公电脑通过 UKey 获取招标文件'],
      ['参考报价', '待核对 · 联系专属顾问获取'],
    ],
  },
  pro: {
    name: 'Pro',
    subtitle: '斜切上盖 · 立体竖栅 · 齐平开机键',
    front: '/assets/proFront.webp',
    back: '/assets/proBack.webp',
    rows: [
      ['内存 / 存储', '64GB 内存 / 30TB 存储'],
      ['并发撰写', '支持 30～40 份标书同时撰写'],
      ['机身尺寸', '18 × 18 × 10 cm'],
      ['适用团队', '适合中大型团队'],
      ['预装软件', '标书智能撰写 / 智能审核 / 企业资料库'],
      ['部署方式', '企业内网部署，办公电脑通过 UKey 获取招标文件'],
      ['参考报价', '待核对 · 联系专属顾问获取'],
    ],
  },
};

export const ProductPage: React.FC<ProductPageProps> = ({ onOpenBuy }) => {
  const [activeStage, setActiveStage] = useState(STAGES[0].key);
  const [faces, setFaces] = useState<{ mini: 'front' | 'back'; pro: 'front' | 'back' }>({
    mini: 'front',
    pro: 'front',
  });
  const [zoomImg, setZoomImg] = useState<{ src: string; alt: string } | null>(null);

  const currentStage = STAGES.find((s) => s.key === activeStage) || STAGES[0];

  return (
    <div className="bvp-product-page">
      <div className="bvp-wrap">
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
              {STAGES.map((stage) => {
                const active = stage.key === activeStage;
                return (
                  <div key={stage.key} className={`bvp-product-step${active ? ' is-active' : ''}`}>
                    <button
                      type="button"
                      aria-expanded={active}
                      onClick={() => setActiveStage(stage.key)}
                    >
                      <span>{stage.num}</span>
                      {stage.title}
                    </button>
                    {active && <p>{stage.detail}</p>}
                  </div>
                );
              })}

              <div className="bvp-product-cta">
                <button
                  type="button"
                  className="bvp-btn bvp-btn--primary"
                  onClick={() => onOpenBuy('both')}
                >
                  立即购买 / 预约演示
                </button>
              </div>
            </div>

            <figure className="bvp-product-shot-wrap">
              <button
                type="button"
                className="bvp-product-shot"
                onClick={() => setZoomImg({ src: currentStage.image, alt: currentStage.caption })}
              >
                <img src={currentStage.image} alt={currentStage.caption} />
                <span>点击放大查看细节</span>
              </button>
              <figcaption>实景界面 · {currentStage.caption}</figcaption>
            </figure>
          </div>
        </section>

        <section className="bvp-box-section">
          <div className="bvp-box-label">02 / 部署架构</div>
          <h2>从公网找标到内网编审</h2>
          <p className="bvp-box-intro">
            弈举投标工作站预装标书编制与审核软件，支持企业资料私有化部署，提供软硬件一体交付与部署服务。
          </p>
          <div className="bvp-arch-grid">
            {ARCH_NODES.map((node, idx) => (
              <article key={node.title} className="bvp-arch-card">
                <small>{`0${idx + 1} · ${node.tag}`}</small>
                <h3>{node.title}</h3>
                <p>{node.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="bvp-box-section">
          <div className="bvp-box-label">03 / 机型对比</div>
          <h2>选择适合团队的弈举投标工作站</h2>
          <div className="bvp-device-grid">
            {(['mini', 'pro'] as const).map((id) => {
              const dev = DEVICES[id];
              const face = faces[id];
              const imgSrc = face === 'front' ? dev.front : dev.back;
              const altText = `弈举投标工作站 ${dev.name} ${face === 'front' ? '正面' : '插口面'}`;
              return (
                <article key={id} className="bvp-device-card">
                  <div className="bvp-device-cardhead">
                    <h3>弈举投标工作站 {dev.name}</h3>
                    <div className="bvp-face-switch">
                      <button
                        type="button"
                        className={face === 'front' ? 'is-active' : ''}
                        onClick={() => setFaces((prev) => ({ ...prev, [id]: 'front' }))}
                      >
                        正面
                      </button>
                      <button
                        type="button"
                        className={face === 'back' ? 'is-active' : ''}
                        onClick={() => setFaces((prev) => ({ ...prev, [id]: 'back' }))}
                      >
                        插口面
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="bvp-device-photo"
                    onClick={() => setZoomImg({ src: imgSrc, alt: altText })}
                  >
                    <img src={imgSrc} alt={altText} />
                  </button>
                  <h4>{dev.subtitle}</h4>
                  <dl>
                    {dev.rows.map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <button
                    type="button"
                    className="bvp-btn bvp-btn--primary bvp-btn--block"
                    onClick={() => onOpenBuy(id)}
                  >
                    选购 {dev.name} 版
                  </button>
                </article>
              );
            })}
          </div>
          <div className="bvp-box-foot">外观与接口为设计示意，具体配置以交付机型为准</div>
        </section>
      </div>

      {zoomImg && (
        <div
          className="bvp-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={zoomImg.alt}
          onClick={() => setZoomImg(null)}
        >
          <div className="bvp-lightbox" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="bvp-lightbox-close"
              aria-label="关闭"
              onClick={() => setZoomImg(null)}
            >
              &times;
            </button>
            <img src={zoomImg.src} alt={zoomImg.alt} />
            <p>{zoomImg.alt}</p>
          </div>
        </div>
      )}
    </div>
  );
};
