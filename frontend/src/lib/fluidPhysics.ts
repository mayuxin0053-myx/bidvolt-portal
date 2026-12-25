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

export interface FluidPillOptions {
  /** Selector for interactive sibling items inside the track (e.g. 'a[data-nav]') for magnetic hover lean & drag-scrub follow */
  itemSelector?: string;
  /** Subtle magnetic attraction ratio (0 ~ 0.25) toward hovered sibling tab */
  magneticPull?: number;
  /** Enable 3D water-droplet swell & elastic rebound squash (true on Navbar; false on center-page critically-damped controls) */
  liquidDroplet?: boolean;
}

/* Center-page segmented controls: critically-damped zero-overshoot silky glide (zeta ≈ 1.00, 0% bounce) */
export const APPLE_PILL_SPRING: SpringConfig = {
  stiffness: 420,
  damping: 41,
  mass: 1,
  precision: 0.1,
};

/* Primary Floating Navbar: silky glide with tactile ~11.5% underdamped elastic rebound (zeta ≈ 0.564) */
export const NAV_ELASTIC_PILL_SPRING: SpringConfig = {
  stiffness: 332,
  damping: 20.5,
  mass: 1,
  precision: 0.08,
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

/* Out-of-phase liquid droplet swell springs (refined concentric proportion inside 58px capsule bars) */
const SWELL_X_SPRING = { omega: 19, zeta: 0.58 };
const SWELL_Y_SPRING = { omega: 15, zeta: 0.55 };
const TRAVEL_W = 0.055;
const TRAVEL_H = 0.125;

/**
 * Attaches an iOS 26 GlassEffectContainer / glassEffectID morphing Liquid Glass droplet inside a segmented or nav track.
 * - Smoothly glides between tabs with true underdamped spring rebound & incompressible squash-and-stretch.
 * - Supports interactive magnetic hover lean, zero-latency pointerdown launch, and live pointer drag-scrubbing across tabs.
 */
export function useFluidSlidingPill<T extends HTMLElement>(
  activeSelector: string,
  activeDep: unknown,
  spring: SpringConfig = APPLE_PILL_SPRING,
  options?: FluidPillOptions,
) {
  const containerRef = useRef<T | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const itemSelector = options?.itemSelector;
  const magneticPull = options?.magneticPull ?? 0;
  const liquidDroplet = options?.liquidDroplet ?? false;

  const stateRef = useRef<{
    initialized: boolean;
    raf: number;
    lastTime: number;
    pressed: boolean;
    scrubbing: boolean;
    hoverHovered: boolean;
    anchorX: number;
    anchorY: number;
    anchorW: number;
    anchorH: number;
    targetX: number;
    targetY: number;
    targetW: number;
    targetH: number;
    travelDirX: number;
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
    scrubbing: false,
    hoverHovered: false,
    anchorX: 0,
    anchorY: 0,
    anchorW: 0,
    anchorH: 0,
    targetX: 0,
    targetY: 0,
    targetW: 0,
    targetH: 0,
    travelDirX: 0,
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

    const measureElement = (el: HTMLElement) => {
      const cRect = container.getBoundingClientRect();
      const tRect = el.getBoundingClientRect();
      // Subtract clientLeft / clientTop so absolute-positioned thumb (anchored inside padding-box) aligns 0.00px even on bordered tracks
      return {
        x: tRect.left - cRect.left - container.clientLeft + container.scrollLeft,
        y: tRect.top - cRect.top - container.clientTop + container.scrollTop,
        w: tRect.width,
        h: tRect.height,
      };
    };

    const writeTransform = (visible: boolean) => {
      const w = st.w.x;
      const h = st.h.x;
      if (!visible || w <= 0 || h <= 0) {
        thumb.style.opacity = '0';
        return;
      }
      if (!liquidDroplet) {
        delete thumb.dataset.traveling;
        delete container.dataset.glassMoving;
        thumb.style.opacity = '1';
        thumb.style.width = `${w.toFixed(2)}px`;
        thumb.style.height = `${h.toFixed(2)}px`;
        thumb.style.transform = `translate3d(${st.x.x.toFixed(2)}px, ${st.y.x.toFixed(2)}px, 0)`;
        return;
      }
      const vx = st.x.v;
      const vy = st.y.v;
      const speed = Math.hypot(vx, vy);
      const dx = st.x.x - st.targetX;
      const distRemain = Math.hypot(dx, st.y.x - st.targetY);
      const lift = reducedMotion
        ? 0
        : Math.min(1, Math.max((st.swellX.x + st.swellY.x) * 0.5, Math.min(1, distRemain / 16)));

      // 1) Fast mid-flight velocity stretch + 2) Elastic overshoot turnaround squash-and-stretch (volume conservation)
      const velStretch = reducedMotion ? 0 : Math.min(0.078, speed / 2750);
      const isOvershot = st.travelDirX !== 0 && dx * st.travelDirX > 0.6;
      const reboundSquash = reducedMotion || !isOvershot ? 0 : Math.min(0.048, Math.abs(dx) / 145);
      const horizDominant = Math.abs(vx) >= Math.abs(vy);

      const sx =
        (1 + st.swellX.x * TRAVEL_W)
        * (horizDominant ? 1 + velStretch - reboundSquash : 1 - velStretch * 0.38);
      const sy =
        (1 + st.swellY.x * TRAVEL_H)
        * (horizDominant ? 1 - velStretch * 0.36 + reboundSquash * 0.92 : 1 + velStretch);

      if (lift > 0.13) {
        thumb.dataset.traveling = 'true';
        container.dataset.glassMoving = 'true';
      } else {
        delete thumb.dataset.traveling;
        delete container.dataset.glassMoving;
      }

      // Rolling specular highlight shifts smoothly across the curved droplet dome with velocity
      const shineX = Math.max(18, Math.min(82, 50 + (vx / 1400) * 24));
      thumb.style.setProperty('--lg-lift', lift.toFixed(3));
      thumb.style.setProperty('--pill-shine-x', `${shineX.toFixed(1)}%`);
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
        || st.scrubbing
        || Math.hypot(st.x.x - st.targetX, st.y.x - st.targetY) > 3.2
        || Math.hypot(st.x.v, st.y.v) > 42;
      const swellTarget = inFlight ? 1 : st.hoverHovered ? 0.18 : 0;

      const movingSX = liquidDroplet
        ? stepAnalyticalSpring(st.swellX, swellTarget, SWELL_X_SPRING.omega, SWELL_X_SPRING.zeta, dt, 0.004)
        : false;
      const movingSY = liquidDroplet
        ? stepAnalyticalSpring(st.swellY, swellTarget, SWELL_Y_SPRING.omega, SWELL_Y_SPRING.zeta, dt, 0.004)
        : false;

      writeTransform(true);

      if (movingX || movingY || movingW || movingH || movingSX || movingSY) {
        st.raf = window.requestAnimationFrame(tick);
      } else {
        st.lastTime = 0;
        st.travelDirX = 0;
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

    const retargetTo = (nextX: number, nextY: number, nextW: number, nextH: number, snapImmediate = false) => {
      if (nextW <= 0 || nextH <= 0) return;

      const deltaX = nextX - st.x.x;
      if (Math.abs(deltaX) > 4) {
        st.travelDirX = Math.sign(deltaX);
      }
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
        st.travelDirX = 0;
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
        Math.abs(st.x.x - nextX) > 0.15
        || Math.abs(st.y.x - nextY) > 0.15
        || Math.abs(st.w.x - nextW) > 0.15
        || Math.abs(st.h.x - nextH) > 0.15
        || Math.abs(st.x.v) > 0.8
        || Math.abs(st.y.v) > 0.8;

      if (needsStep) {
        startLoop();
      }
    };

    const measureAndRetarget = (snapImmediate = false) => {
      const targetEl = container.querySelector<HTMLElement>(activeSelector);
      if (!targetEl) {
        if (st.raf) {
          window.cancelAnimationFrame(st.raf);
          st.raf = 0;
        }
        st.lastTime = 0;
        st.pressed = false;
        st.scrubbing = false;
        st.travelDirX = 0;
        delete thumb.dataset.traveling;
        delete container.dataset.glassMoving;
        thumb.style.opacity = '0';
        st.initialized = false;
        return;
      }
      const box = measureElement(targetEl);
      st.anchorX = box.x;
      st.anchorY = box.y;
      st.anchorW = box.w;
      st.anchorH = box.h;
      retargetTo(box.x, box.y, box.w, box.h, snapImmediate);
    };

    const findInteractiveItem = (target: EventTarget | null): HTMLElement | null => {
      if (!itemSelector || !(target instanceof Element)) return null;
      const item = target.closest<HTMLElement>(itemSelector);
      return item && container.contains(item) ? item : null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (reducedMotion || e.button !== 0) return;
      const clickedItem = findInteractiveItem(e.target);
      if (clickedItem) {
        st.pressed = true;
        st.scrubbing = true;
        const box = measureElement(clickedItem);
        retargetTo(box.x, box.y, box.w, box.h, false);
        startLoop();
        return;
      }
      const activeNode = container.querySelector<HTMLElement>(activeSelector);
      if (activeNode && activeNode.contains(e.target as Node)) {
        st.pressed = true;
        startLoop();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (reducedMotion || !itemSelector || e.pointerType === 'touch') return;
      const hoveredItem = findInteractiveItem(e.target);
      if (st.scrubbing && e.buttons === 1) {
        if (hoveredItem) {
          const box = measureElement(hoveredItem);
          retargetTo(box.x, box.y, box.w, box.h, false);
        }
        return;
      }
      if (!hoveredItem || magneticPull <= 0) {
        if (st.hoverHovered) {
          st.hoverHovered = false;
          retargetTo(st.anchorX, st.anchorY, st.anchorW, st.anchorH, false);
        }
        return;
      }
      const activeNode = container.querySelector<HTMLElement>(activeSelector);
      if (activeNode === hoveredItem) {
        st.hoverHovered = true;
        retargetTo(st.anchorX, st.anchorY, st.anchorW, st.anchorH, false);
        startLoop();
        return;
      }
      // Magnetic surface-tension attraction toward hovered sibling tab (smoothly leans up to ±10px)
      st.hoverHovered = true;
      const hBox = measureElement(hoveredItem);
      const rawPullX = (hBox.x + hBox.w * 0.5 - (st.anchorX + st.anchorW * 0.5)) * magneticPull;
      const clampedPullX = Math.max(-10.5, Math.min(10.5, rawPullX));
      const rawPullY = (hBox.y + hBox.h * 0.5 - (st.anchorY + st.anchorH * 0.5)) * magneticPull;
      const clampedPullY = Math.max(-6, Math.min(6, rawPullY));
      retargetTo(
        st.anchorX + clampedPullX,
        st.anchorY + clampedPullY,
        st.anchorW + Math.min(5, Math.abs(clampedPullX) * 0.35),
        st.anchorH,
        false,
      );
      startLoop();
    };

    const onPointerLeave = () => {
      if (reducedMotion || st.scrubbing) return;
      if (st.hoverHovered) {
        st.hoverHovered = false;
        retargetTo(st.anchorX, st.anchorY, st.anchorW, st.anchorH, false);
        startLoop();
      }
    };

    const onPointerRelease = () => {
      if (!st.pressed && !st.scrubbing) return;
      const wasScrubbing = st.scrubbing;
      st.pressed = false;
      st.scrubbing = false;
      st.hoverHovered = false;
      if (wasScrubbing) {
        // Defer one micro-frame so React's click handler updates activeSelector first;
        // if click opened an external window or was cancelled, spring back cleanly to activeSelector.
        window.requestAnimationFrame(() => {
          measureAndRetarget(false);
        });
      } else {
        startLoop();
      }
    };

    measureAndRetarget(false);

    container.addEventListener('pointerdown', onPointerDown, { passive: true });
    container.addEventListener('pointermove', onPointerMove, { passive: true });
    container.addEventListener('pointerleave', onPointerLeave, { passive: true });
    window.addEventListener('pointerup', onPointerRelease, { passive: true });
    window.addEventListener('pointercancel', onPointerRelease, { passive: true });

    let lastContainerW = container.offsetWidth;
    let lastContainerH = container.offsetHeight;
    const ro = new ResizeObserver(() => {
      const cw = container.offsetWidth;
      const ch = container.offsetHeight;
      if (Math.abs(cw - lastContainerW) < 1 && Math.abs(ch - lastContainerH) < 1) {
        return;
      }
      lastContainerW = cw;
      lastContainerH = ch;
      // Never kill an in-flight spring glide even if a scrollbar toggles container width by a few px
      measureAndRetarget(st.raf === 0);
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('pointerup', onPointerRelease);
      window.removeEventListener('pointercancel', onPointerRelease);
    };
  }, [activeSelector, activeDep, spring, itemSelector, magneticPull, liquidDroplet]);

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
 * iOS 26 UIScrollEdgeEffect automatic top-edge detector:
 * Sets html[data-nav-scrolled="true"] when page content scrolls underneath the floating Liquid Glass navbar.
 */
export function initLiquidGlassScrollEdge(): () => void {
  const sync = () => {
    const scrolled = window.scrollY > 10;
    const current = document.documentElement.dataset.navScrolled === 'true';
    if (scrolled !== current) {
      if (scrolled) {
        document.documentElement.dataset.navScrolled = 'true';
      } else {
        delete document.documentElement.dataset.navScrolled;
      }
    }
  };
  sync();
  window.addEventListener('scroll', sync, { passive: true });
  return () => {
    window.removeEventListener('scroll', sync);
    delete document.documentElement.dataset.navScrolled;
  };
}

/**
 * Center page keeps native browser compositor scrolling without promoting #copilot-app main to a transformed layer,
 * preventing multi-megabyte GPU layer thrash or backdrop-filter invalidation during route switches and wheel scrolling.
 */
export function initFluidRubberBand(): () => void {
  return () => {};
}

/**
 * Apple TV / macOS-grade 3D spring-damped mouse-tracking card tilt + dynamic specular sheen.
 * Uses the exact analytical damped harmonic oscillator for velocity-continuous 60/120Hz follow,
 * automatically relaxing while dragging the embedded 3D WebGL stage and cleanly clearing GPU layers at rest.
 */
export function useFluidCardTilt<T extends HTMLElement = HTMLElement>(maxTiltDeg = 6.5) {
  const cardRef = useRef<T | null>(null);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;

    const { omega, zeta } = toOmegaZeta({ stiffness: 215, damping: 24.5, mass: 1, precision: 0.02 });
    const rx: AnalyticalSpring = { x: 0, v: 0 };
    const ry: AnalyticalSpring = { x: 0, v: 0 };
    const gx: AnalyticalSpring = { x: 50, v: 0 };
    const gy: AnalyticalSpring = { x: 25, v: 0 };
    const gop: AnalyticalSpring = { x: 0, v: 0 };

    let targetRx = 0;
    let targetRy = 0;
    let targetGx = 50;
    let targetGy = 25;
    let targetGop = 0;
    let hovered = false;
    let raf = 0;
    let lastTs = 0;

    const tick = (now: number) => {
      const dt = lastTs ? Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000)) : 1 / 60;
      lastTs = now;

      const m1 = stepAnalyticalSpring(rx, targetRx, omega, zeta, dt, 0.018);
      const m2 = stepAnalyticalSpring(ry, targetRy, omega, zeta, dt, 0.018);
      const m3 = stepAnalyticalSpring(gx, targetGx, omega, zeta, dt, 0.12);
      const m4 = stepAnalyticalSpring(gy, targetGy, omega, zeta, dt, 0.12);
      const m5 = stepAnalyticalSpring(gop, targetGop, omega, zeta, dt, 0.008);

      const active = m1 || m2 || m3 || m4 || m5 || hovered;
      if (!active && Math.abs(rx.x) < 0.02 && Math.abs(ry.x) < 0.02 && gop.x < 0.01) {
        el.style.transform = '';
        el.style.willChange = '';
        el.style.setProperty('--tilt-glare-op', '0');
        delete el.dataset.tilting;
        raf = 0;
        lastTs = 0;
        return;
      }

      el.dataset.tilting = 'true';
      el.style.transform = `perspective(1120px) rotateX(${rx.x.toFixed(3)}deg) rotateY(${ry.x.toFixed(3)}deg)`;
      el.style.setProperty('--tilt-glare-x', `${gx.x.toFixed(1)}%`);
      el.style.setProperty('--tilt-glare-y', `${gy.x.toFixed(1)}%`);
      el.style.setProperty('--tilt-glare-op', gop.x.toFixed(3));

      if (m1 || m2 || m3 || m4 || m5) {
        raf = window.requestAnimationFrame(tick);
      } else {
        raf = 0;
        lastTs = 0;
      }
    };

    const schedule = () => {
      if (!raf) {
        lastTs = 0;
        raf = window.requestAnimationFrame(tick);
      }
    };

    const onPointerEnter = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      hovered = true;
      el.style.willChange = 'transform';
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      // Relax card tilt while user holds mouse button down to rotate the embedded 3D hardware model
      if (e.buttons !== 0 && (e.target as Element | null)?.closest?.('.bvp-pv2-stage')) {
        targetRx = 0;
        targetRy = 0;
        targetGop = 0.25;
        schedule();
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      hovered = true;
      const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 2));
      targetRx = -ny * maxTiltDeg;
      targetRy = nx * maxTiltDeg;
      targetGx = 50 + nx * 42;
      targetGy = 50 + ny * 42;
      targetGop = 1;
      schedule();
    };

    const onPointerLeave = () => {
      hovered = false;
      targetRx = 0;
      targetRy = 0;
      targetGop = 0;
      schedule();
    };

    el.addEventListener('pointerenter', onPointerEnter, { passive: true });
    el.addEventListener('pointermove', onPointerMove, { passive: true });
    el.addEventListener('pointerleave', onPointerLeave, { passive: true });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      el.removeEventListener('pointerenter', onPointerEnter);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerleave', onPointerLeave);
      el.style.transform = '';
      el.style.willChange = '';
      delete el.dataset.tilting;
    };
  }, [maxTiltDeg]);

  return cardRef;
}

