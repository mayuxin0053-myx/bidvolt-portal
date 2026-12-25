import React, { useEffect, useRef, useState } from 'react';

const MORPH_WORDS = ['智能写标书', '智能审标书', '严核废标项', '秒配企业库'] as const;

const INITIAL_DWELL_MS = 1800;
const CYCLE_INTERVAL_MS = 2300;
const MORPH_DURATION_MS = 720;

interface HomeHeroHeadlineProps {
  paused?: boolean;
}

/**
 * Homepage Hero Headline:
 * 1) Line-by-line upward curtain reveal (Line 1 H1 -> +150ms -> Line 2 Subtitle, pure exponential ease-out).
 * 2) Long-dwell Optical Liquid Morph on the 5-char pure-Chinese core capability slot:
 *    Uses a continuous bell-enveloped SVG feColorMatrix threshold (identity at t=0 and t=1 for zero subpixel pop,
 *    crisp stroke-preserving liquid fusion at t=0.5) driven at 60/120Hz via rAF with zero per-frame React re-renders.
 */
export const HomeHeroHeadline: React.FC<HomeHeroHeadlineProps> = ({ paused = false }) => {
  const [wordIdx, setWordIdx] = useState(0);
  const [entered, setEntered] = useState(false);

  const wordIdxRef = useRef(0);
  wordIdxRef.current = wordIdx;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const slotRef = useRef<HTMLSpanElement | null>(null);
  const outSpanRef = useRef<HTMLSpanElement | null>(null);
  const inSpanRef = useRef<HTMLSpanElement | null>(null);
  const outInkRef = useRef<HTMLSpanElement | null>(null);
  const inInkRef = useRef<HTMLSpanElement | null>(null);
  const matrixRef = useRef<SVGFEColorMatrixElement | null>(null);
  const morphingRef = useRef(false);

  // Unlock Line 1 mask overflow after upward curtain entrance finishes so liquid morph blur never clips
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setEntered(true);
    }, 900);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;

    let dwellTimer = 0;
    let rafId = 0;
    let cancelled = false;

    const resetSpansToRest = (finalText: string) => {
      const slotEl = slotRef.current;
      const outEl = outSpanRef.current;
      const inEl = inSpanRef.current;
      const outInkEl = outInkRef.current;
      const matEl = matrixRef.current;
      if (slotEl) {
        slotEl.style.filter = '';
        delete slotEl.dataset.morphing;
      }
      if (matEl) {
        matEl.setAttribute('values', '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0');
      }
      if (outInkEl) {
        outInkEl.textContent = finalText;
      }
      if (outEl) {
        outEl.style.opacity = '1';
        outEl.style.filter = 'none';
        outEl.style.transform = 'none';
      }
      if (inEl) {
        inEl.style.opacity = '0';
        inEl.style.visibility = 'hidden';
        inEl.style.filter = 'none';
        inEl.style.transform = 'none';
      }
    };

    const canAnimateNow = () => {
      if (cancelled || pausedRef.current) return false;
      if (document.hidden) return false;
      if (window.scrollY > window.innerHeight * 0.55) return false;
      if (document.querySelector('dialog[open]')) return false;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return false;
      return true;
    };

    const runMorphOnce = (onDone: () => void) => {
      const slotEl = slotRef.current;
      const outEl = outSpanRef.current;
      const inEl = inSpanRef.current;
      const outInkEl = outInkRef.current;
      const inInkEl = inInkRef.current;
      const matEl = matrixRef.current;

      if (!slotEl || !outEl || !inEl || !outInkEl || !inInkEl || !matEl || !canAnimateNow()) {
        onDone();
        return;
      }

      const fromIdx = wordIdxRef.current;
      const toIdx = (fromIdx + 1) % MORPH_WORDS.length;
      const fromWord = MORPH_WORDS[fromIdx];
      const toWord = MORPH_WORDS[toIdx];

      morphingRef.current = true;
      outInkEl.textContent = fromWord;
      inInkEl.textContent = toWord;
      inEl.style.visibility = 'visible';
      inEl.style.opacity = '0';
      slotEl.dataset.morphing = 'true';
      slotEl.style.filter = 'url(#bvp-hv2-liquid-morph-filter)';

      const startTs = performance.now();

      const step = (now: number) => {
        if (cancelled) return;
        const rawT = Math.min(1, Math.max(0, (now - startTs) / MORPH_DURATION_MS));
        const u = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

        // Smooth bell envelope: 0 at t=0 and t=1 (exact identity matrix), balanced 0.445 optical threshold at t=0.5 so strokes never bloat
        const env = Math.sin(Math.PI * rawT);
        const alphaSlope = 1 + 13.5 * env;
        const alphaBias = -6.45 * env;
        matEl.setAttribute(
          'values',
          `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${alphaSlope.toFixed(3)} ${alphaBias.toFixed(3)}`,
        );

        const blurOut = 6.2 * Math.pow(u, 1.2);
        const opOut = Math.pow(Math.max(0, 1 - u), 0.52);
        outEl.style.filter = `blur(${blurOut.toFixed(2)}px)`;
        outEl.style.opacity = opOut.toFixed(3);
        outEl.style.transform = `translate3d(0, ${(-2.2 * u).toFixed(2)}px, 0) scale(${(1 - 0.02 * u).toFixed(4)})`;

        const blurIn = 6.2 * Math.pow(1 - u, 1.2);
        const opIn = Math.pow(Math.max(0, u), 0.52);
        inEl.style.filter = `blur(${blurIn.toFixed(2)}px)`;
        inEl.style.opacity = opIn.toFixed(3);
        inEl.style.transform = `translate3d(0, ${(2.2 * (1 - u)).toFixed(2)}px, 0) scale(${(0.98 + 0.02 * u).toFixed(4)})`;

        if (rawT < 1) {
          rafId = window.requestAnimationFrame(step);
        } else {
          morphingRef.current = false;
          resetSpansToRest(toWord);
          wordIdxRef.current = toIdx;
          setWordIdx(toIdx);
          onDone();
        }
      };

      rafId = window.requestAnimationFrame(step);
    };

    const scheduleNext = (delayMs: number) => {
      window.clearTimeout(dwellTimer);
      dwellTimer = window.setTimeout(() => {
        if (cancelled) return;
        if (!canAnimateNow()) {
          scheduleNext(1400);
          return;
        }
        runMorphOnce(() => {
          if (!cancelled) {
            scheduleNext(CYCLE_INTERVAL_MS - MORPH_DURATION_MS);
          }
        });
      }, delayMs);
    };

    // Wait for initial line-by-line rise (~0.85s) + 3.0s calm reading dwell before starting morph cycle
    scheduleNext(850 + INITIAL_DWELL_MS);

    return () => {
      cancelled = true;
      morphingRef.current = false;
      window.clearTimeout(dwellTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
      resetSpansToRest(MORPH_WORDS[wordIdxRef.current]);
    };
  }, []);

  const currentWord = MORPH_WORDS[wordIdx];

  return (
    <div className="bvp-hv2-headline">
      <svg className="bvp-hv2-morph-svg-defs" aria-hidden="true" focusable="false">
        <defs>
          <filter
            id="bvp-hv2-liquid-morph-filter"
            x="-20%"
            y="-28%"
            width="140%"
            height="156%"
            colorInterpolationFilters="sRGB"
          >
            <feColorMatrix
              ref={matrixRef}
              in="SourceGraphic"
              type="matrix"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0"
            />
          </filter>
        </defs>
      </svg>

      <div className={`bvp-hv2-line-mask is-main-mask${entered ? ' is-entered' : ''}`}>
        <h1
          className="bvp-hv2-aurora-title bvp-hv2-rise-line is-line-1"
          aria-label={`标书不出内网，${currentWord}`}
        >
          <span className="bvp-hv2-main-ink" aria-hidden="true">
            标书不出内网，
          </span>
          <span className="bvp-hv2-morph-slot" ref={slotRef} aria-hidden="true">
            <span className="bvp-hv2-morph-word is-out" ref={outSpanRef}>
              <span className="bvp-hv2-morph-ink" ref={outInkRef}>
                {currentWord}
              </span>
            </span>
            <span className="bvp-hv2-morph-word is-in" ref={inSpanRef}>
              <span className="bvp-hv2-morph-ink" ref={inInkRef} />
            </span>
          </span>
        </h1>
      </div>

      <div className="bvp-hv2-line-mask is-sub-mask">
        <p className="bvp-hv2-subtitle bvp-hv2-rise-line is-line-2">
          公网标讯自动拆包<span className="bvp-hv2-dot" aria-hidden="true">·</span>企业内网软硬一体投标工作站
        </p>
      </div>
    </div>
  );
};
