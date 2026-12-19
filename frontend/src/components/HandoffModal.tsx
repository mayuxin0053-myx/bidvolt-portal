import React, { useEffect, useRef } from 'react';
import { WorkbenchLoginForm, WorkbenchLogo } from '../pages/WorkbenchPage';
import type { Handoff, WorkbenchSession } from '../lib/workbenchSession';
import '../styles/handoff-modal.css';

interface HandoffModalProps {
  handoff: Handoff | 'loading';
  workbenchUrl: string;
  onLogin: (session: WorkbenchSession, handoff: Handoff) => void;
  onGoDownloadFirst: (noticeId: number) => void;
  onClose: () => void;
}

export const HandoffModal: React.FC<HandoffModalProps> = ({
  handoff,
  workbenchUrl,
  onLogin,
  onGoDownloadFirst,
  onClose,
}) => {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector<HTMLInputElement>('input[name=account]')?.focus();
    return () => node.close();
  }, []);

  const project = handoff === 'loading' ? null : handoff;
  const lot = [project?.lot_code, project?.lot_name].filter(Boolean).join(' ');
  const noticeId = project?.notice_id;

  return (
    <dialog
      ref={dialog}
      className="bvp-handoff bvp-wbl-page"
      aria-labelledby="handoff-heading"
      aria-describedby="handoff-guide"
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="bvp-handoff-body">
        <div className="bvp-handoff-heading">
          <WorkbenchLogo />
          <h2 id="handoff-heading">登录弈举投标工作台</h2>
          <button className="bvp-handoff-close" type="button" aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <p id="handoff-guide">请先登录企业内网投标工作台，登录成功后将自动携带本项目进入编审</p>

        <section className="bvp-workbench-info" aria-live="polite">
          {project ? (
            <>
              <div className="bvp-handoff-project">
                <strong>{project.project_name || project.project_code || lot || '当前投标项目'}</strong>
                <span className="bvp-workbench-badge" data-pending={!project.download_ready || undefined}>
                  {project.download_ready ? '招标文件已就绪' : '尚未下载招标文件'}
                </span>
              </div>
              <div className="bvp-handoff-meta">
                {project.project_code && <span>编号：{project.project_code}</span>}
                {lot && <span>分标：{lot}</span>}
                {project.package_name && <span>标包：{project.package_name}</span>}
              </div>
              {!project.download_ready && noticeId && (
                <div className="bvp-handoff-download">
                  可先下载文件，也可直接进入工作台。
                  <button type="button" onClick={() => {
                    onClose();
                    onGoDownloadFirst(noticeId);
                  }}>先去下载招标文件</button>
                </div>
              )}
            </>
          ) : '正在核验公告分标与下载解压状态…'}
        </section>

        <WorkbenchLoginForm workbenchUrl={workbenchUrl} onLogin={(session) => {
          if (project) onLogin(session, project);
        }}>
          <div className="bvp-handoff-actions">
            <button className="bvp-workbench-secondary" type="button" onClick={onClose}>取消</button>
            <button className="bvp-wbl-submit" type="submit" disabled={!project}>登录并前往工作台</button>
          </div>
        </WorkbenchLoginForm>
        <p className="bvp-handoff-trust">密码仅在企业内网认证，不会上传至公网或写入链接</p>
      </div>
    </dialog>
  );
};
