import {
  type ComponentPropsWithoutRef,
  type HTMLAttributes,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/utils';
import {
  clampPointerPercent,
  computeEdgeFadeState,
  type EdgeFadeState,
} from '../../design/atmosphereHelpers';

export type AtmosphereGradientVariant = 'none' | 'clean' | 'smoke' | 'halftone' | 'dither';

const GRADIENT_VARIANT_CLASS: Record<AtmosphereGradientVariant, string> = {
  none: '',
  clean: 'surface-gradient-clean',
  smoke: 'surface-gradient-smoke',
  halftone: 'surface-gradient-halftone',
  dither: 'surface-gradient-dither',
};

export interface CursorGlowSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  /** Editorial ambient gradient backdrop variant. Defaults to 'smoke'. */
  variant?: AtmosphereGradientVariant;
  /** Adds subtle inline SVG archival grain overlay (zero remote files). */
  grain?: boolean;
  /** Adds feathered structural dot-grid backdrop layer. */
  dotGrid?: boolean;
  /** Enables cursor-reactive radial ambient lighting on fine pointers. Defaults to true. */
  cursorGlow?: boolean;
  /** Spotlight radius in pixels. Defaults to 540. */
  glowRadiusPx?: number;
  children?: ReactNode;
}

/**
 * Living surface host combining calibrated editorial gradients, archival grain,
 * feathered dot-grid structure, and rAF-throttled cursor-reactive ambient light.
 * Updates CSS custom properties directly on the DOM node (zero React re-renders).
 */
export function CursorGlowSurface({
  variant = 'smoke',
  grain = true,
  dotGrid = false,
  cursorGlow = true,
  glowRadiusPx = 540,
  className,
  style,
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  children,
  ...rest
}: CursorGlowSurfaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const schedulePointerUpdate = useCallback(
    (clientX: number, clientY: number) => {
      if (!cursorGlow) return;
      pendingRef.current = { x: clientX, y: clientY };
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const el = hostRef.current;
        const coords = pendingRef.current;
        if (!el || !coords) return;
        const rect = el.getBoundingClientRect();
        const { xPct, yPct } = clampPointerPercent(coords.x, coords.y, rect);
        el.style.setProperty('--pointer-x', `${xPct}%`);
        el.style.setProperty('--pointer-y', `${yPct}%`);
        el.style.setProperty('--pointer-active', '1');
      });
    },
    [cursorGlow],
  );

  const handlePointerEnter = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (cursorGlow && e.pointerType !== 'touch') {
        schedulePointerUpdate(e.clientX, e.clientY);
      }
      onPointerEnter?.(e);
    },
    [cursorGlow, onPointerEnter, schedulePointerUpdate],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (cursorGlow && e.pointerType !== 'touch') {
        schedulePointerUpdate(e.clientX, e.clientY);
      }
      onPointerMove?.(e);
    },
    [cursorGlow, onPointerMove, schedulePointerUpdate],
  );

  const handlePointerLeave = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (cursorGlow && hostRef.current) {
        hostRef.current.style.setProperty('--pointer-active', '0');
      }
      onPointerLeave?.(e);
    },
    [cursorGlow, onPointerLeave],
  );

  const mergedStyle = {
    ...style,
    '--cursor-glow-radius': `${glowRadiusPx}px`,
  } as React.CSSProperties;

  return (
    <div
      ref={hostRef}
      data-slot="cursor-glow-surface"
      data-cursor-glow={cursorGlow ? 'true' : 'false'}
      data-atmosphere-variant={variant}
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      style={mergedStyle}
      className={cn(
        'cursor-glow-host',
        GRADIENT_VARIANT_CLASS[variant],
        grain && 'surface-grain',
        className,
      )}
      {...rest}
    >
      {dotGrid && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 surface-dot-grid opacity-80"
        />
      )}
      {cursorGlow && (
        <div aria-hidden="true" className="cursor-glow-layer" />
      )}
      <div className="relative z-[2] min-h-full w-full flex flex-col">
        {children}
      </div>
    </div>
  );
}

const EDGE_FADE_CLASS: Record<EdgeFadeState, string> = {
  none: '',
  left: 'edge-fade-left',
  right: 'edge-fade-right',
  both: 'edge-fade-both',
};