/**
 * Apple / iPadOS-style tactile magnetic button attraction with 2-layer inner label parallax
 * and underdamped elastic release snap-back.
 */
export function useFluidMagneticButton<T extends HTMLElement = HTMLButtonElement>(
  maxX = 8.5,
  maxY = 5.5,
) {
  const btnRef = useRef<T | null>(null);

  useEffect(() => {
    const el = btnRef.current;
    if (!el) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;

    const followParams = toOmegaZeta({ stiffness: 310, damping: 23, mass: 1, precision: 0.02 });
    const releaseParams = toOmegaZeta({ stiffness: 360, damping: 18.5, mass: 1, precision: 0.02 });

    const sx: AnalyticalSpring = { x: 0, v: 0 };
    const sy: AnalyticalSpring = { x: 0, v: 0 };
    let targetX = 0;
    let targetY = 0;
    let hovered = false;
    let raf = 0;
    let lastTs = 0;

    const tick = (now: number) => {
      const dt = lastTs ? Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000)) : 1 / 60;
      lastTs = now;

      const { omega, zeta } = hovered ? followParams : releaseParams;
      const m1 = stepAnalyticalSpring(sx, targetX, omega, zeta, dt, 0.02);
      const m2 = stepAnalyticalSpring(sy, targetY, omega, zeta, dt, 0.02);

      const inner = el.querySelector<HTMLElement>('.bvp-mag-inner');

      if (!m1 && !m2 && !hovered && Math.abs(sx.x) < 0.03 && Math.abs(sy.x) < 0.03) {
        el.style.transform = '';
        el.style.willChange = '';
        if (inner) inner.style.transform = '';
        delete el.dataset.magneticActive;
        raf = 0;
        lastTs = 0;
        return;
      }

      el.dataset.magneticActive = 'true';
      el.style.transform = `translate3d(${sx.x.toFixed(2)}px, ${sy.x.toFixed(2)}px, 0)`;
      if (inner) {
        inner.style.transform = `translate3d(${(sx.x * 0.34).toFixed(2)}px, ${(sy.x * 0.34).toFixed(2)}px, 0)`;
      }

      if (m1 || m2) {
        raf = window.requestAnimationFrame(tick);
      } else {
        raf = 0;
        lastTs = 0;
      }
    };

    const schedule = () => {
      if (!raf) {
        lastTs = 0;
        raf = window.requestAnimationFrame(tick);
      }
    };

    const onPointerEnter = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      hovered = true;
      el.style.willChange = 'transform';
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      hovered = true;
      // Subtract current spring displacement so magnetic center stays anchored to layout box
      const baseCenterX = rect.left + rect.width * 0.5 - sx.x;
      const baseCenterY = rect.top + rect.height * 0.5 - sy.x;
      const nx = Math.max(-1.15, Math.min(1.15, (e.clientX - baseCenterX) / (rect.width * 0.5)));
      const ny = Math.max(-1.15, Math.min(1.15, (e.clientY - baseCenterY) / (rect.height * 0.5)));
      targetX = nx * maxX;
      targetY = ny * maxY;
      schedule();
    };

    const onPointerLeave = () => {
      hovered = false;
      targetX = 0;
      targetY = 0;
      schedule();
    };

    el.addEventListener('pointerenter', onPointerEnter, { passive: true });
    el.addEventListener('pointermove', onPointerMove, { passive: true });
    el.addEventListener('pointerleave', onPointerLeave, { passive: true });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      el.removeEventListener('pointerenter', onPointerEnter);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerleave', onPointerLeave);
      el.style.transform = '';
      el.style.willChange = '';
      const inner = el.querySelector<HTMLElement>('.bvp-mag-inner');
      if (inner) inner.style.transform = '';
      delete el.dataset.magneticActive;
    };
  }, [maxX, maxY]);

  return btnRef;
}

