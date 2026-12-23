import React, { memo, useEffect, useState } from 'react';
import {
  ReasoningBrainIcon,
  ReasoningHeadCircuitIcon,
  ReasoningSpiralIcon,
  StudioMicIcon,
  type CouncilIconProps,
} from './CouncilIcons';

/**
 * AnimatedReasoningIcon (S5-F -> S5-C -> S5-B)
 * Cycles smoothly across Spiral (thinking), HeadCircuit (structured thought),
 * and Brain (deep synthesis) while active so long reasoning steps never look frozen.
 */
export interface AnimatedReasoningIconProps extends CouncilIconProps {
  active?: boolean;
  /** Interval in milliseconds between icon phases while active. Defaults to 2400ms. */
  intervalMs?: number;
}

export const AnimatedReasoningIcon = memo(function AnimatedReasoningIcon({
  active = true,
  intervalMs = 2400,
  className = 'w-4 h-4',
  size,
  ...props
}: AnimatedReasoningIconProps) {
  const [phase, setPhase] = useState<0 | 1 | 2>(active ? 0 : 1);

  useEffect(() => {
    if (!active) {
      setPhase(1);
      return;
    }
    setPhase(0);
    const id = window.setInterval(() => {
      setPhase((prev) => ((prev + 1) % 3) as 0 | 1 | 2);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [active, intervalMs]);

  if (!active) {
    return <ReasoningHeadCircuitIcon className={className} size={size} {...props} />;
  }

  return (
    <span
      className={`council-reasoning-cycle relative inline-flex items-center justify-center shrink-0 ${className}`}
      aria-hidden="true"
    >
      <ReasoningSpiralIcon
        className={`w-full h-full transition-all duration-300 ${
          phase === 0 ? 'opacity-100 scale-100 council-spin-slow' : 'opacity-0 scale-75 absolute inset-0'
        }`}
        size={size}
        {...props}
      />
      <ReasoningHeadCircuitIcon
        className={`w-full h-full transition-all duration-300 ${
          phase === 1 ? 'opacity-100 scale-100 council-breathe' : 'opacity-0 scale-75 absolute inset-0'
        }`}
        size={size}
        {...props}
      />
      <ReasoningBrainIcon
        className={`w-full h-full transition-all duration-300 ${
          phase === 2 ? 'opacity-100 scale-100 council-breathe' : 'opacity-0 scale-75 absolute inset-0'
        }`}
        size={size}
        {...props}
      />
    </span>
  );
});

/**
 * LiveVoiceWaveformIcon (S9-B Studio Mic idle -> S9-A audio-reactive waveform when recording)
 * Subscribes to Council's VoiceLevelBus when provided so the 5 bars dynamically rise
 * when the user speaks and settle flat when silent.
 */
export interface VoiceLevelBusLike {
  readonly history?: Float32Array;
  readonly getLatest: () => number;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface LiveVoiceWaveformIconProps extends CouncilIconProps {
  recording?: boolean;
  levelBus?: VoiceLevelBusLike | null;
  level?: number;
}

const BAR_WEIGHTS = [0.55, 0.9, 1.15, 0.85, 0.5];

export const LiveVoiceWaveformIcon = memo(function LiveVoiceWaveformIcon({
  recording = false,
  levelBus,
  level: staticLevel,
  className = 'w-4 h-4',
  size,
  ...props
}: LiveVoiceWaveformIconProps) {
  const [liveLevel, setLiveLevel] = useState(0);

  useEffect(() => {
    if (!recording || !levelBus) {
      setLiveLevel(0);
      return;
    }
    return levelBus.subscribe(() => {
      const next = levelBus.getLatest();
      setLiveLevel(Number.isFinite(next) ? Math.max(0, Math.min(1, next)) : 0);
    });
  }, [recording, levelBus]);

  if (!recording) {
    return <StudioMicIcon className={className} size={size} {...props} />;
  }

  const effectiveLevel = staticLevel ?? liveLevel;
  const isSpeaking = effectiveLevel > 0.04;

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      width={size}
      height={size}
      className={`${className} council-voice-wave`}
      aria-hidden="true"
      {...props}
    >
      {BAR_WEIGHTS.map((weight, idx) => {
        const x = 4 + idx * 4;
        // When silent, bars stay calm and minimal; when speaking, bars scale dynamically with voice amplitude
        const amplitude = isSpeaking
          ? Math.min(8.5, 2 + effectiveLevel * 9.5 * weight)
          : 1.5 + (idx === 2 ? 0.6 : 0);
        const y1 = (12 - amplitude).toFixed(2);
        const y2 = (12 + amplitude).toFixed(2);
        return (
          <line
            key={x}
            x1={x}
            y1={y1}
            x2={x}
            y2={y2}
            className="transition-[y1,y2] duration-75 ease-out"
          />
        );
      })}
    </svg>
  );
});

/**
 * AnimatedTopologyStarIcon (S17-H Citation Graph & A1-L King · Chair Orchestrator)
 * Animates the orbital satellite nodes and radial spokes cleanly (spin + breathing pulse)
 * when active or hovered.
 */
export interface AnimatedTopologyStarIconProps extends CouncilIconProps {
  active?: boolean;
}

export const AnimatedTopologyStarIcon = memo(function AnimatedTopologyStarIcon({
  active = false,
  className = 'w-4 h-4',
  size,
  ...props
}: AnimatedTopologyStarIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={`council-topo-star ${active ? 'council-topo-star--active' : ''} ${className}`}
      aria-hidden="true"
      {...props}
    >
      <g className="council-topo-orbit">
        {/* Radial spokes */}
        <path className="council-topo-spokes" d="M12 6v4" />
        <path className="council-topo-spokes" d="M12 14v4" />
        <path className="council-topo-spokes" d="M6.8 9l3.5 2" />
        <path className="council-topo-spokes" d="M13.7 13l3.5 2" />
        <path className="council-topo-spokes" d="M17.2 9l-3.5 2" />
        <path className="council-topo-spokes" d="M10.3 13l-3.5 2" />
        {/* 6 outer satellite nodes */}
        <circle className="council-topo-node council-topo-n1" cx="12" cy="4.2" r="1.75" />
        <circle className="council-topo-node council-topo-n2" cx="18.8" cy="8.1" r="1.75" />
        <circle className="council-topo-node council-topo-n3" cx="18.8" cy="15.9" r="1.75" />
        <circle className="council-topo-node council-topo-n4" cx="12" cy="19.8" r="1.75" />
        <circle className="council-topo-node council-topo-n5" cx="5.2" cy="15.9" r="1.75" />
        <circle className="council-topo-node council-topo-n6" cx="5.2" cy="8.1" r="1.75" />
      </g>
      {/* Center orchestrator core */}
      <circle
        className="council-topo-core"
        cx="12"
        cy="12"
        r="2.2"
        fill="currentColor"
        fillOpacity="0.18"
      />
    </svg>
  );
});
