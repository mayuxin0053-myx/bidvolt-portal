import React, { useEffect, useRef } from 'react';

interface HomePointerDotFieldProps {
  theme: 'light' | 'dark';
  dimmed?: boolean;
  active?: boolean;
}

/**
 * Full-bleed viewport canvas with upper-center Gaussian/smoothstep dot-matrix field.
 * Because the canvas spans 100% × 100% of .bvp-hv2-viewport and both the dot lattice
 * and cursor radial glow decay smoothly to 0 well inside the viewport, zero box edges
 * or vertical/horizontal seams can ever appear at any monitor resolution.
 */
export const HomePointerDotField: React.FC<HomePointerDotFieldProps> = ({
  theme,
  dimmed = false,
  active = true,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let width = 0;
    let height = 0;
    let dpr = 1;

    let targetLocalX = -9999;
    let targetLocalY = -9999;
    let curLocalX = -9999;
    let curLocalY = -9999;
    let targetInfluence = 0;
    let curInfluence = 0;

    let targetParX = 0;
    let targetParY = 0;
    let curParX = 0;
    let curParY = 0;

    let raf = 0;
    let lastTs = 0;

    const SPACING = 25;
    const WAVE_RADIUS = 190;

    const drawFrame = () => {
      if (width <= 0 || height <= 0) return;
      ctx.clearRect(0, 0, width, height);

      const isLight = themeRef.current === 'light';
      const baseR = isLight ? 14 : 112;
      const baseG = isLight ? 122 : 236;
      const baseB = isLight ? 108 : 214;
      const baseAlphaPeak = isLight ? 0.24 : 0.21;

      const hiR = isLight ? 13 : 158;
      const hiG = isLight ? 154 : 255;
      const hiB = isLight ? 134 : 238;
      const hiAlphaBoost = isLight ? 0.46 : 0.52;

      // Upper-center focal zone inside the full-bleed viewport canvas
      const centerX = width * 0.5;
      const centerY = height * 0.335;
      const radiusX = Math.min(width * 0.45, 720);
      const radiusY = Math.min(height * 0.39, 340);
      const rxInv = 1 / Math.max(1, radiusX);
      const ryInv = 1 / Math.max(1, radiusY);
      const waveR2 = WAVE_RADIUS * WAVE_RADIUS;

      // Smooth cursor zone envelope so glow fades naturally to 0 away from upper-center stage
      let cursorZone = 0;
      if (curInfluence > 0.01 && curLocalX > -1000) {
        const cex = (curLocalX - centerX) / Math.max(1, radiusX * 1.08);
        const cey = (curLocalY - centerY) / Math.max(1, radiusY * 1.12);
        const cd2 = cex * cex + cey * cey;
        if (cd2 < 1) {
          const ct = 1 - cd2;
          cursorZone = ct * ct * (3 - 2 * ct);
        }
      }

      const activeGlow = curInfluence * cursorZone;
      if (activeGlow > 0.008 && curLocalX > -1000) {
        const glowR = WAVE_RADIUS * 1.08;
        const grad = ctx.createRadialGradient(
          curLocalX,
          curLocalY,
          0,
          curLocalX,
          curLocalY,
          glowR,
        );
        const glowAlpha = (isLight ? 0.072 : 0.105) * activeGlow;
        grad.addColorStop(0, `rgba(${hiR}, ${hiG}, ${hiB}, ${glowAlpha.toFixed(4)})`);
        grad.addColorStop(0.48, `rgba(${hiR}, ${hiG}, ${hiB}, ${(glowAlpha * 0.36).toFixed(4)})`);
        grad.addColorStop(0.78, `rgba(${hiR}, ${hiG}, ${hiB}, ${(glowAlpha * 0.08).toFixed(4)})`);
        grad.addColorStop(1, `rgba(${hiR}, ${hiG}, ${hiB}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(curLocalX, curLocalY, glowR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Compute tight grid bounds strictly around the upper-center ellipse (fast & zero edge clipping)
      const minX = Math.max(SPACING * 0.5, centerX - radiusX - SPACING);
      const maxX = Math.min(width - SPACING * 0.5, centerX + radiusX + SPACING);
      const minY = Math.max(SPACING * 0.5, centerY - radiusY - SPACING);
      const maxY = Math.min(height - SPACING * 0.5, centerY + radiusY + SPACING);

      const startCol = Math.floor((minX - centerX) / SPACING);
      const endCol = Math.ceil((maxX - centerX) / SPACING);
      const startRow = Math.floor((minY - centerY) / SPACING);
      const endRow = Math.ceil((maxY - centerY) / SPACING);

      const subtitleY = height * 0.255;
      const subtitleHalfW = Math.max(1, Math.min(280, width * 0.24));

      for (let r = startRow; r <= endRow; r++) {
        const baseY = centerY + r * SPACING;
        const ey = (baseY - centerY) * ryInv;
        const ey2 = ey * ey;
        if (ey2 >= 1) continue;

        for (let c = startCol; c <= endCol; c++) {
          const baseX = centerX + c * SPACING;
          const ex = (baseX - centerX) * rxInv;
          const ellip2 = ex * ex + ey2;
          if (ellip2 >= 1) continue;

          // Cubic smoothstep falloff: zero value, zero slope & zero curvature at ellip2 = 1 (zero Mach-band seam)
          const s = 1 - ellip2;
          const vignette = s * s * s;

          let px = baseX + curParX * (0.45 + 0.55 * vignette);
          let py = baseY + curParY * (0.45 + 0.55 * vignette);

          let wave = 0;
          if (curInfluence > 0.005) {
            const dx = px - curLocalX;
            const dy = py - curLocalY;
            const d2 = dx * dx + dy * dy;
            if (d2 < waveR2) {
              const dist = Math.sqrt(d2);
              const u = 1 - dist / WAVE_RADIUS;
              wave = u * u * (3 - 2 * u) * curInfluence;
              if (dist > 0.5) {
                const push = Math.sin(u * Math.PI) * 10.5 * curInfluence;
                px += (dx / dist) * push;
                py += (dy / dist) * push;
              }
            }
          }

          // Gently soften dots directly behind the subtitle middle dot
          const subDx = (px - centerX) / subtitleHalfW;
          const subDy = (py - subtitleY) / 26;
          const subBand2 = subDx * subDx + subDy * subDy;
          const textClear = subBand2 < 1 ? 0.35 + 0.65 * subBand2 : 1;

          const alpha = vignette * textClear * (baseAlphaPeak + wave * hiAlphaBoost);
          if (alpha < 0.008) continue;

          const dotR = 1.3 + wave * 1.25;
          const cr = Math.round(baseR + (hiR - baseR) * wave);
          const cg = Math.round(baseG + (hiG - baseG) * wave);
          const cb = Math.round(baseB + (hiB - baseB) * wave);

          ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const tick = (now: number) => {
      const dt = lastTs ? Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000)) : 1 / 60;
      lastTs = now;

      const kFollow = 1 - Math.exp(-15 * dt);
      const kPar = 1 - Math.exp(-11 * dt);

      curParX += (targetParX - curParX) * kPar;
      curParY += (targetParY - curParY) * kPar;
      curInfluence += (targetInfluence - curInfluence) * kFollow;

      if (curLocalX < -5000 && targetLocalX > -5000) {
        curLocalX = targetLocalX;
        curLocalY = targetLocalY;
      } else if (targetLocalX > -5000) {
        curLocalX += (targetLocalX - curLocalX) * kFollow;
        curLocalY += (targetLocalY - curLocalY) * kFollow;
      }

      drawFrame();

      const stillMoving =
        Math.abs(targetParX - curParX) > 0.04 ||
        Math.abs(targetParY - curParY) > 0.04 ||
        Math.abs(targetInfluence - curInfluence) > 0.004 ||
        (targetInfluence > 0.01 &&
          (Math.abs(targetLocalX - curLocalX) > 0.15 || Math.abs(targetLocalY - curLocalY) > 0.15));

      if (stillMoving) {
        raf = window.requestAnimationFrame(tick);
      } else {
        raf = 0;
        lastTs = 0;
      }
    };

    const schedule = () => {
      if (!raf && !reducedMotion) {
        lastTs = 0;
        raf = window.requestAnimationFrame(tick);
      }
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFrame();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const onThemeRepaint = () => {
      drawFrame();
    };
    const onPauseRaf = () => {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      lastTs = 0;
      targetInfluence = 0;
      curInfluence = 0;
      targetParX = 0;
      targetParY = 0;
      curParX = 0;
      curParY = 0;
    };
    canvas.addEventListener('bvp-theme-repaint', onThemeRepaint);
    canvas.addEventListener('bvp-pause-raf', onPauseRaf);

    if (reducedMotion) {
      return () => {
        canvas.removeEventListener('bvp-theme-repaint', onThemeRepaint);
        canvas.removeEventListener('bvp-pause-raf', onPauseRaf);
        ro.disconnect();
      };
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!activeRef.current) return;
      if (e.pointerType === 'touch') return;
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      if (window.scrollY > vh * 0.85) return;

      const nx = (e.clientX / vw - 0.5) * 2;
      const ny = (e.clientY / vh - 0.5) * 2;
      targetParX = nx * 16;
      targetParY = ny * 11.5;

      const rect = canvas.getBoundingClientRect();
      targetLocalX = e.clientX - rect.left;
      targetLocalY = e.clientY - rect.top;
      targetInfluence = 1;
      schedule();
    };

    const onPointerOut = (e: MouseEvent) => {
      if (!e.relatedTarget) {
        targetInfluence = 0;
        targetParX = 0;
        targetParY = 0;
        schedule();
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('mouseout', onPointerOut, { passive: true });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      canvas.removeEventListener('bvp-theme-repaint', onThemeRepaint);
      canvas.removeEventListener('bvp-pause-raf', onPauseRaf);
      ro.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('mouseout', onPointerOut);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!active) {
      canvas.dispatchEvent(new Event('bvp-pause-raf'));
    } else {
      canvas.dispatchEvent(new Event('bvp-theme-repaint'));
    }
  }, [theme, active]);

  return (
    <canvas
      ref={canvasRef}
      className={`bvp-hv2-dot-field${dimmed ? ' is-dimmed' : ''}`}
      aria-hidden="true"
    />
  );
};
