// Apple-style quintic spring scroll utility with immediate user-gesture interruption.

let activeScrollRaf = 0;
let removeInterruptListeners: (() => void) | null = null;

function cancelActiveSmoothScroll() {
  if (activeScrollRaf) {
    window.cancelAnimationFrame(activeScrollRaf);
    activeScrollRaf = 0;
  }
  if (removeInterruptListeners) {
    removeInterruptListeners();
    removeInterruptListeners = null;
  }
}

function appleQuintOut(t: number): number {
  return 1 - Math.pow(1 - t, 4.4);
}

export function smoothScrollToY(targetY: number, durationMs?: number): void {
  cancelActiveSmoothScroll();
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const clampedTarget = Math.max(0, Math.min(maxScroll, targetY));
  const startY = window.scrollY;
  const distance = clampedTarget - startY;

  if (
    Math.abs(distance) < 2
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    window.scrollTo({ top: clampedTarget, behavior: 'instant' as ScrollBehavior });
    return;
  }

  const duration = durationMs ?? Math.min(680, Math.max(380, 320 + Math.abs(distance) * 0.22));
  const startTime = performance.now();

  const onUserInterrupt = (e: Event) => {
    if (
      e.type === 'keydown'
      && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes((e as KeyboardEvent).key)
    ) {
      return;
    }
    cancelActiveSmoothScroll();
  };

  window.addEventListener('wheel', onUserInterrupt, { passive: true });
  window.addEventListener('touchstart', onUserInterrupt, { passive: true });
  window.addEventListener('keydown', onUserInterrupt, { passive: true });
  removeInterruptListeners = () => {
    window.removeEventListener('wheel', onUserInterrupt);
    window.removeEventListener('touchstart', onUserInterrupt);
    window.removeEventListener('keydown', onUserInterrupt);
  };

  const step = (now: number) => {
    const elapsed = now - startTime;
    const progress = Math.min(1, Math.max(0, elapsed / duration));
    const eased = appleQuintOut(progress);
    window.scrollTo(0, Math.round(startY + distance * eased));
    if (progress < 1) {
      activeScrollRaf = window.requestAnimationFrame(step);
    } else {
      window.scrollTo(0, clampedTarget);
      cancelActiveSmoothScroll();
    }
  };

  activeScrollRaf = window.requestAnimationFrame(step);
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
