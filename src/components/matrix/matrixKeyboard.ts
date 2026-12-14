import { useEffect } from 'react';
import type { PrismaDecision } from '../../council/types';

export type TriageDecisionKey = Exclude<PrismaDecision, 'unscreened'>;

export interface MatrixKeyboardState {
  activeIndex: number;
  rowIds: string[];
  autoAdvance: boolean;
}

export type MatrixKeyboardAction =
  | { type: 'move_up' }
  | { type: 'move_down' }
  | { type: 'move_first' }
  | { type: 'move_last' }
  | { type: 'select_index'; index: number }
  | { type: 'triage'; decision: TriageDecisionKey }
  | { type: 'sync_rows'; rowIds: string[] };

export interface MatrixKeyboardEffect {
  state: MatrixKeyboardState;
  triageTarget?: {
    evidenceId: string;
    decision: TriageDecisionKey;
    index: number;
  };
  movedToIndex?: number;
}

export interface EditableTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

export interface KeyboardEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | EditableTargetLike | null;
}

export function isEditableEventTarget(target: KeyboardEventLike['target']): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as EditableTargetLike;
  if (candidate.isContentEditable) return true;
  const tag = (candidate.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  const role = candidate.getAttribute?.('role');
  if (role === 'textbox' || role === 'combobox') return true;
  return false;
}

export function clampRowIndex(index: number, total: number): number {
  if (total <= 0) return -1;
  return Math.max(0, Math.min(total - 1, index));
}

export function reduceMatrixKeyboardAction(
  state: MatrixKeyboardState,
  action: MatrixKeyboardAction,
): MatrixKeyboardEffect {
  const count = state.rowIds.length;
  if (action.type === 'sync_rows') {
    const prevId = state.activeIndex >= 0 ? state.rowIds[state.activeIndex] : undefined;
    const preservedIdx = prevId ? action.rowIds.indexOf(prevId) : -1;
    const nextIndex =
      action.rowIds.length === 0
        ? -1
        : preservedIdx >= 0
          ? preservedIdx
          : clampRowIndex(state.activeIndex < 0 ? 0 : state.activeIndex, action.rowIds.length);
    return {
      state: {
        ...state,
        rowIds: action.rowIds,
        activeIndex: nextIndex,
      },
    };
  }

  if (count === 0) {
    return { state: { ...state, activeIndex: -1 } };
  }

  const current = clampRowIndex(state.activeIndex < 0 ? 0 : state.activeIndex, count);

  switch (action.type) {
    case 'move_up': {
      const nextIndex = clampRowIndex(current - 1, count);
      return {
        state: { ...state, activeIndex: nextIndex },
        movedToIndex: nextIndex,
      };
    }
    case 'move_down': {
      const nextIndex = clampRowIndex(current + 1, count);
      return {
        state: { ...state, activeIndex: nextIndex },
        movedToIndex: nextIndex,
      };
    }
    case 'move_first': {
      return {
        state: { ...state, activeIndex: 0 },
        movedToIndex: 0,
      };
    }
    case 'move_last': {
      const last = count - 1;
      return {
        state: { ...state, activeIndex: last },
        movedToIndex: last,
      };
    }
    case 'select_index': {
      const nextIndex = clampRowIndex(action.index, count);
      return {
        state: { ...state, activeIndex: nextIndex },
        movedToIndex: nextIndex,
      };
    }
    case 'triage': {
      const evidenceId = state.rowIds[current];
      const nextIndex = state.autoAdvance ? clampRowIndex(current + 1, count) : current;
      return {
        state: { ...state, activeIndex: nextIndex },
        triageTarget: {
          evidenceId,
          decision: action.decision,
          index: current,
        },
        movedToIndex: nextIndex !== current ? nextIndex : undefined,
      };
    }
  }
}

export function resolveMatrixKeyboardEvent(
  event: KeyboardEventLike,
  options?: { disabled?: boolean },
): MatrixKeyboardAction | null {
  if (options?.disabled) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (isEditableEventTarget(event.target)) return null;

  const key = event.key;
  if (key === 'ArrowDown' || key === 'j' || key === 'J') {
    return { type: 'move_down' };
  }
  if (key === 'ArrowUp' || key === 'k' || key === 'K') {
    return { type: 'move_up' };
  }
  if (key === 'Home') {
    return { type: 'move_first' };
  }
  if (key === 'End') {
    return { type: 'move_last' };
  }
  if (key === 'i' || key === 'I') {
    return { type: 'triage', decision: 'include' };
  }
  if (key === 'e' || key === 'E') {
    return { type: 'triage', decision: 'exclude' };
  }
  if (key === 'm' || key === 'M') {
    return { type: 'triage', decision: 'maybe' };
  }
  return null;
}

export interface UseMatrixKeyboardTriageOptions {
  enabled: boolean;
  rowIds: string[];
  activeIndex: number;
  autoAdvance?: boolean;
  onActiveIndexChange: (index: number) => void;
  onTriageDecision: (evidenceId: string, decision: TriageDecisionKey) => void;
}

export function useMatrixKeyboardTriage({
  enabled,
  rowIds,
  activeIndex,
  autoAdvance = true,
  onActiveIndexChange,
  onTriageDecision,
}: UseMatrixKeyboardTriageOptions): void {
  useEffect(() => {
    if (!enabled || rowIds.length === 0) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const action = resolveMatrixKeyboardEvent(event, { disabled: !enabled });
      if (!action) return;

      const result = reduceMatrixKeyboardAction(
        { activeIndex, rowIds, autoAdvance },
        action,
      );

      if (result.triageTarget || result.movedToIndex !== undefined) {
        event.preventDefault();
      }
      if (result.triageTarget) {
        onTriageDecision(result.triageTarget.evidenceId, result.triageTarget.decision);
      }
      if (result.movedToIndex !== undefined && result.movedToIndex !== activeIndex) {
        onActiveIndexChange(result.movedToIndex);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, rowIds, activeIndex, autoAdvance, onActiveIndexChange, onTriageDecision]);
}