const TACTILE_SPRING_BTN_SELECTOR = [
  '.bvp-sp-primary',
  '.bvp-sp-link',
  '.bvp-sp-qr-btn',
  '.bvp-sp-qr-dialog-close',
  '.bvp-nh-promo button',
  '.bvp-nh-rail button',
  '.bvp-nd-promo-card button',
  '.bvp-nd-rail-toggle',
  '.bvp-de-promo button',
  '.bvp-de-rail button',
  'dialog.bvx-buy button',
  'dialog.bvx-buy .bvx-choices label',
  'dialog.bvx-dialog button',
  'dialog.bvp-handoff button',
  'dialog.bvp-pv2-lightbox-dialog button',
  'dialog.bvp-sp-qr-dialog button',
  '#bv261-ukey-modal-overlay button',
  '#bv261-bidbot-gate-overlay button',
  '.bvp-file-preview-modal button',
  '.bvp-pv2-buy',
  '.bvp-pv2-zoom-btn',
  '.bvp-hv2-dock-ctas button',
  '.bvp-wb2-page .bvp-wbl-submit',
  '.bvp-wb2-secondary-action',
  '.bvp-wb2-convert button',
  '.bvp-nh-results button',
  '.bvp-nd-page .bvp-nd-btn',
  '.bvp-de-detail-btn',
  '.bvp-de-bid-btn',
  '.bvp-de-env-btn',
].join(', ');

