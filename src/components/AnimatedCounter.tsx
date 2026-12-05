import { memo, useEffect } from 'react';
import { motion, useReducedMotion, useSpring, useTransform } from 'motion/react';

export interface AnimatedCounterProps {
  value: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

export const AnimatedCounter = memo(function AnimatedCounter({
  value,
  prefix = '',
  suffix = '',
  className = '',
}: AnimatedCounterProps) {
  const prefersReduced = useReducedMotion();
  const spring = useSpring(value, {
    stiffness: 340,
    damping: 32,
    mass: 0.7,
  });

  const display = useTransform(spring, (latest) => `${prefix}${Math.round(latest).toLocaleString()}${suffix}`);

  useEffect(() => {
    if (prefersReduced) {
      spring.jump(value);
    } else {
      spring.set(value);
    }
  }, [value, prefersReduced, spring]);

  if (prefersReduced) {
    return (
      <span className={`tabular-nums ${className}`}>
        {prefix}
        {Math.round(value).toLocaleString()}
        {suffix}
      </span>
    );
  }

  return <motion.span className={`tabular-nums ${className}`}>{display}</motion.span>;
});
