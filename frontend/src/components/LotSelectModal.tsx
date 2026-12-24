import React, { useEffect, useRef, useState } from 'react';
import { lotKey, packageCount } from '../lib/lotSelection';
import type { DownloadLot } from '../types/api';
import { ProtoIcon } from './ProtoIcons';
import type { UKeyDownloadTarget } from './UKeyDownloadModal';
import '../styles/lot-select-modal.css';

export interface LotSelection {
  notice: UKeyDownloadTarget;
  intent: 'download' | 'bid';
  lots: DownloadLot[] | null;
  failed?: boolean;
}

interface Props extends LotSelection {
  onClose: () => void;
  onRetry: () => void;
  onConfirm: (selected: DownloadLot[]) => void;
}

export function LotSelectModal({ notice, intent, lots, failed, onClose, onRetry, onConfirm }: Props) {
  // 记录被取消的项，异步加载完成后自然全选。
  const [excluded, setExcluded] = useState(new Set<string>());
  const selectAll = useRef<HTMLInputElement>(null);
  const selected = (lots || []).filter(lot => !excluded.has(lotKey(lot)));
  const bid = intent === 'bid';

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = !!selected.length && !!excluded.size;
  }, [selected.length, excluded.size]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [onClose]);

  return (
    <div className="lot-select-overlay" onClick={onClose}>
      <section className="lot-select-dialog" role="dialog" aria-modal="true" aria-labelledby="lot-select-title"
        onClick={event => event.stopPropagation()}>
        <header>
          <h3 id="lot-select-title">选择分标</h3>
          <button type="button" aria-label="关闭" autoFocus onClick={onClose}><ProtoIcon name="close" size={18} /></button>
        </header>
        <div className="lot-select-project">
          <strong>{notice.project_name}</strong>
          <span>项目编号 {notice.project_code}</span>
        </div>
        {failed ? (
          <div className="lot-select-status" role="alert">
            分标清单加载失败，请检查网络后重试。
            <button type="button" onClick={onRetry}>重试</button>
          </div>
        ) : !lots ? (
          <div className="lot-select-status" role="status">正在加载分标清单…</div>
        ) : (
          <>
            <div className="lot-select-tools">
              <strong>{bid ? '选择要合并送标的分标' : '选择要下载的分标'}</strong>
              <label>
                <input type="checkbox" ref={selectAll} checked={!excluded.size}
                  onChange={event => setExcluded(new Set(event.target.checked ? [] : lots.map(lotKey)))} />
                {excluded.size ? '全选' : '取消全选'}
              </label>
            </div>
            <div className="lot-select-list">
              {lots.map(lot => {
                const key = lotKey(lot);
                const names = lot.packages || [];
                return (
                  <label className="lot-select-item" key={key}>
                    <input type="checkbox" checked={!excluded.has(key)} onChange={event => {
                      const next = new Set(excluded);
                      if (event.target.checked) next.delete(key);
                      else next.add(key);
                      setExcluded(next);
                    }} />
                    <span>
                      <strong>{lot.lot_code} {lot.lot_name}</strong>
                      {!!names.length && <small title={names.join('、')}>
                        {names.slice(0, 8).join('、')}{names.length > 8 && '…'}
                      </small>}
                    </span>
                    <span>{packageCount([lot])} 个包</span>
                  </label>
                );
              })}
            </div>
            <footer>
              <span role="status">已选 {selected.length} / {lots.length} 个分标，共 {packageCount(selected)} 个包</span>
              <button type="button" disabled={!selected.length} onClick={() => onConfirm(selected)}>
                {bid ? '确认去投标' : '下一步'}
              </button>
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
