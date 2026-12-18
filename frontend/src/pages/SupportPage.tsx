import React, { useState } from 'react';
import type { PortalConfig, PortalRoute, UKeyProbeResult } from '../types/api';

interface SupportPageProps {
  config: PortalConfig | null;
  ukeyProbe: UKeyProbeResult | null;
  probing: boolean;
  onRecheckUKey: () => void;
  onOpenUKeySettings: () => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onNavigate: (route: PortalRoute) => void;
  onNotify: (msg: string, type?: 'success' | 'info') => void;
}

const FAQ_LIST: Array<[string, string]> = [
  [
    '没有部署弈举投标工作站，可以下载招标文件吗？',
    '可以。免费查标讯与下载解压无需部署工作站。请先核对公告中的购标条件、授权范围和截止时间，交易平台的收费要求以项目公告为准。',
  ],
  [
    '助手已安装，为什么仍提示未检测到 UKey？',
    '请确认国网优泰中间件（UTCDaemon，监听 127.0.0.1:58902）与 bidbot 助手均已启动，电子钥匙已插入当前办公电脑。重新插接后点击「检测本机助手与 UKey」。',
  ],
  [
    'ECP 账号和 UKey 的 PIN 在哪里设置？',
    '遵循安全红线，网站不收集也不保存 UKey PIN 与 ECP 密码。请在本地电脑的 bidbot 桌面客户端配置中心输入并核对；若 PIN 校验失败请暂停重复尝试，以免锁卡。',
  ],
  [
    '同一项目有多个分包，如何确认取对了文件？',
    '在「下载与解压」中按项目编号查找，核对分标编号和包名后点击「展开文件」检查自动解压生成的文件清单，确认齐全后再进入工作台。',
  ],
  [
    '多层压缩包没有全部展开怎么办？',
    '后端解压引擎会递归展开 zip/rar/7z/tar/gz 嵌套压缩包并自动修复中文文件名乱码。如遇加密压缩包，需向招标代理确认密码后本地解压再导入。',
  ],
  [
    '在公司外访问不了工作台怎么办？',
    '弈举投标工作站部署在企业内网。请向企业管理员确认内网地址与访问权限，回到局域网后重试；期间仍可在公网正常查标讯、派单下载和解压。',
  ],
];

