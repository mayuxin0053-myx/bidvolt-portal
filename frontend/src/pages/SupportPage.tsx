import React, { useState } from 'react';
import { isNewerVersion } from '../api/ukey';
import { ThemeSwitch, type NoticeThemeProps } from '../components/NoticeControls';
import type { BidbotBridgeStatus, PortalConfig, PortalRoute } from '../types/api';

interface SupportPageProps extends NoticeThemeProps {
  config: PortalConfig | null;
  bidbotStatus: BidbotBridgeStatus;
  onInstallOrConfigureBidbot: () => void;
  onOpenBuy: (model: 'both' | 'mini' | 'pro') => void;
  onNavigate: (route: PortalRoute) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

const STEPS = [
  ['安装弈举投标助手', 'Win 桌面端'],
  ['标讯大厅下载解压', '自动多层拆包'],
  ['登录内网工作台', '局域网安全编标'],
];

const FAQ_ITEMS: Array<[string, string]> = [
  ['为什么下载招标文件前需要先安装「弈举投标助手」？', '网页负责检索公告，桌面助手负责在本机拉取原包并自动逐层解压到指定目录。首次安装启动并完成配置后，即可从网页一键发起下载，查标与下载无需部署工作站。'],
  ['解压后的招标文件保存在哪里，如何修改保存目录？', '进入「下载招标文件并解压」页，顶部状态条会显示当前保存目录，点击「打开文件目录」可直接查看。需要更换路径时，点击「助手设置」重新选择目录并保存即可。'],
  ['下载过程中提示「连接中断」或失败该如何处理？', '请确认网络正常、助手正在运行且磁盘空间充足，在下载清单中点击状态旁的红色刷新图标即可重新下载。若仍失败，请将项目编号与提示发给技术顾问。'],
  ['点击「去投标」时，工作站内网地址从哪里获取？', '请向企业网络管理员或部署顾问获取工作站局域网访问地址。电脑接入企业内网后，填入包含 http:// 或 https:// 及端口号的完整地址即可连接。'],
  ['弈举投标工作台的登录账号和密码如何获取或重置？', '首次使用请向企业工作台管理员申请账号与初始密码。忘记密码时联系企业管理员重置即可，无需重装桌面助手。'],
  ['弈举投标工作站 Mini 版与 Pro 版如何选择？', '按截标高峰期并发写标数与资料库体量选择。小型团队推荐 Mini 版（32GB/6TB，10~15 份并发），多项目并行或大型团队推荐 Pro 版（64GB/30TB，30~40 份并发），可在「产品介绍」查看详细对比。'],
  ['企业要求大模型推理也不能出内网，支持本地部署模型吗？', '支持。Mini 与 Pro 均默认将资料与标书私有存储在企业内网。若涉密或高合规场景要求大模型推理也完全不出内网，可选购 Pro（本地模型版），在企业内网本地部署私有算力模型，欢迎联系专属顾问定制方案。'],
];

const CARD_ICONS = [
  'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
  'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10',
  'M3 15v-4a9 9 0 0 1 18 0v6q0 4-6 4h-3M3 11h4v6H3zM21 11h-4v6h4',
];

const HOTLINE = '15312065105';

function CardIcon({ index }: { index: number }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={CARD_ICONS[index]} /></svg>;
}

export const SupportPage: React.FC<SupportPageProps> = ({
  config, bidbotStatus, onInstallOrConfigureBidbot, onOpenBuy, onNavigate, onNotify, theme, onThemeChange,
}) => {
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const latestPublishedVersion = config?.latest_client?.file_available ? config.latest_client.version : '';
  const hasUpgrade = Boolean(bidbotStatus.reachable && bidbotStatus.version && latestPublishedVersion && isNewerVersion(bidbotStatus.version, latestPublishedVersion));

  const handleCopyHotline = async () => {
    try {
      await navigator.clipboard.writeText(HOTLINE);
      onNotify('服务热线已复制', 'success');
    } catch {
      onNotify(`请手动复制服务热线：${HOTLINE}`, 'info');
    }
  };

  const renderCardTitle = (idx: number, label: string, step?: string) => (
    <div className="bvp-sp-heading">
      <CardIcon index={idx} />
      <div>{step && <small>步骤 0{idx + 1} · {step}</small>}<h2>{label}</h2></div>
    </div>
  );

  return (
    <div className="bvp-sp-page" data-theme={theme}>
      <div className="bvp-sp-wrap">
        <div className="bvp-sp-toolbar"><ThemeSwitch theme={theme} onThemeChange={onThemeChange} /></div>

        <section className="bvp-sp-top">
          <div className="bvp-sp-intro"><small>PRODUCT SUPPORT</small><h1>产品支持中心</h1><p>三步完成助手安装、招标文件自动拆包与内网工作站连接</p></div>
          <ol className="bvp-sp-steps" aria-label="三步上手">{STEPS.map(([title, detail], idx) => <li key={title}><span aria-hidden="true">0{idx + 1}</span><strong>{title}</strong><em>{detail}</em></li>)}</ol>
        </section>

        <div className="bvp-sp-grid">
          <article>{renderCardTitle(0, '安装弈举投标助手', '桌面端')}<ul><li>支持 Win10 / 11（64 位）一键安装</li><li>常驻系统托盘，自动响应网页下载</li><li>升级自动保留本地配置与下载记录</li></ul><div className="bvp-sp-actions"><button type="button" className="bvp-sp-primary" data-action="install" onClick={onInstallOrConfigureBidbot}>{hasUpgrade ? '下载新版弈举投标助手' : '下载弈举投标助手'}</button><small>{latestPublishedVersion ? `当前推荐 v${latestPublishedVersion} · Windows` : 'Windows'}</small></div></article>
          <article>{renderCardTitle(1, '下载与查找招标文件', '自动解压')}<ul><li>标讯大厅免费检索公告与标包门槛</li><li>嵌套压缩包与附件自动逐层解压</li><li>支持打开目录、改路径与断网重试</li></ul><div className="bvp-sp-actions"><button type="button" className="bvp-sp-primary" data-action="downloads" onClick={() => onNavigate('download_extract')}>查看已下载招标文件</button><button type="button" className="bvp-sp-link" onClick={() => onNavigate('notices')}>前往国网标讯大厅</button></div></article>
          <article>{renderCardTitle(2, '登录弈举投标工作台', '企业内网')}<ul><li>企业资料私有存储在内网工作站</li><li>局域网输入工作站地址与账号登录</li><li>点「去投标」自动将项目带入工作台</li></ul><div className="bvp-sp-actions"><button type="button" className="bvp-sp-primary" data-action="work" onClick={() => onNavigate('workbench')}>登录弈举投标工作台</button><small>企业局域网直连</small></div></article>
        </div>

        <section className="bvp-sp-contact">
          <div className="bvp-sp-contact-copy">{renderCardTitle(3, '联系专属技术支持')}<p>一对一协助工作站上架配网、局域网连接排查与上手培训</p><ul className="bvp-sp-services"><li>工作站部署与配网</li><li>内网连接排查</li><li>助手安装协助</li><li>产品演示与采购</li></ul><div className="bvp-sp-hotline"><div className="bvp-sp-hotline-main"><div className="bvp-sp-number"><a href={`tel:${HOTLINE}`}>{HOTLINE}</a><button type="button" className="bvp-sp-link" data-action="copy" onClick={() => void handleCopyHotline()}>一键复制</button><small>工作日 09:00–18:30</small></div></div><button type="button" className="bvp-sp-primary" data-action="buy" onClick={() => onOpenBuy('both')}>预约部署咨询</button></div></div>
          <figure><img src="/assets/supportQr.png" alt="官方微信客服二维码" /><figcaption>微信扫码添加专属技术顾问 · 备注企业名称</figcaption></figure>
        </section>

        <section className="bvp-sp-faq"><h2>常见问题</h2>{FAQ_ITEMS.map(([q, a], idx) => { const expanded = openFaq === idx; return <div key={q}><button type="button" aria-expanded={expanded} aria-controls={`support-answer-${idx}`} onClick={() => setOpenFaq(expanded ? null : idx)}><span aria-hidden="true">0{idx + 1}</span><strong>{q}</strong></button><div id={`support-answer-${idx}`} aria-hidden={!expanded}><p>{a}</p></div></div>; })}</section>
      </div>
    </div>
  );
};
