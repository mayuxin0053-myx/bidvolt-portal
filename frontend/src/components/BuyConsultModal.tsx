import React, { useState } from 'react';

interface BuyConsultModalProps {
  open: boolean;
  model: 'both' | 'mini' | 'pro';
  onClose: () => void;
  onNotify: (msg: string, type?: 'success' | 'info') => void;
}

export const BuyConsultModal: React.FC<BuyConsultModalProps> = ({
  open,
  model,
  onClose,
  onNotify,
}) => {
  const [selected, setSelected] = useState<'both' | 'mini' | 'pro'>(model);

  if (!open) return null;

  const copyHotline = async () => {
    try {
      await navigator.clipboard.writeText('15312065105');
      onNotify('服务热线 15312065105 已复制', 'success');
    } catch {
      onNotify('请手动拨打服务热线：15312065105', 'info');
    }
  };

  return (
    <div className="bvp-modal-overlay" role="dialog" aria-modal="true" aria-label="预约部署与选购咨询">
      <div className="bvp-modal bvp-modal--sm">
        <div className="bvp-modal-head">
          <div className="bvp-modal-title-group">
            <img src="/assets/brand-logo.png" alt="" className="bvp-modal-logo" />
            <div>
              <h3>选购弈举投标工作站 / 预约部署</h3>
              <p>软硬一体企业内网私有化部署，专属顾问一对一演示</p>
            </div>
          </div>
          <button type="button" className="bvp-modal-close" onClick={onClose} aria-label="关闭">
            &times;
          </button>
        </div>

        <div className="bvp-modal-body">
          <div className="bvp-pill-switch">
            {[
              ['both', '对比选型'],
              ['mini', 'Mini 版（小型团队）'],
              ['pro', 'Pro 版（中大型团队）'],
            ].map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={selected === k ? 'is-active' : ''}
                onClick={() => setSelected(k as 'both' | 'mini' | 'pro')}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="bvp-consult-card">
            <img src="/assets/supportQr.png" alt="官方微信客服二维码" className="bvp-qr-img" />
            <div>
              <strong>微信扫码联系专属顾问</strong>
              <p>工作日 09:00–18:30 响应，支持现场/远程部署方案评估与报价。</p>
              <div className="bvp-hotline-row">
                <a href="tel:15312065105">15312065105</a>
                <button type="button" className="bvp-link-btn" onClick={copyHotline}>
                  复制号码
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="bvp-modal-foot">
          <span className="bvp-tiny">注：当前为直连热线与微信顾问咨询入口，未提交表单至后端。</span>
          <button type="button" className="bvp-btn bvp-btn--primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
};
