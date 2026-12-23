/**
 * Zero-React `<canvas>` audio level history line driven directly by `VoiceLevelBus`
 * pub/sub + refs. Never triggers React state updates at 20 Hz.
 */

import { useEffect, useRef } from 'react';
import { usePrefersReducedMotion } from '../../theme/panelAnimations';
import type { VoiceLevelBus } from '../../speech/voiceInputSession';

export interface VoiceLevelLineProps {
  readonly levelBus: VoiceLevelBus;
  readonly active: boolean;
  readonly className?: string;
  readonly height?: number;
}

export function VoiceLevelLine({
  levelBus,
  active,
  className = '',
  height = 22,
}: VoiceLevelLineProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resolveStrokeColor = () => {
      const style = window.getComputedStyle(canvas);
      return (
        style.getPropertyValue('--c-accent').trim() ||
        style.getPropertyValue('--council-accent').trim() ||
        style.color ||
        'currentColor'
      );
    };

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height || height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== width * dpr || canvas.height !== h * dpr) {
        canvas.width = width * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, h);

      const midY = h / 2;
      const stroke = resolveStrokeColor();

      // Baseline hairline
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.globalAlpha = active ? 0.2 : 0.14;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();
      ctx.restore();

      const samples = levelBus.history;
      if (!active || samples.length < 2) return;

      if (reducedMotion) {
        const latest = levelBus.getLatest();
        const barW = Math.max(4, width * Math.min(1, Math.max(0.04, latest)));
        ctx.fillStyle = stroke;
        ctx.globalAlpha = 0.85;
        ctx.fillRect(0, midY - 2, barW, 4);
        ctx.globalAlpha = 1;
        return;
      }

      const maxAmp = Math.max(2, midY - 2);
      const stepX = width / (samples.length - 1);

      ctx.beginPath();
      for (let i = 0; i < samples.length; i += 1) {
        const v = Math.min(1, Math.max(0, samples[i] ?? 0));
        const x = i * stepX;
        const y = midY - v * maxAmp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = samples.length - 1; i >= 0; i -= 1) {
        const v = Math.min(1, Math.max(0, samples[i] ?? 0));
        const x = i * stepX;
        const y = midY + v * maxAmp;
        ctx.lineTo(x, y);
      }
      ctx.closePath();

      ctx.fillStyle = stroke;
      ctx.globalAlpha = 0.18;
      ctx.fill();

      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < samples.length; i += 1) {
        const v = Math.min(1, Math.max(0, samples[i] ?? 0));
        const x = i * stepX;
        const y = midY - v * maxAmp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    };

    draw();
    const unsubscribe = levelBus.subscribe(draw);
    const resizeObserver =
      typeof ResizeObserver === 'function' ? new ResizeObserver(draw) : null;
    resizeObserver?.observe(canvas);

    return () => {
      unsubscribe();
      resizeObserver?.disconnect();
    };
  }, [active, height, levelBus, reducedMotion]);

  return (
    <canvas
      ref={canvasRef}
      data-slot="voice-level-line"
      aria-hidden="true"
      style={{ height }}
      className={`block w-full text-accent ${className}`}
    />
  );
}