/**
 * Global Tactile Spring Press & Elastic Rebound delegator:
 * Compresses target buttons immediately on pointerdown (scale -> 0.94) and releases with an exact
 * Hooke's-law underdamped spring rebound (0.94 -> 1.038 -> 0.989 -> 1.004 -> 1) on pointerup,
 * guaranteeing a crisp physical bounce even on ultra-fast 40ms taps.
 */
export function initFluidTactilePress(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};

  // Pre-compute 14 analytical spring rebound samples from 0.94 -> 1.00 (stiffness=430, damping=16.5, zeta≈0.40)
  const { omega, zeta } = toOmegaZeta({ stiffness: 430, damping: 16.5, mass: 1, precision: 0.001 });
  const totalSec = 0.42;
  const steps = 14;
  const reboundFrames: Keyframe[] = [];
  const sim: AnalyticalSpring = { x: 0.94, v: 0 };
  const dt = totalSec / steps;
  reboundFrames.push({ scale: '0.94', offset: 0 });
  for (let i = 1; i <= steps; i++) {
    stepAnalyticalSpring(sim, 1, omega, zeta, dt, 0.0005);
    const val = i === steps ? 1 : sim.x;
    reboundFrames.push({
      scale: val.toFixed(4),
      offset: Number((i / steps).toFixed(4)),
    });
  }

  let pressedEl: HTMLElement | null = null;
  const activeAnims = new WeakMap<HTMLElement, Animation>();

  const cancelAnim = (el: HTMLElement) => {
    const prev = activeAnims.get(el);
    if (prev) {
      prev.cancel();
      activeAnims.delete(el);
    }
  };

  const releaseSpring = (el: HTMLElement, bounce: boolean) => {
    cancelAnim(el);
    if (!el.isConnected || typeof el.animate !== 'function') return;
    const frames = bounce
      ? reboundFrames
      : [{ scale: '0.96' }, { scale: '1' }];
    const anim = el.animate(frames, {
      duration: bounce ? totalSec * 1000 : 180,
      easing: bounce ? 'linear' : 'cubic-bezier(0.16, 1, 0.3, 1)',
    });
    activeAnims.set(el, anim);
    const cleanup = () => {
      if (activeAnims.get(el) === anim) {
        activeAnims.delete(el);
      }
    };
    anim.onfinish = cleanup;
    anim.oncancel = cleanup;
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const target = (e.target as Element | null)?.closest?.(TACTILE_SPRING_BTN_SELECTOR) as HTMLElement | null;
    if (!target) return;
    if ((target as HTMLButtonElement).disabled || target.getAttribute('aria-disabled') === 'true') return;

    pressedEl = target;
    cancelAnim(target);
    if (typeof target.animate === 'function') {
      const anim = target.animate(
        [{ scale: '1' }, { scale: '0.94' }],
        {
          duration: 95,
          easing: 'cubic-bezier(0.2, 0, 0, 1)',
          fill: 'forwards',
        },
      );
      activeAnims.set(target, anim);
    }
  };

  const onPointerUp = () => {
    if (!pressedEl) return;
    const el = pressedEl;
    pressedEl = null;
    releaseSpring(el, true);
  };

  const onPointerCancel = () => {
    if (!pressedEl) return;
    const el = pressedEl;
    pressedEl = null;
    releaseSpring(el, false);
  };

  window.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
  window.addEventListener('pointerup', onPointerUp, { passive: true, capture: true });
  window.addEventListener('pointercancel', onPointerCancel, { passive: true, capture: true });
  window.addEventListener('blur', onPointerCancel, { passive: true });

  return () => {
    window.removeEventListener('pointerdown', onPointerDown, { capture: true });
    window.removeEventListener('pointerup', onPointerUp, { capture: true });
    window.removeEventListener('pointercancel', onPointerCancel, { capture: true });
    window.removeEventListener('blur', onPointerCancel);
    if (pressedEl) {
      cancelAnim(pressedEl);
      pressedEl = null;
    }
  };
}