export interface EdgeFadeRowProps extends HTMLAttributes<HTMLDivElement> {
  /** Minimum overflow in pixels before showing edge mask. Defaults to 2. */
  tolerancePx?: number;
  children?: ReactNode;
}

/**
 * Horizontal scrolling container that smoothly fades its left and/or right edges
 * whenever child items overflow, eliminating abrupt clipping.
 */
export function EdgeFadeRow({
  tolerancePx = 2,
  className,
  children,
  onScroll,
  ...rest
}: EdgeFadeRowProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [fadeState, setFadeState] = useState<EdgeFadeState>('none');

  const syncFade = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const next = computeEdgeFadeState(
      el.scrollLeft,
      el.clientWidth,
      el.scrollWidth,
      tolerancePx,
    );
    setFadeState((prev) => (prev === next ? prev : next));
  }, [tolerancePx]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    syncFade();

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            syncFade();
          })
        : null;
    observer?.observe(el);

    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            syncFade();
          })
        : null;
    mutationObserver?.observe(el, { childList: true, subtree: false });

    return () => {
      observer?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [syncFade]);

  return (
    <div
      ref={scrollerRef}
      data-slot="edge-fade-row"
      data-edge-fade={fadeState}
      onScroll={(e) => {
        syncFade();
        onScroll?.(e);
      }}
      className={cn(
        'overflow-x-auto no-scrollbar',
        EDGE_FADE_CLASS[fadeState],
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

export interface InteractiveSurfaceCardProps extends ComponentPropsWithoutRef<'div'> {
  /** Surface finish: solid editorial paper, frosted glass, or fluted riddle glass. */
  surface?: 'paper' | 'glass' | 'riddle-glass';
  /** Enables a subtle local pointer highlight inside the card. Defaults to true. */
  spotlight?: boolean;
  children?: ReactNode;
}

/**
 * Tactile card surface with crisp 1px hairline border, subtle hover lift,
 * and optional local pointer spotlight using zero React state updates.
 */
export function InteractiveSurfaceCard({
  surface = 'paper',
  spotlight = true,
  className,
  style,
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  children,
  ...rest
}: InteractiveSurfaceCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const scheduleUpdate = useCallback(
    (clientX: number, clientY: number) => {
      if (!spotlight) return;
      pendingRef.current = { x: clientX, y: clientY };
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const el = cardRef.current;
        const coords = pendingRef.current;
        if (!el || !coords) return;
        const rect = el.getBoundingClientRect();
        const { xPct, yPct } = clampPointerPercent(coords.x, coords.y, rect);
        el.style.setProperty('--pointer-x', `${xPct}%`);
        el.style.setProperty('--pointer-y', `${yPct}%`);
        el.style.setProperty('--pointer-active', '1');
      });
    },
    [spotlight],
  );

  const surfaceCls =
    surface === 'glass'
      ? 'surface-glass'
      : surface === 'riddle-glass'
        ? 'surface-riddle-glass'
        : 'bg-surface border border-border shadow-[var(--shadow-sm)]';

  const mergedStyle = {
    ...style,
    '--cursor-glow-radius': '260px',
  } as React.CSSProperties;

  return (
    <div
      ref={cardRef}
      data-slot="interactive-surface-card"
      onPointerEnter={(e) => {
        if (spotlight && e.pointerType !== 'touch') {
          scheduleUpdate(e.clientX, e.clientY);
        }
        onPointerEnter?.(e);
      }}
      onPointerMove={(e) => {
        if (spotlight && e.pointerType !== 'touch') {
          scheduleUpdate(e.clientX, e.clientY);
        }
        onPointerMove?.(e);
      }}
      onPointerLeave={(e) => {
        if (spotlight && cardRef.current) {
          cardRef.current.style.setProperty('--pointer-active', '0');
        }
        onPointerLeave?.(e);
      }}
      style={mergedStyle}
      className={cn(
        'cursor-glow-host interactive-surface-card overflow-hidden rounded-xl',
        surfaceCls,
        className,
      )}
      {...rest}
    >
      {spotlight && <div aria-hidden="true" className="cursor-glow-layer" />}
      <div className="relative z-[1]">{children}</div>
    </div>
  );
}
