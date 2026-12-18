import React, { useEffect, useState } from 'react';
import {
  generateBidbotConfigTemplate,
  saveUKeyDaemonUrl,
} from '../api/ukey';
import type { Enterprise, PortalConfig, PortalUser, UKeyProbeResult } from '../types/api';
import { triggerTextDownload } from '../utils/format';

interface UKeySettingsDrawerProps {
  open: boolean;
  ukeyDaemonUrl: string;
  ukeyProbe: UKeyProbeResult | null;
  probing: boolean;
  user: PortalUser | null;
  enterprise: Enterprise | null;
  config: PortalConfig | null;
  onChangeDaemonUrl: (url: string) => void;
  onRecheck: (overrideUrl?: string) => void;
  onClose: () => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

export const UKeySettingsDrawer: React.FC<UKeySettingsDrawerProps> = ({
  open,
  ukeyDaemonUrl,
  ukeyProbe,
  probing,
  user,
  enterprise,
  config,
  onChangeDaemonUrl,
  onRecheck,
  onClose,
  onNotify,
}) => {
  const [daemonInput, setDaemonInput] = useState(ukeyDaemonUrl);
  const [serverBaseUrl, setServerBaseUrl] = useState(
    typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8080',
  );
  const [ecpUsername, setEcpUsername] = useState(enterprise?.credit_code || '');
  const [contactName, setContactName] = useState(enterprise?.contact || user?.display_name || '');
  const [mobile, setMobile] = useState(enterprise?.phone || '');
  const [email, setEmail] = useState(enterprise?.email || user?.email || '');
  const [orgAddr, setOrgAddr] = useState(enterprise?.address || '');
  const [pollInterval, setPollInterval] = useState(10);

  useEffect(() => {
    setDaemonInput(ukeyDaemonUrl);
  }, [ukeyDaemonUrl]);

  useEffect(() => {
    if (enterprise) {
      setEcpUsername((prev) => prev || enterprise.credit_code || '');
      setContactName((prev) => prev || enterprise.contact || '');
      setMobile((prev) => prev || enterprise.phone || '');
      setEmail((prev) => prev || enterprise.email || '');
      setOrgAddr((prev) => prev || enterprise.address || '');
    }
  }, [enterprise]);

  if (!open) return null;

  const handleSaveEndpoint = () => {
    const cleaned = daemonInput.trim() || 'http://127.0.0.1:58902/UTCDaemon/';
    saveUKeyDaemonUrl(cleaned);
    onChangeDaemonUrl(cleaned);
    onNotify('已保存本机 UTCDaemon 地址并触发安全预检', 'success');
    onRecheck(cleaned);
  };

  const handleExportConfig = () => {
    const content = generateBidbotConfigTemplate({
      serverBaseUrl: serverBaseUrl.trim() || 'http://127.0.0.1:8080',
      webUsername: user?.username || '',
      ecpUsername: ecpUsername.trim(),
      enterpriseName: enterprise?.name || '',
      userName: contactName.trim(),
      mobile: mobile.trim(),
      email: email.trim(),
      orgAddr: orgAddr.trim(),
      pollIntervalSec: pollInterval,
    });
    triggerTextDownload('config.toml', content);
    onNotify('已导出 bidbot config.toml（不含密码与 PIN，请在客户端界面安全输入）', 'success');
  };

  return (
    <div className="bvp-drawer-overlay" role="dialog" aria-modal="true" aria-label="UKey 与下载助手设置">
      <div className="bvp-drawer">
        <div className="bvp-drawer-head">
          <div>
            <h3>UKey 与下载助手设置</h3>
            <p>遵循安全红线：网站不保存 UKey PIN 或 ECP 密码，所有证书签名仅在办公电脑本地完成</p>
          </div>
          <button type="button" className="bvp-modal-close" onClick={onClose} aria-label="关闭">
            &times;
          </button>
        </div>

        <div className="bvp-drawer-body">
          <section className="bvp-drawer-sec">
            <h4>1. 本机 UTCDaemon 安全预检</h4>
            <div className={`bvp-check-row ${ukeyProbe?.ukeyDetected ? 'is-ok' : 'is-warn'}`}>
              <div className="bvp-check-main">
                <strong>
                  {ukeyProbe?.ukeyDetected
                    ? '电子钥匙已就绪'
                    : ukeyProbe?.daemonReachable
                    ? '中间件在线，待插入 UKey'
                    : '未检测到本机中间件'}
                </strong>
                <p>{ukeyProbe?.message || '点击「立即检测」向 UTCDaemon 发送 GetCertList 只读探针。'}</p>
                {ukeyProbe?.checkedAt && (
                  <span className="bvp-tiny">最近检测：{ukeyProbe.checkedAt}</span>
                )}
              </div>
              <button
                type="button"
                className="bvp-btn bvp-btn--secondary bvp-btn--xs"
                onClick={() => onRecheck(daemonInput)}
                disabled={probing}
              >
                {probing ? '检测中…' : '立即检测'}
              </button>
            </div>

            <div className="bvp-field">
              <label htmlFor="ukey-daemon-url">UTCDaemon 地址（默认 http://127.0.0.1:58902/UTCDaemon/）</label>
              <div className="bvp-inline-input">
                <input
                  id="ukey-daemon-url"
                  type="text"
                  value={daemonInput}
                  onChange={(e) => setDaemonInput(e.target.value)}
                  placeholder="http://127.0.0.1:58902/UTCDaemon/"
                />
                <button type="button" className="bvp-btn bvp-btn--primary bvp-btn--sm" onClick={handleSaveEndpoint}>
                  保存并检测
                </button>
              </div>
            </div>
          </section>

          <section className="bvp-drawer-sec">
            <h4>2. 下载助手客户端版本（bidbot）</h4>
            {config?.latest_client && config.latest_client.file_available ? (
              <div className="bvp-client-box">
                <div>
                  <strong>Windows 标书下载助手 v{config.latest_client.version}</strong>
                  <p>{config.latest_client.release_notes || '支持国网 ECP 2.0 UKey 登录、分批拉包与断点续传回传。'}</p>
                </div>
                <a href={config.latest_client.download_url} className="bvp-btn bvp-btn--primary bvp-btn--sm">
                  下载安装包
                </a>
              </div>
            ) : (
              <div className="bvp-banner bvp-banner--info">
                服务端暂未上传已发布的 Windows 安装包（<code>.exe</code>）；开发联调可直接运行仓库内 <code>ukey-client/desktop_app.py</code> 或由管理员在 <code>/client-versions</code> 发布安装包。
              </div>
            )}
          </section>

          <section className="bvp-drawer-sec">
            <h4>3. 一键生成 bidbot 配置文件（config.toml）</h4>
            <p className="bvp-muted">
              字段严格对齐 <code>ukey-client/config.toml.example</code>。为保障安全，导出的模板密码与 PIN 均留空，请在客户端本地填写。
            </p>
            <div className="bvp-grid-2">
              <div className="bvp-field">
                <label htmlFor="cfg-server-url">标讯后端地址 (server.base_url)</label>
                <input
                  id="cfg-server-url"
                  type="text"
                  value={serverBaseUrl}
                  onChange={(e) => setServerBaseUrl(e.target.value)}
                />
              </div>
              <div className="bvp-field">
                <label htmlFor="cfg-ecp-user">统一社会信用代码 (ecp_username)</label>
                <input
                  id="cfg-ecp-user"
                  type="text"
                  value={ecpUsername}
                  onChange={(e) => setEcpUsername(e.target.value)}
                  placeholder="18 位统一社会信用代码"
                />
              </div>
              <div className="bvp-field">
                <label htmlFor="cfg-contact">结算联系人 (settlement.user_name)</label>
                <input
                  id="cfg-contact"
                  type="text"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                />
              </div>
              <div className="bvp-field">
                <label htmlFor="cfg-mobile">手机号 (settlement.mobile)</label>
                <input
                  id="cfg-mobile"
                  type="text"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                />
              </div>
              <div className="bvp-field">
                <label htmlFor="cfg-email">邮箱 (settlement.email)</label>
                <input
                  id="cfg-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="bvp-field">
                <label htmlFor="cfg-poll">轮询间隔秒数 (poll_interval_sec)</label>
                <input
                  id="cfg-poll"
                  type="number"
                  min={1}
                  max={300}
                  value={pollInterval}
                  onChange={(e) => setPollInterval(Number(e.target.value) || 10)}
                />
              </div>
            </div>
            <div className="bvp-field">
              <label htmlFor="cfg-addr">企业地址 (settlement.org_addr)</label>
              <input
                id="cfg-addr"
                type="text"
                value={orgAddr}
                onChange={(e) => setOrgAddr(e.target.value)}
              />
            </div>
            <button type="button" className="bvp-btn bvp-btn--primary" onClick={handleExportConfig}>
              导出 config.toml 配置模板
            </button>
          </section>
        </div>
      </div>
    </div>
  );
};
