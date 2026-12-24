import { memo } from 'react';
import type { NoticeSummary, PortalRoute } from '../../types/api';

interface Props {
  notices: NoticeSummary[];
  total: number;
  loading: boolean;
  inactive: boolean;
  onNavigate: (route: PortalRoute, params?: { q?: string; noticeId?: number }) => void;
}

const suggestions = [
  { label: '482613 国网信通招标', keyword: '482613' },
  { label: '输变电变电设备', keyword: '输变电' },
  { label: '江苏配网物资', keyword: '配网' },
];

function compactTitle(notice: NoticeSummary) {
  const code = notice.project_code?.trim() || '';
  const prefix = code.length <= 10 ? code : '';
  const name = (notice.project_name || '')
    .replace(/国家电网有限公司|国家电网/g, '国网')
    .replace(/20\d{2}年|第[一二三四五六七八九十百零\d]+(批|次)/g, '')
    .replace(/(公开)?(招标采购|竞争性谈判采购|询价采购|采购项目|招标项目|项目|采购)|省电力有限公司|招标公告/g, '')
    .replace(/[（）()\s·—-]+/g, '');
  return [prefix, (name || notice.purchase_type || '国网招标').slice(0, prefix ? 8 : 11)]
    .filter(Boolean).join(' ');
}

// Stable points on the visible hemisphere, generated just once, even while typing.
function makeStars() {
  let seed = 482613;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: 320 }, (_, i) => {
    const angle = random() * Math.PI * 2;
    const r = 244 * Math.sqrt(1 - random() ** 2);
    return <circle key={i} cx={250 + r * Math.cos(angle)} cy={250 + r * Math.sin(angle)}
      r={0.8 + random() * 0.8} opacity={0.2 + random() * 0.47} />;
  });
}

const stars = makeStars();
const tracks = [
  'M65 71 C208 62 209 191 455 191',
  'M116 148 C258 125 261 199 455 199',
  'M48 214 C174 177 246 207 455 207',
  'M100 284 C243 311 249 215 455 215',
  'M53 330 C220 363 203 223 455 223',
];

