import React, { useEffect, useMemo, useState } from 'react';

/**
 * Generates an analytical 2D circular-meniscus Signed-Distance-Field (sdRoundBox) displacement map
 * ported directly from bilalgursen/liquid-glass (Glisse / moerat tabProfile optics: 1 - sqrt(t * (2 - t))).
 * - Center plateau = rgb(128, 128, 128) -> ZERO distortion (razor-sharp legibility)
 * - Outer circular meniscus bevel (bezelPx) = vertical tangent slope right at the glass lip,
 *   physically bending background rays around the rounded capsule edge like colorless liquid crystal.
 */
function buildCapsuleDisplacementDataUrl(
  logicalW: number,
  logicalH: number,
  radiusPx: number,
  bezelPx: number,
  normalizeForObjectBBox = false,
  domeStrength = 0,
): string {
  if (typeof document === 'undefined') return '';
  const scale = 0.5;
  const w = Math.max(32, Math.round(logicalW * scale));
  const h = Math.max(16, Math.round(logicalH * scale));
  const r = Math.min(w / 2, h / 2, radiusPx * scale);
  const bezel = Math.max(3, Math.min(Math.min(w, h) * 0.48, bezelPx * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(w, h);
  const data = img.data;
  const hx = w * 0.5;
  const hy = h * 0.5;
  const bx = Math.max(0, hx - r);
  const by = Math.max(0, hy - r);
  const aspectX = normalizeForObjectBBox ? Math.min(1, logicalH / Math.max(1, logicalW)) : 1;

  let ptr = 0;
  for (let py = 0; py < h; py++) {
    const y = py + 0.5 - hy;
    const ay = Math.abs(y);
    const sy = y < 0 ? -1 : 1;
    const wy = ay - by;

    for (let px = 0; px < w; px++) {
      const x = px + 0.5 - hx;
      const ax = Math.abs(x);
      const sx = x < 0 ? -1 : 1;
      const wx = ax - bx;

      let sd: number;
      let nx = 0;
      let ny = 0;

      if (wx > 0 && wy > 0) {
        const len = Math.hypot(wx, wy) || 1;
        sd = len - r;
        nx = (sx * wx) / len;
        ny = (sy * wy) / len;
      } else if (wx > wy) {
        sd = wx - r;
        nx = sx;
        ny = 0;
      } else {
        sd = wy - r;
        nx = 0;
        ny = sy;
      }

      const inward = -sd;
      let red = 128;
      let green = 128;

      if (inward > -1.4 && (inward < bezel || domeStrength > 0)) {
        let dx = 0;
        let dy = 0;
        if (inward < bezel) {
          const t = Math.min(1, Math.max(0, inward / bezel));
          // Circular meniscus cross-section (1 - sqrt(t * (2 - t))): infinite tangent slope at outer glass lip
          const mag = 1 - Math.sqrt(t * (2 - t));
          dx -= nx * mag * aspectX;
          dy -= ny * mag;
        }
        if (domeStrength > 0 && inward > 0) {
          // 3D convex water-droplet magnifying dome inside traveling interactive glass lenses
          dx -= (x / Math.max(1, hx)) * domeStrength * aspectX;
          dy -= (y / Math.max(1, hy)) * domeStrength;
        }
        red = Math.max(1, Math.min(254, Math.round(128 + 126 * Math.max(-1, Math.min(1, dx)))));
        green = Math.max(1, Math.min(254, Math.round(128 + 126 * Math.max(-1, Math.min(1, dy)))));
      }

      data[ptr] = red;
      data[ptr + 1] = green;
      data[ptr + 2] = 128;
      data[ptr + 3] = 255;
      ptr += 4;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

interface MeasuredBox {
  w: number;
  h: number;
  radius: number;
}

export const LiquidGlassFilterDefs: React.FC<{ activeRoute?: string }> = ({ activeRoute }) => {
  const [navBox, setNavBox] = useState<MeasuredBox>({ w: 1380, h: 58, radius: 29 });
  const [dockBox, setDockBox] = useState<MeasuredBox>({ w: 676, h: 56, radius: 28 });

  useEffect(() => {
    const ua = navigator.userAgent;
    const isChromium =
      Boolean((window as Window & { chrome?: unknown }).chrome)
      || (/Chrome|Chromium|Edg\//.test(ua) && !/Safari\//.test(ua.replace(/Chrome\/\S+\s*/, '')));
    const isBlink = isChromium || 'chrome' in window;
    if (isBlink) {
      document.documentElement.dataset.lgRefract = 'true';
    } else {
      delete document.documentElement.dataset.lgRefract;
    }
    return () => {
      delete document.documentElement.dataset.lgRefract;
    };
  }, []);

  useEffect(() => {
    let raf = 0;
    const syncSizes = () => {
      raf = 0;
      const navEl = document.getElementById('copilot-nav-container');
      if (navEl) {
        const rect = navEl.getBoundingClientRect();
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        if (w > 40 && h > 24) {
          const r = h > 68 ? 22 : Math.round(h / 2);
          setNavBox((prev) => (Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 1 ? { w, h, radius: r } : prev));
        }
      }
      const dockEl = document.querySelector<HTMLElement>('.bvp-hv2-dock');
      if (dockEl) {
        const rect = dockEl.getBoundingClientRect();
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        if (w > 40 && h > 24) {
          const r = h > 72 ? 20 : Math.round(h / 2);
          setDockBox((prev) => (Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 1 ? { w, h, radius: r } : prev));
        }
      }
    };

    const scheduleSync = () => {
      if (!raf) raf = window.requestAnimationFrame(syncSizes);
    };

    syncSizes();
    const ro = new ResizeObserver(scheduleSync);
    const navEl = document.getElementById('copilot-nav-container');
    const dockEl = document.querySelector<HTMLElement>('.bvp-hv2-dock');
    if (navEl) ro.observe(navEl);
    if (dockEl) ro.observe(dockEl);
    window.addEventListener('resize', scheduleSync, { passive: true });

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', scheduleSync);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [activeRoute]);

  const navMapUrl = useMemo(
    () => buildCapsuleDisplacementDataUrl(navBox.w, navBox.h, navBox.radius, 22, false, 0.045),
    [navBox.w, navBox.h, navBox.radius],
  );

  const dockMapUrl = useMemo(
    () => buildCapsuleDisplacementDataUrl(dockBox.w, dockBox.h, dockBox.radius, 21, false, 0.05),
    [dockBox.w, dockBox.h, dockBox.radius],
  );

  const pillMapUrl = useMemo(
    () => buildCapsuleDisplacementDataUrl(210, 40, 20, 16, true, 0.08),
    [],
  );

  const clearLensMapUrl = useMemo(
    () => buildCapsuleDisplacementDataUrl(124, 42, 21, 21, true, 0.22),
    [],
  );

  return (
    <svg
      aria-hidden="true"
      width="1"
      height="1"
      style={{
        position: 'fixed',
        top: -9999,
        left: -9999,
        width: 1,
        height: 1,
        opacity: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    >
      <defs>
        {/* 1. Floating Navbar Circular-Meniscus Lens (crisp 5.5px frostBlur + subtle 0.16 dispersion, matching bilalgursen/liquid-glass) */}
        {navMapUrl && (
          <filter
            id="bvp-lg-nav-refract"
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            x={-24}
            y={-24}
            width={navBox.w + 48}
            height={navBox.h + 48}
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="3.8" edgeMode="duplicate" result="blurredBg" />
            <feImage
              href={navMapUrl}
              x="0"
              y="0"
              width={navBox.w}
              height={navBox.h}
              preserveAspectRatio="none"
              result="navLens"
            />
            <feDisplacementMap in="blurredBg" in2="navLens" scale="41" xChannelSelector="R" yChannelSelector="G" result="rDisp" />
            <feColorMatrix in="rDisp" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="rCh" />

            <feDisplacementMap in="blurredBg" in2="navLens" scale="34" xChannelSelector="R" yChannelSelector="G" result="gDisp" />
            <feColorMatrix in="gDisp" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="gCh" />

            <feDisplacementMap in="blurredBg" in2="navLens" scale="27" xChannelSelector="R" yChannelSelector="G" result="bDisp" />
            <feColorMatrix in="bDisp" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="bCh" />

            <feBlend in="rCh" in2="gCh" mode="screen" result="rgCh" />
            <feBlend in="rgCh" in2="bCh" mode="screen" />
          </filter>
        )}

        {/* 2. Homepage Search Dock Circular-Meniscus Lens */}
        {dockMapUrl && (
          <filter
            id="bvp-lg-dock-refract"
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            x={-22}
            y={-22}
            width={dockBox.w + 44}
            height={dockBox.h + 44}
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="3.6" edgeMode="duplicate" result="blurredDockBg" />
            <feImage
              href={dockMapUrl}
              x="0"
              y="0"
              width={dockBox.w}
              height={dockBox.h}
              preserveAspectRatio="none"
              result="dockLens"
            />
            <feDisplacementMap in="blurredDockBg" in2="dockLens" scale="38" xChannelSelector="R" yChannelSelector="G" result="drDisp" />
            <feColorMatrix in="drDisp" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="drCh" />

            <feDisplacementMap in="blurredDockBg" in2="dockLens" scale="31" xChannelSelector="R" yChannelSelector="G" result="dgDisp" />
            <feColorMatrix in="dgDisp" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="dgCh" />

            <feDisplacementMap in="blurredDockBg" in2="dockLens" scale="24" xChannelSelector="R" yChannelSelector="G" result="dbDisp" />
            <feColorMatrix in="dbDisp" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="dbCh" />

            <feBlend in="drCh" in2="dgCh" mode="screen" result="drgCh" />
            <feBlend in="drgCh" in2="dbCh" mode="screen" />
          </filter>
        )}

        {/* 3. Medium Capsules, Notice Pills & Segmented Troughs */}
        {pillMapUrl && (
          <filter
            id="bvp-lg-pill-refract"
            filterUnits="objectBoundingBox"
            primitiveUnits="objectBoundingBox"
            x="-15%"
            y="-30%"
            width="130%"
            height="160%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="0.018 0.085" edgeMode="duplicate" result="pillBlur" />
            <feImage
              href={pillMapUrl}
              x="0"
              y="0"
              width="1"
              height="1"
              preserveAspectRatio="none"
              result="pillLens"
            />
            <feDisplacementMap in="pillBlur" in2="pillLens" scale="0.074" xChannelSelector="R" yChannelSelector="G" result="prDisp" />
            <feColorMatrix in="prDisp" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="prCh" />

            <feDisplacementMap in="pillBlur" in2="pillLens" scale="0.062" xChannelSelector="R" yChannelSelector="G" result="pgDisp" />
            <feColorMatrix in="pgDisp" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="pgCh" />

            <feDisplacementMap in="pillBlur" in2="pillLens" scale="0.050" xChannelSelector="R" yChannelSelector="G" result="pbDisp" />
            <feColorMatrix in="pbDisp" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="pbCh" />

            <feBlend in="prCh" in2="pgCh" mode="screen" result="prgCh" />
            <feBlend in="prgCh" in2="pbCh" mode="screen" />
          </filter>
        )}

        {/* 4. Crystal-Clear Traveling / Pressed Magnifying Water-Droplet Lens (bilalgursen/liquid-glass GlassLens) */}
        {clearLensMapUrl && (
          <filter
            id="bvp-lg-lens-refract"
            filterUnits="objectBoundingBox"
            primitiveUnits="objectBoundingBox"
            x="-18%"
            y="-36%"
            width="136%"
            height="172%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="0.0025 0.011" edgeMode="duplicate" result="lensBlur" />
            <feImage
              href={clearLensMapUrl}
              x="0"
              y="0"
              width="1"
              height="1"
              preserveAspectRatio="none"
              result="dropLens"
            />
            <feDisplacementMap in="lensBlur" in2="dropLens" scale="0.138" xChannelSelector="R" yChannelSelector="G" result="lrDisp" />
            <feColorMatrix in="lrDisp" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="lrCh" />

            <feDisplacementMap in="lensBlur" in2="dropLens" scale="0.108" xChannelSelector="R" yChannelSelector="G" result="lgDisp" />
            <feColorMatrix in="lgDisp" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="lgCh" />

            <feDisplacementMap in="lensBlur" in2="dropLens" scale="0.080" xChannelSelector="R" yChannelSelector="G" result="lbDisp" />
            <feColorMatrix in="lbDisp" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="lbCh" />

            <feBlend in="lrCh" in2="lgCh" mode="screen" result="lrgCh" />
            <feBlend in="lrgCh" in2="lbCh" mode="screen" />
          </filter>
        )}
      </defs>
    </svg>
  );
};