export const SupportPage: React.FC<SupportPageProps> = ({
  config,
  ukeyProbe,
  probing,
  onRecheckUKey,
  onOpenUKeySettings,
  onOpenBuy,
  onNavigate,
  onNotify,
}) => {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const latestClient = config?.latest_client;

  const copyHotline = async () => {
    try {
      await navigator.clipboard.writeText('15312065105');
      onNotify('服务热线 15312065105 已复制', 'success');
    } catch {
      onNotify('请手动复制服务热线：15312065105', 'info');
    }
  };

  return (
    <div className="bvp-support-page">
      <div className="bvp-wrap">
        <div className="bvp-support-top">
          <div>
            <small>BIDVOLT / SUPPORT</small>
            <h1>产品支持中心</h1>
          </div>
          <div className="bvp-support-actions">
            {latestClient && latestClient.file_available ? (
              <a href={latestClient.download_url} className="bvp-btn bvp-btn--primary">
                下载助手 v{latestClient.version}
              </a>
            ) : (
              <button type="button" className="bvp-btn bvp-btn--primary" onClick={onOpenUKeySettings}>
                配置下载助手
              </button>
            )}
            <button type="button" className="bvp-btn bvp-btn--secondary" onClick={() => onOpenBuy('both')}>
              预约部署顾问
            </button>
          </div>
        </div>

        <div className="bvp-support-grid">
          <article className="bvp-support-card">
            <h2>下载助手安装与环境检测</h2>
            <p>
              <strong>Windows {latestClient ? `v${latestClient.version}` : 'v1.0.4'}</strong> · 适用于 Windows 办公电脑
            </p>
            <ol>
              <li>安装并启动弈举下载助手（<code>bidbot</code>）与国网优泰 UKey 中间件（UTCDaemon）。</li>
              <li>将企业 UKey 插入投标人办公电脑的 USB 口。</li>
              <li>在标讯大厅选定标包发起下载任务，助手自动拉取并回传解压。</li>
            </ol>
            {ukeyProbe && (
              <div className={`bvp-banner ${ukeyProbe.ukeyDetected ? 'bvp-banner--ok' : 'bvp-banner--warn'}`}>
                {ukeyProbe.message}
              </div>
            )}
            <div className="bvp-support-actions">
              <button
                type="button"
                className="bvp-btn bvp-btn--primary bvp-btn--sm"
                onClick={onRecheckUKey}
                disabled={probing}
              >
                {probing ? '检测中…' : '检测本机助手与 UKey'}
              </button>
              <button
                type="button"
                className="bvp-btn bvp-btn--secondary bvp-btn--sm"
                onClick={() => onNavigate('download_extract')}
              >
                前往下载与解压 &rarr;
              </button>
            </div>
          </article>

          <article className="bvp-support-card">
            <h2>UKey 电子钥匙登录与排障</h2>
            <p>
              请将 UKey 插入<strong>投标人办公电脑 USB 口</strong>，在客户端配置中填写 ECP 账号及对应电子钥匙的 PIN 口令。
            </p>
            <dl className="bvp-support-dl">
              <div>
                <dt>未识别钥匙</dt>
                <dd>确认 UTCDaemon (127.0.0.1:58902) 已启动并重新插接 UKey。</dd>
              </div>
              <div>
                <dt>PIN 校验失败</dt>
                <dd>暂停尝试，核对账号与钥匙是否匹配（避免连续输错锁卡）。</dd>
              </div>
              <div>
                <dt>多层压缩包</dt>
                <dd>服务端解压引擎自动逐层展开，加密文件需先向招标方确认密码。</dd>
              </div>
            </dl>
            <div className="bvp-support-actions">
              <button type="button" className="bvp-btn bvp-btn--primary bvp-btn--sm" onClick={onOpenUKeySettings}>
                打开 UKey 与助手设置
              </button>
            </div>
          </article>

          <article className="bvp-support-card">
            <h2>弈举投标工作站部署与工作台连接</h2>
            <ol>
              <li>为弈举投标工作站接通电源，接入企业局域网。</li>
              <li>向企业管理员获取本企业的内网工作站访问地址。</li>
              <li>在「弈举工作台」页面保存工作站地址并在同网段浏览器直达。</li>
            </ol>
            <p className="bvp-muted">不在公司内网时，您仍可免费查标讯、派单下载和解压。</p>
            <div className="bvp-support-actions">
              <button type="button" className="bvp-btn bvp-btn--secondary bvp-btn--sm" onClick={() => onNavigate('product')}>
                查看工作站机型
              </button>
              <button type="button" className="bvp-btn bvp-btn--primary bvp-btn--sm" onClick={() => onNavigate('workbench')}>
                前往弈举工作台
              </button>
            </div>
          </article>

          <article className="bvp-support-card">
            <h2>官方人工技术支持</h2>
            <div className="bvp-support-contact">
              <figure>
                <img src="/assets/supportQr.png" alt="官方微信客服二维码" />
                <figcaption>微信扫码联系专属技术顾问</figcaption>
              </figure>
              <div>
                <span className="bvp-tiny">服务热线</span>
                <a href="tel:15312065105" className="bvp-hotline-num">
                  15312065105
                </a>
                <button type="button" className="bvp-link-btn" onClick={copyHotline}>
                  一键复制号码
                </button>
                <p className="bvp-muted">工作日 09:00–18:30</p>
                <button type="button" className="bvp-btn bvp-btn--primary bvp-btn--sm" onClick={() => onOpenBuy('both')}>
                  预约现场/远程部署咨询
                </button>
              </div>
            </div>
          </article>
        </div>

        <section className="bvp-faq-sec">
          <h2>常见问题</h2>
          <div className="bvp-faq-list">
            {FAQ_LIST.map(([q, a], idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={q} className={`bvp-faq-item${isOpen ? ' is-open' : ''}`}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                  >
                    <span>{q}</span>
                    <span>{isOpen ? '−' : '+'}</span>
                  </button>
                  {isOpen && <p>{a}</p>}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
