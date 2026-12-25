import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Apple Fluid Interface & bilalgursen/liquid-glass Physics Core
 * 1. Exact closed-form analytical damped harmonic oscillator (stepSpring: exp(-zeta*omega*dt) * cos/sin)
 * 2. Instantaneous mid-flight interruptibility with full velocity inheritance (v0 preserved)
 * 3. Out-of-phase X/Y liquid droplet swell & traveling clear-lens morph (ported from bilalgursen/liquid-glass GlassLens)
 * 4. Edge overscroll rubber-banding & rAF-batched Liquid Glass specular tracking
 */

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
  precision?: number;
}

export const APPLE_PILL_SPRING: SpringConfig = {
  stiffness: 390,
  damping: 29,
  mass: 1,
  precision: 0.15,
};

interface AnalyticalSpring {
  x: number;
  v: number;
}

/**
 * Exact closed-form damped spring solver (omega = natural frequency, zeta = damping ratio)
 * Ported from bilalgursen/liquid-glass controls/glass/physics.ts (MIT).
 * Unconditionally stable and frame-rate independent at 60Hz / 120Hz / 144Hz.
 */
function stepAnalyticalSpring(
  s: AnalyticalSpring,
  target: number,
  omega: number,
  zeta: number,
  dt: number,
  precision = 0.12,
): boolean {
  const d = s.x - target;
  if (zeta > 0.9995) {
    const b = s.v + omega * d;
    const e = Math.exp(-omega * dt);
    s.x = target + (d + b * dt) * e;
    s.v = (s.v - omega * b * dt) * e;
  } else {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const b = (s.v + zeta * omega * d) / wd;
    const e = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);
    const x = (d * cos + b * sin) * e;
    s.x = target + x;
    s.v = e * wd * (b * cos - d * sin) - zeta * omega * x;
  }
  const settled = Math.abs(s.x - target) <= precision && Math.abs(s.v) <= precision * 6;
  if (settled) {
    s.x = target;
    s.v = 0;
  }
  return !settled;
}

function toOmegaZeta(cfg: SpringConfig): { omega: number; zeta: number; precision: number } {
  const mass = cfg.mass ?? 1;
  const omega = Math.sqrt(cfg.stiffness / mass);
  const zeta = Math.min(1.5, cfg.damping / (2 * Math.sqrt(cfg.stiffness * mass)));
  return { omega, zeta, precision: cfg.precision ?? 0.15 };
}

/* Out-of-phase liquid wobble springs from bilalgursen/liquid-glass (HOVER_X / HOVER_Y) */
const SWELL_X_SPRING = { omega: 17, zeta: 0.44 };
const SWELL_Y_SPRING = { omega: 13, zeta: 0.38 };
const TRAVEL_W = 0.08;
const TRAVEL_H = 0.22;

/**
 * Attaches an Apple / bilalgursen Liquid Glass traveling lens inside a segmented / tab container.
 * While traveling or pressed, the frosted resting pill swells and clears into a refracting water-droplet lens,
 * wobbling softly with out-of-phase X/Y springs before settling back into the resting frosted pill.
 */