const Globe = memo(function Globe() {
  return (
    <svg className="bvp-hv2-globe" viewBox="0 0 500 500" aria-hidden="true">
      <defs>
        <radialGradient id="hv2-sphere" cx="44%" cy="55%" r="56%">
          <stop style={{ stopColor: 'var(--hv2-sphere-0, #030c0e)', stopOpacity: 'var(--hv2-sphere-op-0, 1)' } as React.CSSProperties} />
          <stop offset=".75" style={{ stopColor: 'var(--hv2-sphere-1, #103334)', stopOpacity: 'var(--hv2-sphere-op-1, .5)' } as React.CSSProperties} />
          <stop offset=".96" style={{ stopColor: 'var(--hv2-sphere-2, #357272)', stopOpacity: 'var(--hv2-sphere-op-2, .32)' } as React.CSSProperties} />
          <stop offset="1" style={{ stopColor: 'var(--hv2-sphere-3, #8eded9)', stopOpacity: 'var(--hv2-sphere-op-3, .27)' } as React.CSSProperties} />
        </radialGradient>
        <pattern id="hv2-land" width="3.6" height="3.6" patternUnits="userSpaceOnUse">
          <circle cx="1.8" cy="1.8" r=".98" style={{ fill: 'var(--hv2-globe-land-dot, #7bcac4)', opacity: 'var(--hv2-globe-land-op, .65)' } as React.CSSProperties} />
        </pattern>
        <clipPath id="hv2-disc"><circle cx="250" cy="250" r="245" /></clipPath>
      </defs>
      <circle cx="250" cy="250" r="245" fill="url(#hv2-sphere)" style={{ stroke: 'var(--hv2-globe-rim, rgba(116, 229, 220, .26))' }} />
      <g clipPath="url(#hv2-disc)">
        <g fill="none" style={{ stroke: 'var(--hv2-globe-grid, rgba(103, 232, 209, .14))' }} strokeWidth=".9" transform="rotate(-15 250 250)">
          {[48, 95, 138, 177, 207, 229, 241].map(r => (
            <ellipse key={r} cx="250" cy="250" rx={r} ry="245" />
          ))}
          {[-2, -1, 0, 1, 2, 3].map(n => (
            <path key={n} d={'M0 ' + (225 + n * 68) + ' q250 ' + (56 - n * 12) + ' 500 0'} />
          ))}
        </g>
        {/* Dotted Asia–Pacific silhouette */}
        <g fill="url(#hv2-land)" style={{ stroke: 'var(--hv2-globe-land-stroke, rgba(138, 207, 201, .36))' }} strokeWidth=".65">
          <path d="M74 85L161 18 236 30 260 45 286 41 330 68 347 64 374 81 400 79 417 98 395 102 409 118 390 134 385 119 366 121 351 141 360 147 346 166 326 172 334 190 327 196 315 179 305 191 292 188 311 209 316 232 302 249 282 255 276 267 257 265 269 286 260 301 253 310 240 304 229 284 238 308 248 329 238 327 218 291 212 274 198 263 175 274 162 299 151 302 133 265 121 249 109 248 95 227 58 197Z" />
          <path d="M382 157L375 178 362 191 348 194 344 201 362 200 380 185 387 167ZM324 239L319 252 324 257 329 242ZM326 272L316 276 326 292 332 290 341 313 349 309 343 287ZM279 318L304 307 315 322 295 341 278 336ZM227 332L268 351 309 357 299 364 251 355ZM341 334L380 336 400 353 377 356ZM329 380L362 366 370 376 383 363 413 398 398 432 365 436 350 423 310 427 301 406Z" />
        </g>
        <g style={{ fill: 'var(--hv2-globe-star, #81f4df)' }}>{stars}</g>
      </g>
      <g fill="none" style={{ stroke: 'var(--hv2-globe-orbit, #86eddf)' }} strokeWidth="1">
        <ellipse cx="250" cy="250" rx="276" ry="67" transform="rotate(-37 250 250)" opacity=".38" />
        <ellipse cx="250" cy="250" rx="289" ry="83" transform="rotate(12 250 250)" opacity=".23" />
      </g>
      {[[246, 91], [289, 175], [245, 219], [334, 247], [236, 296], [414, 365]].map(([x, y], i) => (
        <circle key={i} className="bvp-hv2-beacon" cx={x} cy={y} r="2.8" style={{ fill: 'var(--hv2-globe-beacon, #adfff0)', animationDelay: -i * 0.6 + 's' }} />
      ))}
    </svg>
  );
});

export function HomeGlobeStream({ notices, total, loading, onNavigate, inactive }: Props) {
  return (
    <div className="bvp-hv2-left-wing" inert={inactive}>
      <Globe />
      <svg className="bvp-hv2-tracks" viewBox="0 0 455 400" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="hv2-in">
            <stop style={{ stopColor: 'var(--hv2-track-start, #67e8d1)', stopOpacity: 'var(--hv2-track-op-start, .12)' } as React.CSSProperties} />
            <stop offset="1" style={{ stopColor: 'var(--hv2-track-end, #92ffed)', stopOpacity: 'var(--hv2-track-op-end, .63)' } as React.CSSProperties} />
          </linearGradient>
        </defs>
        {tracks.map((d, i) => (
          <g key={d} fill="none">
            <path d={d} stroke="url(#hv2-in)" />
            <path d={d} className="bvp-hv2-pulse"
              style={{ animationDuration: 3.2 + i * 0.3 + 's', animationDelay: -i * 1.3 + 's' }} />
          </g>
        ))}
      </svg>
      <div className="bvp-hv2-notices" aria-busy={loading}>
        {suggestions.map(({ label, keyword }, i) => {
          const item = notices[i];
          return (
            <button key={keyword} type="button" className="bvp-hv2-pill"
              title={item?.project_name || '搜索' + keyword} disabled={loading}
              onClick={() => item ? onNavigate('notice_detail', { noticeId: item.notice_id })
                : onNavigate('notices', { q: keyword })}>
              <span>{loading ? '正在加载标讯…' : item ? compactTitle(item) : label}</span>
            </button>
          );
        })}
        <button type="button" className="bvp-hv2-all" onClick={() => onNavigate('notices')}>
          查看全部标讯{total > 0 && '（' + total + '）'} →
        </button>
      </div>
    </div>
  );
}
