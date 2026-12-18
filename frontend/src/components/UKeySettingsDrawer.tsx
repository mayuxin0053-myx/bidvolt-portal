import React, { useEffect, useState } from 'react';
import {
  generateBidbotConfigTemplate,
  saveUKeyDaemonUrl,
} from '../api/ukey';
import { ProtoIcon } from './ProtoIcons';
import type {
  Enterprise,
  PortalConfig,
  PortalUser,
  UKeyProbeResult,
} from '../types/api';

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

type DrawerTab = 'account' | 'settlement' | 'runtime' | 'env';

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
  const [tab, setTab] = useState<DrawerTab>('env');
  const [daemonInput, setDaemonInput] = useState(ukeyDaemonUrl);
  const [ecpUsername, setEcpUsername] = useState(enterprise?.credit_code || '');
  const [entName, setEntName] = useState(enterprise?.name || '');
  const [contactName, setContactName] = useState(enterprise?.contact || '');
  const [mobile, setMobile] = useState(enterprise?.phone || '');
  const [email, setEmail] = useState(enterprise?.email || user?.email || '');
  const [orgAddr, setOrgAddr] = useState(enterprise?.address || '');
  const [pollSec, setPollSec] = useState(10);

  useEffect(() => {
    setDaemonInput(ukeyDaemonUrl);
  }, [ukeyDaemonUrl]);

  useEffect(() => {
    if (enterprise) {
      setEcpUsername((prev) => prev || enterprise.credit_code || '');
      setEntName((prev) => prev || enterprise.name || '');
      setContactName((prev) => prev || enterprise.contact || '');
      setMobile((prev) => prev || enterprise.phone || '');
      setEmail((prev) => prev || enterprise.email || '');
      setOrgAddr((prev) => prev || enterprise.address || '');
    }
  }, [enterprise]);

  const version = config?.latest_client?.version || '1.0.4';

  const handleSaveEndpoint = () => {
    const clean = daemonInput.trim() || 'http://127.0.0.1:58902/UTCDaemon/';
    saveUKeyDaemonUrl(clean);
    onChangeDaemonUrl(clean);
    onRecheck(clean);
    onNotify('已保存本机 UTCDaemon 地址并触发只读检测', 'success');
  };

  const handleDownloadConfigToml = () => {
    const toml = generateBidbotConfigTemplate({
      serverBaseUrl: window.location.origin,
      webUsername: user?.username || '',
      ecpUsername,
      enterpriseName: entName,
      userName: contactName,
      mobile,
      email,
      orgAddr,
      pollIntervalSec: pollSec,
    });
    const blob = new Blob([toml], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'config.toml';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onNotify('已导出 bidbot config.toml 模板（不含明文密码与 PIN）', 'success');
  };

  return (
    <div
      id="bv-ukey-drawer-overlay"
      className={`bv-ukey-drawer-overlay${open ? ' is-open' : ''}`}
      aria-hidden={!open}
      onClick={onClose}
    >
      <aside
        className="bv-ukey-drawer"
        id="bv-ukey-drawer"
        role="dialog"
        aria-label="ECP 与 UKey 下载设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bv-ukey-drawer-header">
          <div className="bv-ukey-drawer-title">
            <span className="bv-ukey-drawer-title-icon">
              <ProtoIcon name="key" size={18} />
            </span>
            <div>
              <h3>ECP 与 UKey 下载设置</h3>
              <p>按需拉取国网加密标书包时使用（弈举标书下载助手 v{version}）</p>
            </div>
          </div>
          <button
            type="button"
            className="bv-ukey-drawer-close"
            id="ukey-drawer-close-btn"
            title="关闭设置抽屉"
            onClick={onClose}
          >
            <ProtoIcon name="close" size={16} />
          </button>
        </div>

        <div className="bv-ukey-drawer-tabs" role="tablist">
          {(
            [
              ['env', '环境与 UKey 检测'],
              ['account', 'ECP 账号与安全边界'],
              ['settlement', '购标结算填表'],
              ['runtime', '助手配置导出'],
            ] as Array<[DrawerTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`bv-ukey-tab-btn${tab === key ? ' is-active' : ''}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="bv-ukey-drawer-body">
          {tab === 'env' && (
            <div className="bv-ukey-tab-pane is-active">
              <div className="bv-ukey-form-card">
                <div className="bv-ukey-form-card-title">
                  <span>本机 UTCDaemon 只读检测</span>
                  <code>GetCertList</code>
                </div>

                <div
                  className={`bv261-chk ${ukeyProbe?.ukeyDetected ? 'is-ok' : 'is-warn'}`}
                  style={{ marginBottom: 12 }}
                >
                  <div className="bv261-chk-main">
                    <span className="bv261-chk-lbl">
                      <ProtoIcon
                        name={ukeyProbe?.ukeyDetected ? 'checkCircle' : 'alert'}
                        size={14}
                      />
                      <span>
                        {probing
                          ? '正在向本机 UTCDaemon 发起 GetCertList 检测…'
                          : ukeyProbe?.message || '尚未执行本机 UKey 检测'}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="bv-ukey-field">
                  <label htmlFor="ukey-cfg-daemon-url">
                    <span>UTCDaemon 地址</span>
                    <code>127.0.0.1:58902</code>
                  </label>
                  <input
                    type="text"
                    id="ukey-cfg-daemon-url"
                    className="bv-ukey-input"
                    value={daemonInput}
                    onChange={(e) => setDaemonInput(e.target.value)}
                    placeholder="http://127.0.0.1:58902/UTCDaemon/"
                  />
                  <span className="bv-ukey-hint">
                    严格对齐 bidbot 源码中的优泰中间件地址，仅调用只读 GetCertList，绝不调用 ChkUKeyPin。
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={probing}
                    onClick={handleSaveEndpoint}
                  >
                    {probing ? '检测中…' : '保存地址并重新检测'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      const def = 'http://127.0.0.1:58902/UTCDaemon/';
                      setDaemonInput(def);
                      saveUKeyDaemonUrl(def);
                      onChangeDaemonUrl(def);
                      onRecheck(def);
                    }}
                  >
                    恢复默认端口
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'account' && (
            <div className="bv-ukey-tab-pane is-active">
              <div className="bv-ukey-form-card">
                <div className="bv-ukey-form-card-title">
                  <span>国网 ECP 2.0 企业身份</span>
                  <code>[account]</code>
                </div>
                <div className="bv-ukey-field">
                  <label htmlFor="ukey-cfg-ecp-username">
                    <span>统一社会信用代码 / 组织机构代码</span>
                    <code>ecp_username</code>
                  </label>
                  <input
                    type="text"
                    id="ukey-cfg-ecp-username"
                    className="bv-ukey-input"
                    maxLength={24}
                    value={ecpUsername}
                    onChange={(e) => setEcpUsername(e.target.value)}
                    placeholder="18位统一社会信用代码或组织机构代码"
                  />
                  <span className="bv-ukey-hint">
                    仅用于生成本地 bidbot 配置文件模板，不会上传至云端。
                  </span>
                </div>
                <div className="bv-ukey-sec-note">
                  <ProtoIcon name="shieldCheck" size={16} />
                  <span>
                    安全红线：本网站<strong>绝不收集、传输或存储</strong>国网 ECP 密码与 UKey PIN 码。
                    请在办公电脑安装启动 <code>bidbot</code> 桌面助手后，在本地客户端界面安全填写口令。
                  </span>
                </div>
              </div>
            </div>
          )}

          {tab === 'settlement' && (
            <div className="bv-ukey-tab-pane is-active">
              <div className="bv-ukey-form-card">
                <div className="bv-ukey-form-card-title">
                  <span>购标 / 下载结算自动填表素材</span>
                  <code>[settlement]</code>
                </div>
                <div className="bv-ukey-field">
                  <label htmlFor="ukey-cfg-ent-name">
                    <span>企业名称</span>
                    <code>enterprise_name</code>
                  </label>
                  <input
                    type="text"
                    id="ukey-cfg-ent-name"
                    className="bv-ukey-input"
                    value={entName}
                    onChange={(e) => setEntName(e.target.value)}
                    placeholder="企业法定全称"
                  />
                </div>
                <div className="bv-ukey-field-row">
                  <div className="bv-ukey-field">
                    <label htmlFor="ukey-cfg-user-name">
                      <span>结算联系人</span>
                      <code>user_name</code>
                    </label>
                    <input
                      type="text"
                      id="ukey-cfg-user-name"
                      className="bv-ukey-input"
                      value={contactName}
                      onChange={(e) => setContactName(e.target.value)}
                      placeholder="联系人姓名"
                    />
                  </div>
                  <div className="bv-ukey-field">
                    <label htmlFor="ukey-cfg-mobile">
                      <span>手机号码</span>
                      <code>mobile</code>
                    </label>
                    <input
                      type="text"
                      id="ukey-cfg-mobile"
                      className="bv-ukey-input"
                      value={mobile}
                      onChange={(e) => setMobile(e.target.value)}
                      placeholder="11位手机号"
                    />
                  </div>
                </div>
                <div className="bv-ukey-field">
                  <label htmlFor="ukey-cfg-email">
                    <span>电子邮箱</span>
                    <code>email</code>
                  </label>
                  <input
                    type="email"
                    id="ukey-cfg-email"
                    className="bv-ukey-input"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="接收购标回执邮箱"
                  />
                </div>
                <div className="bv-ukey-field">
                  <label htmlFor="ukey-cfg-org-addr">
                    <span>单位通信地址</span>
                    <code>org_addr</code>
                  </label>
                  <input
                    type="text"
                    id="ukey-cfg-org-addr"
                    className="bv-ukey-input"
                    value={orgAddr}
                    onChange={(e) => setOrgAddr(e.target.value)}
                    placeholder="省市区街道门牌地址"
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'runtime' && (
            <div className="bv-ukey-tab-pane is-active">
              <div className="bv-ukey-form-card">
                <div className="bv-ukey-form-card-title">
                  <span>导出 bidbot 桌面助手配置模板</span>
                  <code>config.toml</code>
                </div>
                <div className="bv-ukey-field">
                  <label htmlFor="ukey-cfg-poll">
                    <span>轮询间隔（秒）</span>
                    <code>poll_interval_sec</code>
                  </label>
                  <input
                    type="number"
                    id="ukey-cfg-poll"
                    className="bv-ukey-input"
                    min={3}
                    max={120}
                    value={pollSec}
                    onChange={(e) => setPollSec(Number(e.target.value) || 10)}
                  />
                </div>
                <p className="bv-ukey-hint" style={{ marginBottom: 12 }}>
                  导出的 <code>config.toml</code> 自动填入当前站点地址与结算信息，密码与 PIN 字段留空，放入
                  <code>ukey-client/</code> 目录即可启动桌面助手。
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleDownloadConfigToml}
                >
                  <ProtoIcon name="download" size={14} />
                  <span>导出 bidbot config.toml 模板</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="bv-ukey-drawer-footer">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleDownloadConfigToml}
          >
            导出 config.toml
          </button>
          <div className="bv-ukey-drawer-footer-right">
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
              关闭
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSaveEndpoint}>
              保存并检测
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
