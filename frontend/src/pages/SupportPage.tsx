import React, { useState } from 'react';
import { isNewerVersion } from '../api/ukey';
import type { BidbotBridgeStatus, PortalConfig, PortalRoute, UKeyProbeResult } from '../types/api';

interface SupportPageProps {
  config: PortalConfig | null;
  ukeyProbe: UKeyProbeResult | null;
  bidbotStatus: BidbotBridgeStatus;
  probing: boolean;
  onRecheckUKey: () => void;
  onOpenBidbotSettings: () => void;
  onInstallOrConfigureBidbot: () => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onNavigate: (route: PortalRoute) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

const FAQ_ITEMS: Array<[string, string]> = [
  [
    '没有部署弈举投标工作站，可以下载招标文件吗？',
    '可以。免费查标讯与下载解压无需部署工作站。请先核对公告中的购标条件、授权范围和截止时间，交易平台的收费要求以项目公告为准。',
  ],
  [
    '助手已安装，为什么仍提示未检测到 UKey？',
    '请确认助手已启动，电子钥匙已插入投标人办公电脑。重新插接后点击「检测本机助手与 UKey」，仍无法识别时请联系技术顾问。',
  ],
  [
    'ECP 账号、UKey PIN 和标书保存路径在哪里设置？',
    '点击「打开账号与 PIN 设置」将直接唤起本机投标助手的统一配置窗口；填写国网 ECP 账号、UKey PIN、企业结算信息并确认标书保存路径（默认「下载\\弈举招标文件」），无需配置 Web 服务，所有凭据仅保存在本机。',
  ],
  [
    '下载完成后文件保存在哪里？还需要再次从网页下载吗？',
    '不需要二次下载。助手拉取国网标书后会直接在本机自动递归解压至「下载\\弈举招标文件\\<项目目录>」（也可自定义目录），在「下载与解压」页点击「打开本地文件夹」即可直接使用。',
  ],
  [
    '多层压缩包没有全部展开怎么办？',
    '查看解压结果中未展开的文件。加密包需向文件提供方确认密码，文件不完整时请重新下载原包，再导入下载助手解压。',
  ],
  [
    '在公司外访问不了工作台怎么办？',
    '工作台使用企业内网地址。请向管理员确认访问地址与网络权限，回到企业局域网后重试。期间仍可免费查标讯、下载和解压。',
  ],
];

const CARD_ICONS = [
  'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  'M11 13a5.5 5.5 0 1 1 2 2L7 21H3v-4zM17 7h.1',
  'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10',
  'M3 15v-4a9 9 0 0 1 18 0v6q0 4-6 4h-3M3 11h4v6H3zM21 11h-4v6h4',
];

const HOTLINE = '15312065105';

export const SupportPage: React.FC<SupportPageProps> = ({
  config,
  ukeyProbe,
  bidbotStatus,
  probing,
  onRecheckUKey,
  onOpenBidbotSettings,
  onInstallOrConfigureBidbot,
  onOpenBuy,
  onNavigate,
  onNotify,
}) => {
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [localStatus, setLocalStatus] = useState('');

  const latestPublishedVersion = config?.latest_client?.file_available
    ? config.latest_client.version
    : '';
  const version = latestPublishedVersion || bidbotStatus.version || config?.latest_client?.version || '1.0.4';
  const hasUpgrade = Boolean(
    bidbotStatus.reachable &&
      bidbotStatus.version &&
      latestPublishedVersion &&
      isNewerVersion(bidbotStatus.version, latestPublishedVersion),
  );

  const handleCheckEnv = () => {
    onRecheckUKey();
    const msg = bidbotStatus.reachable
      ? ukeyProbe?.ukeyDetected
        ? `检测通过：投标助手在线，${ukeyProbe.message}`
        : '本机投标助手已在线，正在检测 UKey 电子钥匙状态'
      : '已发起本机助手与 UTCDaemon 只读检测，请查看状态反馈';
    setLocalStatus(msg);
    onNotify(msg, ukeyProbe?.ukeyDetected ? 'success' : 'info');
  };

  const handleCopyHotline = async () => {
    try {
      await navigator.clipboard.writeText(HOTLINE);
      setLocalStatus('服务热线已复制');
      onNotify('服务热线已复制', 'success');
    } catch {
      setLocalStatus(`服务热线：${HOTLINE}`);
      onNotify(`请手动复制服务热线：${HOTLINE}`, 'info');
    }
  };

  const renderCardTitle = (idx: number, label: string) => (
    <h2>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={CARD_ICONS[idx]} />
      </svg>
      {label}
    </h2>
  );

  return (
    <div className="bvp-support-page">
      <div className="bvp-support-wrap">
        <div className="bvp-support-top">
          <div>
            <small>BIDVOLT　/　SUPPORT</small>
            <h1>产品支持中心</h1>
          </div>
          <div className="bvp-support-actions">
            <button
              type="button"
              className="bvp-support-primary"
              data-action="install"
              onClick={onInstallOrConfigureBidbot}
            >
              下载助手
            </button>
            <button
              type="button"
              className="bvp-support-outline"
              data-action="buy"
              onClick={() => onOpenBuy('both')}
            >
              预约部署顾问
            </button>
          </div>
        </div>

        <div className="bvp-support-grid">
          <article>
            {renderCardTitle(0, '下载助手安装与环境检测')}
            <p>
              <strong>Windows v{version}</strong>　适用于 Windows 办公电脑
              {hasUpgrade && (
                <span
                  className="bvp-ukey-status-tag"
                  style={{ marginTop: 0, marginLeft: 8 }}
                >
                  发现新版本 v{latestPublishedVersion}（支持覆盖升级，保留本机配置）
                </span>
              )}
              {bidbotStatus.reachable && (
                <>
                  <br />
                  <span style={{ color: bidbotStatus.configured ? '#0f766e' : '#b45309', fontSize: 12 }}>
                    本机投标助手已运行 ·{' '}
                    {bidbotStatus.configured
                      ? `已完成配置（${bidbotStatus.enterprise_name || bidbotStatus.user_name}）`
                      : '待填写 UKey 与企业结算配置'}
                  </span>
                </>
              )}
              {ukeyProbe && (
                <>
                  <br />
                  <span style={{ color: ukeyProbe.ukeyDetected ? '#0f766e' : '#b45309', fontSize: 12 }}>
                    最近检测：{ukeyProbe.message}
                  </span>
                </>
              )}
            </p>
            <ol>
              <li>下载安装弈举下载助手，启动后检测本机环境（无需配置 Web 服务）。</li>
              <li>将企业 UKey 插入投标人办公电脑 USB 口，并确认标书保存路径（默认「下载\弈举招标文件」）。</li>
              <li>在标讯大厅选定项目，一键直推本机拉取并自动递归解压到本地文件夹。</li>
            </ol>
            <div className="bvp-support-actions">
              <button
                type="button"
                className="bvp-support-primary"
                data-action="install"
                onClick={onInstallOrConfigureBidbot}
              >
                {hasUpgrade
                  ? `下载新版安装包 v${latestPublishedVersion} (.exe)`
                  : '下载助手安装包 (.exe)'}
              </button>
              <button
                type="button"
                className="bvp-support-outline"
                data-action="check"
                disabled={probing}
                onClick={handleCheckEnv}
              >
                {probing ? '检测中…' : '检测本机助手与 UKey'}
              </button>
              <button
                type="button"
                className="bvp-support-link"
                data-action="downloads"
                onClick={() => onNavigate('download_extract')}
              >
                前往下载与解压 →
              </button>
            </div>
          </article>

          <article>
            {renderCardTitle(1, 'UKey 电子钥匙登录与排障')}
            <p>
              请将 UKey 插入<strong>投标人办公电脑 USB 口</strong>
              ，点击下方按钮直接唤起本机投标助手统一配置窗口，填写 ECP 账号、PIN 口令与企业结算信息（仅存本机，不上传云端）。
            </p>
            <dl>
              <div>
                <dt>未识别钥匙</dt>
                <dd>重新插接，确认助手已启动后重检。</dd>
              </div>
              <div>
                <dt>PIN 校验失败</dt>
                <dd>暂停尝试，核对账号与钥匙是否匹配。</dd>
              </div>
              <div>
                <dt>多层压缩包</dt>
                <dd>助手自动逐层解压，加密文件需确认密码。</dd>
              </div>
            </dl>
            <div className="bvp-support-actions">
              <button
                type="button"
                className="bvp-support-primary"
                data-action="settings"
                onClick={onOpenBidbotSettings}
              >
                打开账号与 PIN 设置
              </button>
            </div>
          </article>

          <article>
            {renderCardTitle(2, '弈举投标工作站部署与工作台连接')}
            <ol>
              <li>为弈举投标工作站接通电源，接入企业局域网。</li>
              <li>向企业管理员获取本企业的内网访问地址。</li>
              <li>在同网段办公电脑上通过浏览器登录工作台。</li>
            </ol>
            <p>不在公司内网时，网页会提示检查网络。您仍可免费查标讯、下载和解压。</p>
            <div className="bvp-support-actions">
              <button
                type="button"
                className="bvp-support-outline"
                data-action="box"
                onClick={() => onNavigate('product')}
              >
                查看弈举投标工作站机型
              </button>
              <button
                type="button"
                className="bvp-support-primary"
                data-action="work"
                onClick={() => onNavigate('workbench')}
              >
                前往弈举工作台
              </button>
            </div>
          </article>

          <article>
            {renderCardTitle(3, '官方人工技术支持')}
            <div className="bvp-support-contact">
              <figure>
                <img src="/assets/supportQr.png" alt="官方微信客服二维码" />
                <figcaption>微信扫码联系专属技术顾问</figcaption>
              </figure>
              <div>
                服务热线
                <a href={`tel:${HOTLINE}`}>{HOTLINE}</a>
                <button
                  type="button"
                  className="bvp-support-link"
                  data-action="copy"
                  onClick={() => void handleCopyHotline()}
                >
                  一键复制号码
                </button>
                <p>工作日 09:00–18:30</p>
                <button
                  type="button"
                  className="bvp-support-primary"
                  data-action="buy"
                  onClick={() => onOpenBuy('both')}
                >
                  预约现场/远程部署咨询
                </button>
              </div>
            </div>
          </article>
        </div>

        <section className="bvp-support-faq">
          <h2>常见问题</h2>
          {FAQ_ITEMS.map(([q, a], idx) => {
            const expanded = openFaq === idx;
            return (
              <div key={q}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpenFaq(expanded ? null : idx)}
                >
                  {q}
                </button>
                <div aria-hidden={!expanded}>
                  <p>{a}</p>
                </div>
              </div>
            );
          })}
        </section>

        <p className="bvp-support-tip">
          国网 UKey 只读检测直连本机 UTCDaemon（默认 127.0.0.1:58902），所有账号与结算配置统一在本机投标助手完成。
        </p>
        <div className="bvp-support-toast" role="status">
          {localStatus}
        </div>
      </div>
    </div>
  );
};