export function useFluidSlidingPill<T extends HTMLElement>(
  activeSelector: string,
  activeDep: unknown,
  spring: SpringConfig = APPLE_PILL_SPRING,
) {
  const containerRef = useRef<T | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const stateRef = useRef<{
    initialized: boolean;
    raf: number;
    lastTime: number;
    pressed: boolean;
    targetX: number;
    targetY: number;
    targetW: number;
    targetH: number;
    x: AnalyticalSpring;
    y: AnalyticalSpring;
    w: AnalyticalSpring;
    h: AnalyticalSpring;
    swellX: AnalyticalSpring;
    swellY: AnalyticalSpring;
  }>({
    initialized: false,
    raf: 0,
    lastTime: 0,
    pressed: false,
    targetX: 0,
    targetY: 0,
    targetW: 0,
    targetH: 0,
    x: { x: 0, v: 0 },
    y: { x: 0, v: 0 },
    w: { x: 0, v: 0 },
    h: { x: 0, v: 0 },
    swellX: { x: 0, v: 0 },
    swellY: { x: 0, v: 0 },
  });

  useLayoutEffect(() => {
    const container = containerRef.current;
    const thumb = thumbRef.current;
    if (!container || !thumb) return undefined;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const st = stateRef.current;
    const { omega, zeta, precision } = toOmegaZeta(spring);

    const writeTransform = (visible: boolean) => {
      const w = st.w.x;
      const h = st.h.x;
      if (!visible || w <= 0 || h <= 0) {
        thumb.style.opacity = '0';
        return;
      }
      const vx = st.x.v;
      const vy = st.y.v;
      const speed = Math.hypot(vx, vy);
      const distRemain = Math.hypot(st.x.x - st.targetX, st.y.x - st.targetY);
      const lift = reducedMotion
        ? 0
        : Math.min(1, Math.max((st.swellX.x + st.swellY.x) * 0.5, Math.min(1, distRemain / 18)));

      // Velocity stretch + out-of-phase liquid droplet swell (bilalgursen GlassLens TRAVEL_W / TRAVEL_H)
      const velStretch = reducedMotion ? 0 : Math.min(0.065, speed / 3100);
      const horizDominant = Math.abs(vx) >= Math.abs(vy);
      const sx =
        (1 + st.swellX.x * TRAVEL_W)
        * (horizDominant ? 1 + velStretch : 1 - velStretch * 0.38);
      const sy =
        (1 + st.swellY.x * TRAVEL_H)
        * (horizDominant ? 1 - velStretch * 0.38 : 1 + velStretch);

      if (lift > 0.14) {
        thumb.dataset.traveling = 'true';
        container.dataset.glassMoving = 'true';
      } else {
        delete thumb.dataset.traveling;
        delete container.dataset.glassMoving;
      }
      thumb.style.setProperty('--lg-lift', lift.toFixed(3));
      thumb.style.opacity = '1';
      thumb.style.width = `${w.toFixed(2)}px`;
      thumb.style.height = `${h.toFixed(2)}px`;
      thumb.style.transform = `translate3d(${st.x.x.toFixed(2)}px, ${st.y.x.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    };

    const tick = (now: number) => {
      st.raf = 0;
      const dt = st.lastTime ? Math.min(0.032, Math.max(0.001, (now - st.lastTime) / 1000)) : 1 / 60;
      st.lastTime = now;

      const movingX = stepAnalyticalSpring(st.x, st.targetX, omega, zeta, dt, precision);
      const movingY = stepAnalyticalSpring(st.y, st.targetY, omega, zeta, dt, precision);
      const movingW = stepAnalyticalSpring(st.w, st.targetW, omega, zeta, dt, precision);
      const movingH = stepAnalyticalSpring(st.h, st.targetH, omega, zeta, dt, precision);

      const inFlight =
        st.pressed
        || Math.hypot(st.x.x - st.targetX, st.y.x - st.targetY) > 3.5
        || Math.hypot(st.x.v, st.y.v) > 45;
      const swellTarget = inFlight ? 1 : 0;

      const movingSX = stepAnalyticalSpring(
        st.swellX,
        swellTarget,
        SWELL_X_SPRING.omega,
        SWELL_X_SPRING.zeta,
        dt,
        0.004,
      );
      const movingSY = stepAnalyticalSpring(
        st.swellY,
        swellTarget,
        SWELL_Y_SPRING.omega,
        SWELL_Y_SPRING.zeta,
        dt,
        0.004,
      );

      writeTransform(true);

      if (movingX || movingY || movingW || movingH || movingSX || movingSY) {
        st.raf = window.requestAnimationFrame(tick);
      } else {
        st.lastTime = 0;
        delete thumb.dataset.traveling;
        delete container.dataset.glassMoving;
      }
    };

    const startLoop = () => {
      if (!st.raf && !reducedMotion) {
        st.lastTime = 0;
        st.raf = window.requestAnimationFrame(tick);
      }
    };

    const measureAndRetarget = (snapImmediate = false) => {
      const targetEl = container.querySelector<HTMLElement>(activeSelector);
      if (!targetEl) {
        thumb.style.opacity = '0';
        st.initialized = false;
        return;
      }

      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const nextX = tRect.left - cRect.left + container.scrollLeft;
      const nextY = tRect.top - cRect.top + container.scrollTop;
      const nextW = tRect.width;
      const nextH = tRect.height;

      if (nextW <= 0 || nextH <= 0) return;

      st.targetX = nextX;
      st.targetY = nextY;
      st.targetW = nextW;
      st.targetH = nextH;

      if (!st.initialized || snapImmediate || reducedMotion) {
        st.x = { x: nextX, v: 0 };
        st.y = { x: nextY, v: 0 };
        st.w = { x: nextW, v: 0 };
        st.h = { x: nextH, v: 0 };
        st.swellX = { x: 0, v: 0 };
        st.swellY = { x: 0, v: 0 };
        st.initialized = true;
        if (st.raf) {
          window.cancelAnimationFrame(st.raf);
          st.raf = 0;
        }
        st.lastTime = 0;
        writeTransform(true);
        return;
      }

      const needsStep =
        Math.abs(st.x.x - nextX) > 0.2
        || Math.abs(st.y.x - nextY) > 0.2
        || Math.abs(st.w.x - nextW) > 0.2
        || Math.abs(st.h.x - nextH) > 0.2
        || Math.abs(st.x.v) > 1
        || Math.abs(st.y.v) > 1;

      if (needsStep) {
        startLoop();
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (reducedMotion || e.button !== 0) return;
      const activeNode = container.querySelector<HTMLElement>(activeSelector);
      if (activeNode && activeNode.contains(e.target as Node)) {
        st.pressed = true;
        startLoop();
      }
    };

    const onPointerRelease = () => {
      if (!st.pressed) return;
      st.pressed = false;
      startLoop();
    };

    measureAndRetarget(false);

    container.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerRelease, { passive: true });
    window.addEventListener('pointercancel', onPointerRelease, { passive: true });

    const ro = new ResizeObserver(() => measureAndRetarget(true));
    ro.observe(container);
    const activeNode = container.querySelector<HTMLElement>(activeSelector);
    if (activeNode) ro.observe(activeNode);

    return () => {
      ro.disconnect();
      container.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerRelease);
      window.removeEventListener('pointercancel', onPointerRelease);
    };
  }, [activeSelector, activeDep, spring]);

  useEffect(() => {
    const st = stateRef.current;
    return () => {
      if (st.raf) {
        window.cancelAnimationFrame(st.raf);
        st.raf = 0;
      }
    };
  }, []);

  return { containerRef, thumbRef };
}

/**
 * High-priority rAF-throttled Liquid Glass pointer specular refraction tracker.
 * Updates --lg-x / --lg-y CSS custom properties on hovered .bvp-lg-surface elements with zero React re-renders.
 */
export function initLiquidGlassPointer(): () => void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return () => {};
  }
  let pendingRaf = 0;
  let lastX = 0;
  let lastY = 0;
  let lastTarget: HTMLElement | null = null;

  const flush = () => {
    pendingRaf = 0;
    if (!lastTarget) return;
    const rect = lastTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = ((lastX - rect.left) / rect.width) * 100;
    const yPct = ((lastY - rect.top) / rect.height) * 100;
    lastTarget.style.setProperty('--lg-x', `${xPct.toFixed(1)}%`);
    lastTarget.style.setProperty('--lg-y', `${yPct.toFixed(1)}%`);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    const surface = (e.target as Element | null)?.closest?.('.bvp-lg-surface') as HTMLElement | null;
    if (!surface) return;
    lastTarget = surface;
    lastX = e.clientX;
    lastY = e.clientY;
    if (!pendingRaf) {
      pendingRaf = window.requestAnimationFrame(flush);
    }
  };

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  return () => {
    window.removeEventListener('pointermove', onPointerMove);
    if (pendingRaf) window.cancelAnimationFrame(pendingRaf);
  };
}

/**
 * Subtle macOS / iOS edge rubber-band overscroll controller for wheel/trackpad boundaries.
 */
export function initFluidRubberBand(): () => void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return () => {};
  }
  const axis: AnalyticalSpring = { x: 0, v: 0 };
  let targetOffset = 0;
  const omega = 17.8;
  const zeta = 0.78;
  let rawPull = 0;
  let releaseTimer = 0;
  let raf = 0;
  let lastTime = 0;

  const getStage = () => document.querySelector<HTMLElement>('#copilot-app main');

  const applyOffset = (px: number) => {
    const stage = getStage();
    if (!stage) return;
    if (Math.abs(px) < 0.1) {
      stage.style.transform = '';
    } else {
      stage.style.transform = `translate3d(0, ${px.toFixed(2)}px, 0)`;
    }
  };

  const tick = (now: number) => {
    raf = 0;
    const dt = lastTime ? Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000)) : 1 / 60;
    lastTime = now;
    const moving = stepAnalyticalSpring(axis, targetOffset, omega, zeta, dt, 0.08);
    applyOffset(axis.x);
    if (moving) {
      raf = window.requestAnimationFrame(tick);
    } else {
      lastTime = 0;
      applyOffset(0);
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (!e.deltaY) return;
    const target = e.target as Element | null;
    if (
      document.querySelector('dialog[open]')
      || target?.closest('.bvx-scene, .bvp-pv2-lightbox-backdrop, #bv261-ukey-modal-overlay, #bv261-bidbot-gate-overlay')
    ) {
      return;
    }
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const atTop = window.scrollY <= 0 && e.deltaY < 0;
    const atBottom = window.scrollY >= maxScroll - 1 && e.deltaY > 0;
    if (!atTop && !atBottom) {
      if (rawPull !== 0) {
        rawPull = 0;
        targetOffset = 0;
        if (!raf) raf = window.requestAnimationFrame(tick);
      }
      return;
    }

    rawPull = Math.max(-160, Math.min(160, rawPull - e.deltaY * 0.28));
    const maxRubber = 13;
    const sign = Math.sign(rawPull);
    const resisted = sign * maxRubber * (1 - Math.exp(-Math.abs(rawPull) / (maxRubber * 3.2)));
    targetOffset = resisted;
    if (!raf) {
      lastTime = 0;
      raf = window.requestAnimationFrame(tick);
    }

    window.clearTimeout(releaseTimer);
    releaseTimer = window.setTimeout(() => {
      rawPull = 0;
      targetOffset = 0;
      if (!raf) {
        lastTime = 0;
        raf = window.requestAnimationFrame(tick);
      }
    }, 95);
  };

  window.addEventListener('wheel', onWheel, { passive: true });
  return () => {
    window.removeEventListener('wheel', onWheel);
    window.clearTimeout(releaseTimer);
    if (raf) window.cancelAnimationFrame(raf);
    applyOffset(0);
  };
}
