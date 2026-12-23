import { memo } from 'react';
import type { ChessPiece, MemberState } from '../council/types';
import {
  AnimatedTopologyStarIcon,
  ArchPawnIcon,
  ArticleDraftIcon,
  CastleTurretIcon,
  ChessBishopIcon,
  ChessQueenIcon,
  FeatherQuillIcon,
  GeoKnightIcon,
  PenNibIcon,
  SentinelEyeIcon,
} from './icons';

interface ChessPieceIconProps {
  piece: ChessPiece;
  className?: string;
  /** Optional activity hint so King animates while working and Rook/Scribe switch to writing glyphs. */
  activity?: 'idle' | 'working' | 'writing';
}

export const ChessPieceIcon = memo(function ChessPieceIcon({
  piece,
  className = 'w-4 h-4',
  activity = 'idle',
}: ChessPieceIconProps) {
  switch (piece) {
    case 'king':
      // A1-L: Animated Topology Star Orchestrator Hub
      return <AnimatedTopologyStarIcon active={activity !== 'idle'} className={className} />;
    case 'queen':
      // A2-C: Tabler Chess Queen
      return <ChessQueenIcon className={className} />;
    case 'rook':
      // A3-D (Castle Turret while working) / A3-F (Article Draft while writing)
      return activity === 'writing' ? (
        <ArticleDraftIcon className={className} />
      ) : (
        <CastleTurretIcon className={className} />
      );
    case 'knight':
      // A4-B: Bespoke Geometric Arrow Scout
      return <GeoKnightIcon className={className} />;
    case 'bishop':
      // A5-C: Tabler Chess Bishop
      return <ChessBishopIcon className={className} />;
    case 'pawn':
      // A6-A: Bespoke Architectural Pawn
      return <ArchPawnIcon className={className} />;
    case 'sentinel':
      // A7-K: Iconoir Clean Watch Eye
      return <SentinelEyeIcon className={className} />;
    case 'scribe':
      // A8-D (Minimal Feather Quill) / A8-L (Crisp Pen Nib while writing)
      return activity === 'writing' ? (
        <PenNibIcon className={className} />
      ) : (
        <FeatherQuillIcon className={className} />
      );
  }
});

/**
 * AgentStateIcon (12.10 · Set B — Linear-Style Precision Rings)
 * Replaces raw Unicode state glyphs (◆ ○ ‖ △! ×) with uniform circular vector rings.
 */
export const AgentStateIcon = memo(function AgentStateIcon({
  state,
  className = 'w-3.5 h-3.5',
}: {
  state: MemberState;
  className?: string;
}) {
  switch (state) {
    case 'working':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} text-signal-active`} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" opacity="0.25" />
          <path
            d="M12 3.5A8.5 8.5 0 0 1 20.5 12"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="council-spin-origin"
          />
          <circle cx="12" cy="12" r="3" fill="currentColor" />
        </svg>
      );
    case 'waiting':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} text-ink-muted`} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" strokeDasharray="2.5 3" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" opacity="0.5" />
        </svg>
      );
    case 'stopped':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} text-ink-secondary`} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" />
          <rect x="8.8" y="8.8" width="6.4" height="6.4" rx="1" fill="currentColor" />
        </svg>
      );
    case 'stalled':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} text-signal-warn`} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" />
          <path d="M12 7.5v5.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="12" cy="16" r="1.1" fill="currentColor" />
        </svg>
      );
    case 'killed':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} text-signal-error`} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" opacity="0.45" />
          <path d="M8.5 12h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
  }
});

export const MemberStateIcon = AgentStateIcon;

export function getStateMeta(state: MemberState): {
  label: string;
  glyph: string;
  textClass: string;
} {
  switch (state) {
    case 'working':
      return { label: 'Working', glyph: '', textClass: 'text-signal-active' };
    case 'waiting':
      return { label: 'Waiting', glyph: '', textClass: 'text-ink-muted' };
    case 'stopped':
      return { label: 'Stopped', glyph: '', textClass: 'text-ink-secondary' };
    case 'stalled':
      return { label: 'Stalled', glyph: '', textClass: 'text-signal-warn' };
    case 'killed':
      return { label: 'Retired', glyph: '', textClass: 'text-signal-error' };
  }
}

export function getPieceLabel(piece: ChessPiece): string {
  switch (piece) {
    case 'king':
      return 'King · Chair';
    case 'queen':
      return 'Queen · Strategist';
    case 'rook':
      return 'Rook · Author';
    case 'knight':
      return 'Knight · Scout';
    case 'bishop':
      return 'Bishop · Auditor';
    case 'pawn':
      return 'Pawn · Extractor';
    case 'sentinel':
      return 'Sentinel · Monitor';
    case 'scribe':
      return 'Scribe · Narrator';
  }
}
