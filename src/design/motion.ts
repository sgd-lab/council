import motionConfig from './motion.json';

export interface SpringSpec {
  type: 'spring';
  stiffness: number;
  damping: number;
  mass: number;
}

export const springSnappy: SpringSpec = motionConfig.springSnappy as SpringSpec;
export const springTactile: SpringSpec = motionConfig.springTactile as SpringSpec;
export const springDrawer: SpringSpec = motionConfig.springDrawer as SpringSpec;
export const easeEditorial = motionConfig.easeEditorial as [number, number, number, number];
export const staggerFast: number = motionConfig.staggerFast;
export const pressScale: number = motionConfig.pressScale;

export const COUNCIL_MOTION = {
  springSnappy,
  springTactile,
  springDrawer,
  easeEditorial,
  staggerFast,
  pressScale,
  curves: {
    arrive: motionConfig.curves.arrive as [number, number, number, number],
    exit: motionConfig.curves.exit as [number, number, number, number],
    snap: motionConfig.curves.snap as [number, number, number, number],
  },
  durations: motionConfig.durations,
  springs: {
    tabUnderline: motionConfig.springs.tabUnderline as SpringSpec,
    drawer: motionConfig.springs.drawer as SpringSpec,
    tactile: motionConfig.springs.tactile as SpringSpec,
  },
  panelTransition: {
    initial: { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -4 },
    transition: {
      duration: motionConfig.durations.arrive,
      ease: easeEditorial,
    },
  },
  viewTransition: {
    initial: { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -4 },
    transition: {
      duration: motionConfig.durations.arrive,
      ease: easeEditorial,
    },
  },
  messageEnter: {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: {
      duration: 0.22,
      ease: easeEditorial,
    },
  },
  popoverSpring: {
    initial: { opacity: 0, y: 6, scale: 0.97 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: { opacity: 0, y: 4, scale: 0.98 },
    transition: springSnappy,
  },
  tactileTap: {
    scale: pressScale,
  },
  pieceSquash: {
    scaleX: motionConfig.squash.scaleX,
    scaleY: motionConfig.squash.scaleY,
    transition: {
      duration: motionConfig.durations.squash,
      ease: motionConfig.curves.snap as [number, number, number, number],
    },
  },
  staggerDelay(index: number): number {
    return Math.min(Math.max(0, index) * motionConfig.stagger.stepSec, motionConfig.stagger.maxSec);
  },
  cardStaggerDelay(index: number): number {
    return Math.min(
      Math.max(0, index) * motionConfig.staggerCard.stepSec,
      motionConfig.staggerCard.maxSec,
    );
  },
  crossfade: {
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0 },
    transition: {
      duration: motionConfig.durations.crossfade,
      ease: easeEditorial,
    },
  },
  scrollReveal: {
    initial: { opacity: 0, y: 12 },
    whileInView: { opacity: 1, y: 0 },
    viewport: { once: true, amount: 0.12 as const },
    transition: {
      duration: 0.26,
      ease: easeEditorial,
    },
  },
};
