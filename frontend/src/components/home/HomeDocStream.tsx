const titles = ['商务投标分册', '技术规范响应', '★零废标核验', '成套投标文件'];

function SheetContents({ index }: { index: number }) {
  return (
    <svg viewBox="0 0 100 112" fill="none" stroke="currentColor" strokeWidth=".85">
      {index === 1 ? (
        <path d="M2 6H98V72H2Z M2 22H98 M2 39H98 M2 55H98 M32 6V72 M71 6V72 M4 84H93 M4 91H75" />
      ) : (
        <path strokeWidth="1.6" d="M2 9H24 M31 9H92 M2 20H63 M71 20H95 M2 31H22 M31 31H83 M2 42H71 M2 53H43 M50 53H93 M2 64H87" />
      )}
      {index === 0 && (
        <path stroke="#42726d" d="M3 93Q24 51 15 89T30 80Q26 94 37 85T49 89L56 86 M4 100H34 M4 104H24" />
      )}
      {(index === 0 || index === 2) && (
        <g transform="translate(77 89)">
          <circle r="19" /><circle r="16" /><circle r="13" strokeDasharray="1 1.7" />
          <path d="M0 -9L2 -3L9 -3L4 1L6 8L0 4L-6 8L-4 1L-9 -3L-2 -3Z" />
        </g>
      )}
      {index < 2 && (index === 0 ? [32, 96] : [15]).map(y => (
        <g key={y} transform={'translate(' + (index ? 84 : 65) + ' ' + y + ')'}>
          <circle r="9" fill="#26b77a" stroke="white" />
          <path d="M-4 0L-1 3L5 -4" strokeWidth="1.8" stroke="white" strokeLinecap="round" />
        </g>
      ))}
      {index === 3 && <text x="97" y="103" textAnchor="end" fill="#345956" stroke="none" fontSize="8" fontFamily="monospace">NO. 01 / 04</text>}
    </svg>
  );
}

export function HomeDocStream({ inactive, onOpenProduct }: { inactive: boolean; onOpenProduct: () => void }) {
  return (
    <div className="bvp-hv2-right-wing" inert={inactive}>
      <svg className="bvp-hv2-beam" viewBox="0 0 200 110" preserveAspectRatio="none" aria-hidden="true">
        {[9, 29, 55, 76, 100].map((y, i) => (
          <g key={y} fill="none">
            <path id={'hv2-ray-' + i} d={'M0 ' + (34 + i * 9) + ' C145 ' + (34 + i * 9) + ' 112 ' + y + ' 200 ' + y}
              style={{ stroke: 'var(--hv2-ray-stroke, rgba(152, 249, 238, .32))' }} />
            <use href={'#hv2-ray-' + i} className="bvp-hv2-pulse" style={{ animationDelay: -i * 0.85 + 's' }} />
          </g>
        ))}
      </svg>
      <button className="bvp-hv2-docs" type="button" aria-label="了解弈举投标工作站产品" onClick={onOpenProduct}>
        {titles.map((title, i) => (
          <span key={title} className="bvp-hv2-paper" aria-hidden="true"
            style={{ left: i * 19 + '%', bottom: i * 12.5 + '%', zIndex: 4 - i, animationDelay: i * 0.65 + 's' }}>
            <strong>{title}</strong>
            <SheetContents index={i} />
          </span>
        ))}
      </button>
    </div>
  );
}
