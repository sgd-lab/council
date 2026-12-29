import { memo, useEffect } from 'react';
import { motion, useReducedMotion, useSpring, useTransform } from 'motion/react';

export interface AnimatedCounterProps {
  value: number;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  className?: string;
}

function formatCounterValue(val: number, decimals: number): string {
  if (!Number.isFinite(val)) return '0';
  if (decimals > 0) {
    return val.toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }
  return Math.round(val).toLocaleString();
}

export const AnimatedCounter = memo(function AnimatedCounter({
  value,
  prefix = '',
  suffix = '',
  decimals = 0,
  className = '',
}: AnimatedCounterProps) {
  const prefersReduced = useReducedMotion();
  const spring = useSpring(value, {
    stiffness: 340,
    damping: 32,
    mass: 0.7,
  });

  const display = useTransform(
    spring,
    (latest) => `${prefix}${formatCounterValue(latest, decimals)}${suffix}`,
  );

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
        {formatCounterValue(value, decimals)}
        {suffix}
      </span>
    );
  }

  return <motion.span className={`tabular-nums ${className}`}>{display}</motion.span>;
});
