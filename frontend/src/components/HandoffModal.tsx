import React, { useEffect, useRef } from 'react';
import { WorkbenchLoginForm, WorkbenchLogo } from '../pages/WorkbenchPage';
import type { HelperLoginResponse, SendBidTarget } from '../types/api';
import type { RecoveryLogin } from '../lib/workbenchRecovery';
import '../styles/handoff-modal.css';

export type HandoffModalMode = 'login_and_bid' | 'relogin_resume';

interface HandoffModalProps {
  mode: HandoffModalMode;
  target: SendBidTarget | null;
  workbenchUrl: string;
  reloginReason?: string;
  recovery?: RecoveryLogin;
  onLoginSuccess: (res: HelperLoginResponse) => void;
  onInstallBidbot: () => void;
  onClose: () => void;
}

export const HandoffModal: React.FC<HandoffModalProps> = ({
  mode,
  target,
  workbenchUrl,
  reloginReason,
  recovery,
  onLoginSuccess,
  onInstallBidbot,
  onClose,
}) => {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (!node.open) {
      node.showModal();
    }
    node.querySelector<HTMLInputElement>('input[name=account]')?.focus();
    return () => {
      if (node.open) node.close();
    };
  }, []);

  const isRelogin = mode === 'relogin_resume';
  const lot = [target?.lot_code, target?.lot_name].filter(Boolean).join(' ');
  const archiveCount = target?.archive_ids?.length || 0;

  return (
    <dialog
      ref={dialog}
      className="bvp-handoff bvp-wbl-page"
      aria-labelledby="handoff-heading"
      aria-describedby="handoff-guide"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="bvp-handoff-body">
        <div className="bvp-handoff-heading">
          <WorkbenchLogo />
          <h2 id="handoff-heading">
            {isRelogin && !recovery ? '会话已失效，请重新登录' : '登录弈举投标工作台'}
          </h2>
          <button className="bvp-handoff-close" type="button" aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <p id="handoff-guide">
          {isRelogin || recovery
            ? (reloginReason || '工作台登录态已失效，使用同一账号重新登录后将自动续传未完成的标书原包')
            : '登录成功后，助手将在后台把原始招标包直传工作站，同时免登打开工作台'}
        </p>

        {target && (
          <section className="bvp-workbench-info" aria-live="polite">
            <div className="bvp-handoff-project">
              <strong>{target.notice_title || target.project_code || lot || '当前投标项目'}</strong>
              <span className="bvp-workbench-badge">
                {archiveCount > 1 ? `已就绪 ${archiveCount} 个原包（合并送入 1 个写标项目）` : '原始招标包已就绪'}
              </span>
            </div>
            <div className="bvp-handoff-meta">
              {target.project_code && <span>编号：{target.project_code}</span>}
              {lot && <span>分标：{lot}</span>}
              {target.package_name && <span>标包：{target.package_name}</span>}
            </div>
          </section>
        )}

        <WorkbenchLoginForm
          recovery={recovery}
          initialWorkbenchUrl={recovery?.updatedOrigin || workbenchUrl}
          submitLabel={!target ? '重新登录' : isRelogin ? '重新登录并续传' : '登录并去投标'}
          onInstallBidbot={onInstallBidbot}
          onLoginSuccess={onLoginSuccess}
          renderActions={({ submitting, submitLabel, disabled }) => (
            <div className="bvp-handoff-actions">
              <button className="bvp-workbench-secondary" type="button" onClick={onClose}>取消</button>
              <button className="bvp-wbl-submit" type="submit" disabled={submitting || disabled}>
                {submitting ? '正在连接…' : submitLabel}
              </button>
            </div>
          )}
        />
        <p className="bvp-handoff-trust">密码仅由本机助手在企业内网认证，绝不上传公网或写入链接</p>
      </div>
    </dialog>
  );
};
