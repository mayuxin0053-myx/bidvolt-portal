// Velocity-preserving second-order spring scroll engine with instant user-gesture interruption.

let activeScrollRaf = 0;
let currentVelocity = 0; // px/s preserved across mid-flight retargets!
let lastFrameTime = 0;
let targetScrollY = 0;
let virtualY = 0;
let removeInterruptListeners: (() => void) | null = null;

function stopScrollLoop(resetVelocity = true) {
  if (activeScrollRaf) {
    window.cancelAnimationFrame(activeScrollRaf);
    activeScrollRaf = 0;
  }
  lastFrameTime = 0;
  if (resetVelocity) {
    currentVelocity = 0;
  }
  if (removeInterruptListeners) {
    removeInterruptListeners();
    removeInterruptListeners = null;
  }
}

function bindUserInterrupt() {
  if (removeInterruptListeners) return;
  const onUserInterrupt = (e: Event) => {
    if (
      e.type === 'keydown'
      && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes((e as KeyboardEvent).key)
    ) {
      return;
    }
    stopScrollLoop(true);
  };
  window.addEventListener('wheel', onUserInterrupt, { passive: true });
  window.addEventListener('touchstart', onUserInterrupt, { passive: true });
  window.addEventListener('keydown', onUserInterrupt, { passive: true });
  removeInterruptListeners = () => {
    window.removeEventListener('wheel', onUserInterrupt);
    window.removeEventListener('touchstart', onUserInterrupt);
    window.removeEventListener('keydown', onUserInterrupt);
  };
}

export function smoothScrollToY(nextTargetY: number): void {
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const clampedTarget = Math.max(0, Math.min(maxScroll, nextTargetY));

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    stopScrollLoop(true);
    window.scrollTo({ top: clampedTarget, behavior: 'instant' as ScrollBehavior });
    return;
  }

  // If not currently animating, sync virtualY to live window.scrollY; otherwise preserve virtualY & currentVelocity!
  if (!activeScrollRaf) {
    virtualY = window.scrollY;
  }
  targetScrollY = clampedTarget;

  if (Math.abs(targetScrollY - virtualY) < 1.5 && Math.abs(currentVelocity) < 8) {
    stopScrollLoop(true);
    window.scrollTo({ top: clampedTarget, behavior: 'instant' as ScrollBehavior });
    return;
  }

  bindUserInterrupt();

  // Critically-damped / slightly plush Apple scroll spring (omega ≈ 14.5 rad/s -> k = 210, c = 28.5)
  const stiffness = 210;
  const damping = 28.5;

  const step = (now: number) => {
    activeScrollRaf = 0;
    const dt = lastFrameTime ? Math.min(0.032, Math.max(0.001, (now - lastFrameTime) / 1000)) : 1 / 60;
    lastFrameTime = now;

    const subSteps = Math.max(1, Math.ceil(dt / 0.004));
    const h = dt / subSteps;
    for (let i = 0; i < subSteps; i++) {
      const disp = virtualY - targetScrollY;
      const accel = -stiffness * disp - damping * currentVelocity;
      currentVelocity += accel * h;
      virtualY += currentVelocity * h;
    }

    const maxNow = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    targetScrollY = Math.max(0, Math.min(maxNow, targetScrollY));

    if (Math.abs(virtualY - targetScrollY) <= 0.6 && Math.abs(currentVelocity) <= 8) {
      window.scrollTo(0, Math.round(targetScrollY));
      stopScrollLoop(true);
      return;
    }

    window.scrollTo(0, Math.round(virtualY));
    activeScrollRaf = window.requestAnimationFrame(step);
  };

  if (!activeScrollRaf) {
    lastFrameTime = 0;
    activeScrollRaf = window.requestAnimationFrame(step);
  }
}

export function smoothScrollToTop(): void {
  smoothScrollToY(0);
}

export function smoothScrollToElement(
  elementOrId: HTMLElement | string | null,
  explicitOffsetPx?: number,
): void {
  const el = typeof elementOrId === 'string' ? document.getElementById(elementOrId) : elementOrId;
  if (!el) return;
  const computedMargin = parseFloat(window.getComputedStyle(el).scrollMarginTop || '0') || 0;
  const headerHeight = document.getElementById('copilot-header')?.getBoundingClientRect().height ?? 70;
  const offset = explicitOffsetPx ?? (computedMargin > 0 ? computedMargin : headerHeight + 14);
  const targetY = el.getBoundingClientRect().top + window.scrollY - offset;
  smoothScrollToY(targetY);
}
