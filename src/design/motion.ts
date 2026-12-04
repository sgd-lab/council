import motionConfig from './motion.json';

export const COUNCIL_MOTION = {
  curves: {
    arrive: motionConfig.curves.arrive as [number, number, number, number],
    exit: motionConfig.curves.exit as [number, number, number, number],
    snap: motionConfig.curves.snap as [number, number, number, number],
  },
  durations: motionConfig.durations,
  springs: {
    tabUnderline: motionConfig.springs.tabUnderline as {
      type: 'spring';
      stiffness: number;
      damping: number;
      mass: number;
    },
    drawer: motionConfig.springs.drawer as {
      type: 'spring';
      stiffness: number;
      damping: number;
      mass: number;
    },
  },
  panelTransition: {
    initial: { opacity: 0, y: 4 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -3 },
    transition: {
      duration: motionConfig.durations.arrive,
      ease: motionConfig.curves.arrive as [number, number, number, number],
    },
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
    return Math.min(index * motionConfig.stagger.stepSec, motionConfig.stagger.maxSec);
  },
};
