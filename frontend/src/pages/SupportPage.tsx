import type { ClientInstaller } from '../lib/clientInstaller';
import React, { useState } from 'react';
import { isNewerVersion } from '../api/ukey';
import type { BidbotBridgeStatus, PortalRoute } from '../types/api';

interface SupportPageProps {
  installer: ClientInstaller;
  bidbotStatus: BidbotBridgeStatus;
  onInstallOrConfigureBidbot: () => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onNavigate: (route: PortalRoute) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

const STEPS = [
  ['安装弈举投标助手', 'Windows 桌面端自动配置'],
  ['标讯大厅下载解压', '自动多层拆包落盘本地'],
  ['登录企业内网工作台', '局域网安全编审标书'],
];

const FAQ_ITEMS: Array<[string, string]> = [
  [
    '为什么下载招标文件前需要先安装「弈举投标助手」？',
    '网页负责检索公告，桌面助手负责在本机下载文件、逐层解压附件并保存到指定目录。首次安装后，请启动助手并按提示完成配置，之后就能从网页发起下载。查标讯和下载文件无需部署工作站。',
  ],
  [
    '下载并自动解压后的招标文件保存在哪里，如何修改保存目录？',
    '进入「已下载招标文件」，在页面上方查看「当前保存路径」，点击「打开文件目录」即可查看文件。要更换目录，请点击「修改保存路径」，在助手设置中选择新目录并保存。',
  ],
  [
    '下载过程中提示「连接中断」或失败该如何处理？',
    '确认网络已恢复、助手正在运行，且保存目录有足够的可用空间。在「已下载招标文件」找到失败的任务，点击状态旁的红色刷新图标重新下载。若仍失败，请将项目编号和错误提示发给技术顾问。',
  ],
  [
    '点击「去投标」时，工作站内网地址从哪里获取？',
    '请向企业网络管理员或负责部署的技术顾问索取工作站访问地址。将电脑接入企业局域网后，在登录窗口填入完整地址，包括开头的 http:// 或 https:// 以及管理员提供的端口号。',
  ],
  [
    '弈举投标工作台的登录账号和密码如何获取或重置？',
    '首次使用请向企业工作台管理员申请账号和初始密码。忘记密码时，请联系管理员核实身份并重置密码，无需重新安装桌面助手。',
  ],
  [
    '弈举投标工作站 Mini 版与 Pro 版如何选择？',
    '先统计截标高峰期需要同时编写的标书数量，再估算历史标书和资料库占用的空间。小型团队可优先考虑 Mini 版。若多个项目常常并行、资料库较大，建议选 Pro 版。可在「产品介绍」对比两款机型的并发撰写能力和存储容量。',
  ],
  [
    '企业要求大模型推理也不能出内网，支持本地部署模型吗？',
    '支持。弈举投标工作站 Mini 与 Pro 均默认将企业资料与标书文件私有存储在企业内网；如企业因涉密或高合规要求，希望大模型推理也完全留在内网不经外网调用，可选购弈举投标工作站 Pro（本地模型版），支持企业内网本地部署算力模型，具体配置方案可联系专属顾问确认。',
  ],
];

const CARD_ICONS = [
  'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
  'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10',
  'M3 15v-4a9 9 0 0 1 18 0v6q0 4-6 4h-3M3 11h4v6H3zM21 11h-4v6h4',
];

export const SupportPage: React.FC<SupportPageProps> = ({
  installer,
  bidbotStatus,
  onInstallOrConfigureBidbot,
  onOpenBuy,
  onNavigate,
  onNotify,
}) => {
  const HOTLINE = window.BVBoxAssets?.hotline || '';
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const latestPublishedVersion = installer.version;
  const hasUpgrade = Boolean(
    bidbotStatus.reachable &&
      bidbotStatus.version &&
      latestPublishedVersion &&
      isNewerVersion(bidbotStatus.version, latestPublishedVersion),
  );

  const handleCopyHotline = async () => {
    try {
      await navigator.clipboard.writeText(HOTLINE);
      onNotify('服务热线已复制', 'success');
    } catch {
      onNotify(`请手动复制服务热线：${HOTLINE}`, 'info');
    }
  };

  const renderCardTitle = (idx: number, label: string, step?: string) => (
    <div className="bvp-support-heading">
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
      <div>
        {step && <small>步骤 0{idx + 1} · {step}</small>}
        <h2>{label}</h2>
      </div>
    </div>
  );

  return (
    <div className="bvp-support-page">
      <div className="bvp-support-wrap">
        <section className="bvp-support-top">
          <div>
            <small>yijutoubiao · 产品支持中心</small>
            <h1>产品支持中心</h1>
            <p>三步完成弈举投标助手安装、国网招标文件下载解压和企业内网工作站连接。遇到问题，可直接联系专属技术顾问。</p>
          </div>
          <ol className="bvp-support-steps" aria-label="三步上手">
            {STEPS.map(([title, detail], idx) => (
              <li key={title}>
                <span aria-hidden="true">0{idx + 1}</span>
                <strong>{title}</strong>
                {detail}
              </li>
            ))}
          </ol>
        </section>

        <div className="bvp-support-grid">
          <article>
            {renderCardTitle(0, '安装弈举投标助手', '桌面端')}
            <p>在 Windows 办公电脑上安装桌面助手，安全下载并自动解压国网招标文件。</p>
            <ul>
              <li>支持 Windows 10 / 11（64 位）。双击安装包，按默认向导完成安装。</li>
              <li>首次启动时可设置本地保存目录。助手常驻系统托盘，自动响应网页下载请求。</li>
              <li>重装或升级助手时，自动保留原有本地配置与已下载任务记录。</li>
            </ul>
            <div className="bvp-support-actions">
              <button
                type="button"
                className="bvp-support-primary"
                data-action="install"
                onClick={onInstallOrConfigureBidbot}
              >
                {hasUpgrade ? '下载新版弈举投标助手' : '下载弈举投标助手'}
              </button>
              <small>{latestPublishedVersion ? `当前推荐 v${latestPublishedVersion} · ` : ''}Windows</small>
            </div>
          </article>

          <article>
            {renderCardTitle(1, '下载与查找招标文件', '自动解压')}
            <p>在国网标讯大厅检索公告并免费下载文件，助手会逐层解压压缩包与嵌套附件。</p>
            <ul>
              <li>在「国网标讯大厅」按项目编号、招标人或采购类型检索公告，查看标包要求。</li>
              <li>点击「下载并解压」，在「已下载招标文件」实时查看进度，展开任务查看子文件。</li>
              <li>可一键打开本地目录或修改保存路径。网络中断后，点击红色刷新图标重试。</li>
            </ul>
            <div className="bvp-support-actions">
              <button
                type="button"
                className="bvp-support-primary"
                data-action="downloads"
                onClick={() => onNavigate('download_extract')}
              >
                查看已下载招标文件
              </button>
              <button
                type="button"
                className="bvp-support-link"
                onClick={() => onNavigate('notices')}
              >
                前往国网标讯大厅
              </button>
            </div>
          </article>

          <article>
            {renderCardTitle(2, '登录弈举投标工作台', '企业内网')}
            <p>将办公电脑接入企业局域网，连接已部署的弈举投标工作站，开始智能编审标书。</p>
            <ul>
              <li>企业资料库、历史标书和编审记录均保存在企业内网工作站本地，保障数据安全。</li>
              <li>进入「弈举投标工作台」或点击「去投标」，用企业提供的工作站地址、账号和密码登录。</li>
              <li>在同一浏览器中，从标讯大厅或已下载列表点击「去投标」，所选项目将自动带入工作台。</li>
            </ul>
            <div className="bvp-support-actions">
              <button
                type="button"
                className="bvp-support-primary"
                data-action="work"
                onClick={() => onNavigate('workbench')}
              >
                登录弈举投标工作台
              </button>
            </div>
          </article>
        </div>

        <section className="bvp-support-contact">
          <div>
            {renderCardTitle(3, '联系专属技术支持')}
            <p>从一体机上架配网、工作站局域网地址配置，到助手安装与标书工作台上手培训，专属技术顾问提供一对一支持。</p>
            <ul className="bvp-support-services">
              <li>工作站部署与配网</li>
              <li>内网连接排查</li>
              <li>助手安装协助</li>
              <li>产品演示与采购</li>
            </ul>
            <div className="bvp-support-hotline">
              <div>
                <div className="bvp-support-number">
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
                </div>
                <small>服务时间：工作日 09:00–18:30</small>
              </div>
              <button
                type="button"
                className="bvp-support-primary"
                data-action="buy"
                onClick={() => onOpenBuy('both')}
              >
                预约部署咨询
              </button>
            </div>
          </div>
          <figure>
            <img src="/assets/supportQr.png" alt="官方微信客服二维码" />
            <figcaption>
              <strong>微信扫码添加专属技术顾问</strong>
              添加请备注企业名称，快速对接
            </figcaption>
          </figure>
        </section>

        <section className="bvp-support-faq">
          <h2>常见问题</h2>
          {FAQ_ITEMS.map(([q, a], idx) => {
            const expanded = openFaq === idx;
            return (
              <div key={q}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={`support-answer-${idx}`}
                  onClick={() => setOpenFaq(expanded ? null : idx)}
                >
                  <span aria-hidden="true">0{idx + 1}</span>
                  {q}
                </button>
                <div id={`support-answer-${idx}`} aria-hidden={!expanded}>
                  <p>{a}</p>
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </div>
  );
};
