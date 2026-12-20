import { memo, useEffect, useState } from 'react';

export interface ElapsedTickerProps {
  startTime?: string | number | null;
  className?: string;
}

function computeElapsedSeconds(startMs: number): number {
  if (!Number.isFinite(startMs) || startMs <= 0) return 0;
  return Math.max(0, Math.floor((Date.now() - startMs) / 1000));
}

function parseStartMs(startTime?: string | number | null): number {
  if (typeof startTime === 'number' && Number.isFinite(startTime) && startTime > 0) {
    return startTime;
  }
  if (typeof startTime === 'string' && startTime.trim()) {
    const parsed = Date.parse(startTime);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return Date.now();
}

export function formatElapsedSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (mins < 60) return `${mins}m ${String(rem).padStart(2, '0')}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${String(mins % 60).padStart(2, '0')}m`;
}

/**
 * Isolated 1-second timer leaf so long chat feeds never re-render every second (C-28).
 * Anchors to persisted `startedAt` so page refreshes preserve elapsed duration (C-32).
 */
export const ElapsedTicker = memo(function ElapsedTicker({
  startTime,
  className,
}: ElapsedTickerProps) {
  const [anchorMs, setAnchorMs] = useState<number>(() => parseStartMs(startTime));
  const [elapsedSec, setElapsedSec] = useState<number>(() =>
    computeElapsedSeconds(parseStartMs(startTime)),
  );

  useEffect(() => {
    const nextAnchor = parseStartMs(startTime);
    setAnchorMs(nextAnchor);
    setElapsedSec(computeElapsedSeconds(nextAnchor));
  }, [startTime]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsedSec(computeElapsedSeconds(anchorMs));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [anchorMs]);

  return (
    <span className={className ?? 'font-mono tabular-nums'} data-testid="elapsed-ticker">
      {formatElapsedSeconds(elapsedSec)}
    </span>
  );
});
