import type { ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { COUNCIL_MOTION } from '../../design/motion';
import { cn } from '../../lib/utils';

export interface CrossfadePanelProps {
  /** Key identifying the active panel content; triggers 150ms opacity crossfade on change. */
  activeKey: string;
  className?: string;
  children: ReactNode;
}

/**
 * Smooth 150ms opacity crossfade wrapper for switching between tab panels
 * without jarring layout pop or flicker. Respects prefers-reduced-motion.
 */
export function CrossfadePanel({ activeKey, className, children }: CrossfadePanelProps) {
  const prefersReduced = useReducedMotion();
  const duration = prefersReduced ? 0 : COUNCIL_MOTION.durations.crossfade;

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={activeKey}
        data-slot="crossfade-panel"
        initial={prefersReduced ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={prefersReduced ? { opacity: 1 } : { opacity: 0 }}
        transition={{ duration, ease: COUNCIL_MOTION.easeEditorial }}
        className={cn('min-w-0', className)}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

export interface ScrollRevealProps {
  className?: string;
  /** Optional entrance delay in seconds. Defaults to 0. */
  delaySec?: number;
  /** Vertical travel in pixels on reveal. Defaults to 10. */
  offsetY?: number;
  children: ReactNode;
}

/**
 * Viewport-triggered subtle fade + upward entrance for below-the-fold sections.
 * Fires once (`viewport.once = true`) and keeps content immediately accessible under reduced motion.
 */
export function ScrollReveal({
  className,
  delaySec = 0,
  offsetY = 10,
  children,
}: ScrollRevealProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return (
      <div data-slot="scroll-reveal" className={className}>
        {children}
      </div>
    );
  }

  return (
    <motion.div
      data-slot="scroll-reveal"
      initial={{ opacity: 0, y: offsetY }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.08 }}
      transition={{
        duration: 0.26,
        delay: Math.max(0, delaySec),
        ease: COUNCIL_MOTION.easeEditorial,
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export interface StaggerGroupProps {
  className?: string;
  children: ReactNode;
}

/**
 * Semantic grouping container for 50ms staggered card arrival.
 */
export function StaggerGroup({ className, children }: StaggerGroupProps) {
  return (
    <div data-slot="stagger-group" className={className}>
      {children}
    </div>
  );
}

export interface StaggerItemProps {
  /** Zero-based index determining the 50ms staggered entrance delay. */
  index: number;
  className?: string;
  children: ReactNode;
}

/**
 * Individual card entrance wrapper using the canonical 50ms stagger cadence (capped at 400ms).
 * Uses compositor-only transform + opacity and honors prefers-reduced-motion.
 */
export function StaggerItem({ index, className, children }: StaggerItemProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return (
      <div data-slot="stagger-item" className={className}>
        {children}
      </div>
    );
  }

  return (
    <motion.div
      data-slot="stagger-item"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.24,
        delay: COUNCIL_MOTION.cardStaggerDelay(index),
        ease: COUNCIL_MOTION.easeEditorial,
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}
