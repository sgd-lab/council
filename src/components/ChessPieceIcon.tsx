import { memo } from 'react';
import type { ChessPiece, MemberState } from '../council/types';

interface ChessPieceIconProps {
  piece: ChessPiece;
  className?: string;
}

export const ChessPieceIcon = memo(function ChessPieceIcon({ piece, className = 'w-4 h-4' }: ChessPieceIconProps) {
  switch (piece) {
    case 'king':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M12 3v4" />
          <path d="M10 5h4" />
          <path d="M7.5 11.5C7.5 9 9.5 7.5 12 7.5s4.5 1.5 4.5 4c0 2-1.2 3.5-2 4.5h-5c-.8-1-2-2.5-2-4.5Z" />
          <path d="M7 18.5h10" />
          <path d="M6 21h12" />
        </svg>
      );
    case 'queen':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M5 9l3.5 7h7L19 9l-4 3-3-5-3 5-4-3Z" />
          <circle cx="5" cy="7.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="12" cy="5.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="19" cy="7.5" r="1" fill="currentColor" stroke="none" />
          <path d="M7 18.5h10" />
          <path d="M6 21h12" />
        </svg>
      );
    case 'rook':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M6.5 5h2.5v2h2V5h2v2h2V5h2.5v4.5l-1.5 1.5v5.5h-8V11L6.5 9.5V5Z" />
          <path d="M7 18.5h10" />
          <path d="M6 21h12" />
        </svg>
      );
    case 'knight':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M16.5 16.5H8.5c.4-2.8 2.2-4 2.8-5.5L8 12l-1.5-2.2 3.2-3.3L10 4.5l2.5 1.5c2.7.5 4.5 2.7 4.5 6.2 0 1.8-.2 3-.5 4.3Z" />
          <path d="M7 18.5h10" />
          <path d="M6 21h12" />
        </svg>
      );
    case 'bishop':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <circle cx="12" cy="4.5" r="1.2" />
          <path d="M12 6c-2.8 2-4 4.5-4 7 0 1.4.6 2.5 1.5 3.5h5c.9-1 1.5-2.1 1.5-3.5 0-2.5-1.2-5-4-7Z" />
          <path d="M10.5 10.5l3 3" />
          <path d="M7 18.5h10" />
          <path d="M6 21h12" />
        </svg>
      );
    case 'pawn':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <circle cx="12" cy="7.5" r="2.75" />
          <path d="M9.5 11.5h5l1 5H8.5l1-5Z" />
          <path d="M7 18.5h10" />
          <path d="M6 21h12" />
        </svg>
      );
    case 'sentinel':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 7.5V12l3 2" />
        </svg>
      );
    case 'scribe':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M19 5c-4.5.5-8.5 3.5-10.5 8.5L7 19l5.5-1.5C17.5 15.5 20 11 19 5Z" />
          <path d="M7 19l5-5" />
        </svg>
      );
  }
});

export function getStateMeta(state: MemberState): {
  label: string;
  glyph: string;
  textClass: string;
} {
  switch (state) {
    case 'working':
      return { label: 'Working', glyph: '◆', textClass: 'text-cobalt' };
    case 'waiting':
      return { label: 'Waiting', glyph: '○', textClass: 'text-ink-muted' };
    case 'stopped':
      return { label: 'Stopped', glyph: '‖', textClass: 'text-ink-secondary' };
    case 'stalled':
      return { label: 'Stalled', glyph: '△!', textClass: 'text-ochre' };
    case 'killed':
      return { label: 'Retired', glyph: '×', textClass: 'text-carmine' };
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
