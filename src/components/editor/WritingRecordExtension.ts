import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { Node as PmNode } from '@tiptap/pm/model';
import { buildAuthHeaders, getCouncilApiToken } from '../../council/apiAuth';
import type { WritingOrigin, WritingRecordEventInput } from '../../council/writingRecordTypes';

export const WRITING_RECORD_PLUGIN_KEY = new PluginKey('councilWritingRecord');
export const WRITING_RECORD_ORIGIN_META = 'councilWritingRecordOrigin';
export const WRITING_RECORD_IGNORE_META = 'councilWritingRecordIgnore';
export const WRITING_RECORD_EXTERNAL_EVENT = 'council:writing-record-event';
export const WRITING_RECORD_UPDATED_EVENT = 'council:writing-record-updated';

export interface WritingRecordOriginMeta {
  origin: WritingOrigin;
  modelId?: string;
  promptSummary?: string;
  sectionHeading?: string;
}

export interface ExternalWritingRecordEventDetail {
  sessionId: string;
  origin: WritingOrigin;
  wordsAdded: number;
  wordsDeleted?: number;
  charsAdded?: number;
  sectionHeading?: string;
  modelId?: string;
  promptSummary?: string;
  durationMs?: number;
}

/**
 * Dispatches a local writing origin event from outside TipTap typing
 * (e.g., AI chat manuscript insert/patch, STORM patch, Word Round Trip import/apply).
 */
export function recordExternalWritingOriginEvent(detail: ExternalWritingRecordEventDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<ExternalWritingRecordEventDetail>(WRITING_RECORD_EXTERNAL_EVENT, {
      detail,
    }),
  );
}

/**
 * Notifies open panels (like WritingRecordPanel) that a new batch was flushed for `sessionId`.
 */
export function notifyWritingRecordUpdated(sessionId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<{ sessionId: string }>(WRITING_RECORD_UPDATED_EVENT, {
      detail: { sessionId },
    }),
  );
}

export function countWordsFast(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charCodeAt(i);
    const isSpace = ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 160;
    if (!isSpace && !inWord) {
      inWord = true;
      count += 1;
    } else if (isSpace) {
      inWord = false;
    }
  }
  return count;
}

export interface DeltaSample {
  timestamp: number;
  origin: WritingOrigin;
  wordsAdded: number;
  wordsDeleted: number;
  charsAdded: number;
  pasteCharCount?: number;
  sectionHeading: string;
  modelId?: string;
  promptSummary?: string;
}

interface ActiveBucket {
  startedAt: number;
  lastEventAt: number;
  origin: WritingOrigin;
  wordsAdded: number;
  wordsDeleted: number;
  charsAdded: number;
  pasteCharCount: number;
  sectionHeading: string;
  modelId: string;
  promptSummary: string;
}

export interface WritingRecordCoalescerOptions {
  /** Maximum duration (ms) for a single coalesced window before rolling over. Default: 30,000 ms. */
  windowMs?: number;
  /** Idle pause threshold (ms) within a bucket to avoid inflating active duration. Default: 10,000 ms. */
  maxStepDurationMs?: number;
  /** Max queued flushed windows before oldest are merged/capped in memory. Default: 150. */
  maxQueueSize?: number;
}

/**
 * Pure in-memory coalescer that collapses high-frequency keystroke bursts into
 * compact 30-second / paragraph / same-origin delta windows (zero keystroke bloat).
 * Designed to be 100% deterministic and unit-testable without a browser DOM.
 */
export class WritingRecordCoalescer {
  private readonly windowMs: number;
  private readonly maxStepDurationMs: number;
  private readonly maxQueueSize: number;
  private active: ActiveBucket | null = null;
  private completed: WritingRecordEventInput[] = [];

  constructor(options: WritingRecordCoalescerOptions = {}) {
    this.windowMs = options.windowMs ?? 30_000;
    this.maxStepDurationMs = options.maxStepDurationMs ?? 10_000;
    this.maxQueueSize = options.maxQueueSize ?? 150;
  }

  record(sample: DeltaSample): void {
    const wordsAdded = Math.max(0, Math.floor(sample.wordsAdded));
    const wordsDeleted = Math.max(0, Math.floor(sample.wordsDeleted));
    const charsAdded = Math.max(0, Math.floor(sample.charsAdded));
    const pasteCharCount = Math.max(0, Math.floor(sample.pasteCharCount ?? 0));

    // Ignore empty no-op samples
    if (wordsAdded === 0 && wordsDeleted === 0 && charsAdded === 0 && pasteCharCount === 0) {
      return;
    }

    const sectionHeading = (sample.sectionHeading ?? '').trim().slice(0, 240);
    const modelId = (sample.modelId ?? '').trim().slice(0, 120);
    const promptSummary = (sample.promptSummary ?? '').trim().slice(0, 300);
    const ts = Number.isFinite(sample.timestamp) ? Math.floor(sample.timestamp) : Date.now();

    const canMerge =
      this.active !== null &&
      this.active.origin === sample.origin &&
      this.active.sectionHeading === sectionHeading &&
      this.active.modelId === modelId &&
      this.active.promptSummary === promptSummary &&
      // Never merge separate paste/AI/import bursts across > 3s so discrete pastes stay clear
      (sample.origin === 'typed'
        ? ts - this.active.startedAt < this.windowMs
        : ts - this.active.lastEventAt <= 3_000);

    if (canMerge && this.active) {
      this.active.wordsAdded += wordsAdded;
      this.active.wordsDeleted += wordsDeleted;
      this.active.charsAdded += charsAdded;
      this.active.pasteCharCount += pasteCharCount;
      this.active.lastEventAt = Math.max(this.active.lastEventAt, ts);
      return;
    }

    if (this.active) {
      this.sealActiveBucket();
    }

    this.active = {
      startedAt: ts,
      lastEventAt: ts,
      origin: sample.origin,
      wordsAdded,
      wordsDeleted,
      charsAdded,
      pasteCharCount,
      sectionHeading,
      modelId,
      promptSummary,
    };
  }

  private sealActiveBucket(): void {
    if (!this.active) return;
    const b = this.active;
    this.active = null;

    const rawSpan = Math.max(0, b.lastEventAt - b.startedAt);
    // Active typing window gets at least 2s floor if multiple edits occurred or words added
    const durationMs =
      rawSpan > 0
        ? Math.min(this.windowMs, rawSpan + Math.min(2_000, this.maxStepDurationMs))
        : b.origin === 'typed'
          ? 2_000
          : 1_000;

    const event: WritingRecordEventInput = {
      createdAt: b.startedAt,
      durationMs,
      origin: b.origin,
      wordsAdded: b.wordsAdded,
      wordsDeleted: b.wordsDeleted,
      charsAdded: b.charsAdded,
      pasteCharCount: b.pasteCharCount > 0 ? b.pasteCharCount : undefined,
      sectionHeading: b.sectionHeading,
      modelId: b.modelId,
      promptSummary: b.promptSummary,
      contentSha256: '',
    };

    this.completed.push(event);
    if (this.completed.length > this.maxQueueSize) {
      this.completed.splice(0, this.completed.length - this.maxQueueSize);
    }
  }

  /**
   * Closes any active bucket and drains all pending delta windows ready for batch POST.
   */
  drain(): WritingRecordEventInput[] {
    if (this.active) {
      this.sealActiveBucket();
    }
    if (this.completed.length === 0) return [];
    const out = this.completed;
    this.completed = [];
    return out;
  }

  /**
   * Returns whether there is any active or queued delta waiting to be flushed.
   */
  hasPending(): boolean {
    return this.active !== null || this.completed.length > 0;
  }

  /**
   * Re-prepends unsent events if a network flush failed transiently.
   */
  requeue(events: ReadonlyArray<WritingRecordEventInput>): void {
    if (events.length === 0) return;
    this.completed = [...events, ...this.completed].slice(-this.maxQueueSize);
  }
}

function findNearestHeading(doc: PmNode, pos: number): string {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  let heading = '';
  doc.nodesBetween(0, clamped, (node) => {
    if (node.type.name === 'heading') {
      const txt = node.textContent.trim();
      if (txt) heading = txt;
    }
  });
  return heading.slice(0, 240);
}

export interface WritingRecordExtensionOptions {
  /** Active Council session ID */
  sessionId: string;
  /** Coalesce window duration (ms). Default: 30,000 ms. */
  windowMs?: number;
  /** Idle pause flush timer (ms). Default: 5,000 ms. */
  idleFlushMs?: number;
  /** Optional custom flush transport (for tests or custom batching). */
  onFlushBatch?: (sessionId: string, events: WritingRecordEventInput[], useBeacon: boolean) => void;
}

function defaultFlushTransport(
  sessionId: string,
  events: WritingRecordEventInput[],
  useBeacon: boolean,
  onFailure?: (batch: WritingRecordEventInput[]) => void,
): void {
  if (!sessionId || events.length === 0 || typeof window === 'undefined') return;
  const url = `/api/writing-record/${encodeURIComponent(sessionId)}/batch`;
  const payload = JSON.stringify({ events });

  // sendBeacon cannot attach custom Authorization headers; fall through to keepalive fetch when auth token is active.
  if (
    useBeacon &&
    !getCouncilApiToken() &&
    typeof navigator !== 'undefined' &&
    typeof navigator.sendBeacon === 'function'
  ) {
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      const queued = navigator.sendBeacon(url, blob);
      if (queued) return;
    } catch {
      // Fall through to keepalive fetch
    }
  }

  void fetch(url, {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: payload,
    keepalive: useBeacon,
  })
    .then((res) => {
      if (res.ok) {
        notifyWritingRecordUpdated(sessionId);
      } else {
        onFailure?.(events);
      }
    })
    .catch(() => {
      // Requeue failed batches so transient/offline edits are retried without disrupting editing
      onFailure?.(events);
    });
}

export const WritingRecordExtension = Extension.create<WritingRecordExtensionOptions>({
  name: 'writingRecord',

  addOptions() {
    return {
      sessionId: '',
      windowMs: 30_000,
      idleFlushMs: 5_000,
      onFlushBatch: undefined,
    };
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options;
    const coalescer = new WritingRecordCoalescer({
      windowMs: extensionOptions.windowMs ?? 30_000,
    });

    let pendingPaste: { chars: number; timestamp: number } | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let windowTimer: ReturnType<typeof setTimeout> | null = null;
    let currentSessionId = extensionOptions.sessionId;

    const clearTimers = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (windowTimer !== null) {
        clearTimeout(windowTimer);
        windowTimer = null;
      }
    };

    const flush = (useBeacon: boolean) => {
      clearTimers();
      const targetSessionId = currentSessionId || extensionOptions.sessionId;
      if (!targetSessionId) {
        coalescer.drain();
        return;
      }
      const events = coalescer.drain();
      if (events.length === 0) return;
      if (extensionOptions.onFlushBatch) {
        extensionOptions.onFlushBatch(targetSessionId, events, useBeacon);
      } else {
        defaultFlushTransport(targetSessionId, events, useBeacon, (batch) => {
          coalescer.requeue(batch);
        });
      }
    };

    const scheduleFlush = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        flush(false);
      }, extensionOptions.idleFlushMs ?? 5_000);

      if (windowTimer === null) {
        windowTimer = setTimeout(() => {
          flush(false);
        }, extensionOptions.windowMs ?? 30_000);
      }
    };

    return [
      new Plugin({
        key: WRITING_RECORD_PLUGIN_KEY,
        props: {
          handleDOMEvents: {
            paste(_view, event) {
              const clipboardText = event.clipboardData?.getData('text/plain') ?? '';
              if (clipboardText.length > 0) {
                pendingPaste = {
                  chars: clipboardText.length,
                  timestamp: Date.now(),
                };
              } else {
                pendingPaste = null;
              }
              return false;
            },
          },
        },
        appendTransaction(transactions, oldState, newState) {
          let docChanged = false;
          let ignored = false;
          let explicitMeta: WritingRecordOriginMeta | null = null;
          let isPasteTransaction = false;

          for (const tr of transactions) {
            if (tr.getMeta(WRITING_RECORD_IGNORE_META)) {
              ignored = true;
            }
            const meta = tr.getMeta(WRITING_RECORD_ORIGIN_META) as WritingRecordOriginMeta | undefined;
            if (meta && meta.origin) {
              explicitMeta = meta;
            }
            if (tr.getMeta('paste') === true || tr.getMeta('uiEvent') === 'paste') {
              isPasteTransaction = true;
            }
            if (tr.docChanged) {
              docChanged = true;
            }
          }

          if (!docChanged || ignored) return null;

          // Ignore programmatic full-document hydration (setContent with emitUpdate: false)
          const preventUpdate = transactions.some((tr) => tr.getMeta('preventUpdate') === true);
          if (preventUpdate && !explicitMeta) return null;

          const now = Date.now();
          // Determine origin first so typing uses exact enclosing-block word delta
          // (avoiding mid-word keystrokes counting as separate words), while explicit
          // AI edits and pastes capture full replaced vs inserted word counts.
          let origin: WritingOrigin = explicitMeta?.origin ?? 'typed';
          let pasteCharCount = 0;
          if (!explicitMeta) {
            const recentPaste =
              pendingPaste !== null && now - pendingPaste.timestamp <= 1_500;
            if (isPasteTransaction || recentPaste) {
              origin = 'pasted';
              pasteCharCount = pendingPaste?.chars ?? 0;
              pendingPaste = null;
            }
          }

          let wordsAdded = 0;
          let wordsDeleted = 0;
          let charsAdded = 0;

          let minOldStart = Number.POSITIVE_INFINITY;
          let maxOldEnd = -1;
          let minNewStart = Number.POSITIVE_INFINITY;
          let maxNewEnd = -1;

          for (const tr of transactions) {
            if (!tr.docChanged) continue;
            for (const step of tr.steps) {
              const stepJson = step.toJSON() as { stepType?: string };
              if (
                stepJson.stepType === 'replace' ||
                stepJson.stepType === 'replaceAround'
              ) {
                const map = step.getMap();
                map.forEach((oldStart, oldEnd, newStart, newEnd) => {
                  const safeOldStart = Math.max(0, Math.min(oldStart, oldState.doc.content.size));
                  const safeOldEnd = Math.max(safeOldStart, Math.min(oldEnd, oldState.doc.content.size));
                  const safeNewStart = Math.max(0, Math.min(newStart, newState.doc.content.size));
                  const safeNewEnd = Math.max(safeNewStart, Math.min(newEnd, newState.doc.content.size));

                  if (safeOldStart < minOldStart) minOldStart = safeOldStart;
                  if (safeOldEnd > maxOldEnd) maxOldEnd = safeOldEnd;
                  if (safeNewStart < minNewStart) minNewStart = safeNewStart;
                  if (safeNewEnd > maxNewEnd) maxNewEnd = safeNewEnd;

                  const insertedSlice = newState.doc.textBetween(safeNewStart, safeNewEnd, ' ');
                  if (insertedSlice.length > 0) {
                    charsAdded += insertedSlice.length;
                  }

                  if (origin !== 'typed') {
                    const removedSlice = oldState.doc.textBetween(safeOldStart, safeOldEnd, ' ');
                    wordsAdded += countWordsFast(insertedSlice);
                    wordsDeleted += countWordsFast(removedSlice);
                  }
                });
              }
            }
          }

          if (origin === 'typed' && maxOldEnd >= 0 && maxNewEnd >= 0) {
            const $oldFrom = oldState.doc.resolve(minOldStart);
            const $oldTo = oldState.doc.resolve(maxOldEnd);
            const oldBlockFrom = $oldFrom.depth >= 1 ? $oldFrom.before(1) : 0;
            const oldBlockTo = $oldTo.depth >= 1 ? $oldTo.after(1) : oldState.doc.content.size;

            const $newFrom = newState.doc.resolve(minNewStart);
            const $newTo = newState.doc.resolve(maxNewEnd);
            const newBlockFrom = $newFrom.depth >= 1 ? $newFrom.before(1) : 0;
            const newBlockTo = $newTo.depth >= 1 ? $newTo.after(1) : newState.doc.content.size;

            const oldBlockWords = countWordsFast(
              oldState.doc.textBetween(oldBlockFrom, oldBlockTo, ' '),
            );
            const newBlockWords = countWordsFast(
              newState.doc.textBetween(newBlockFrom, newBlockTo, ' '),
            );
            if (newBlockWords > oldBlockWords) {
              wordsAdded = newBlockWords - oldBlockWords;
            } else if (oldBlockWords > newBlockWords) {
              wordsDeleted = oldBlockWords - newBlockWords;
            }
          }

          // Fallback to structural length delta if text slice was empty
          if (wordsAdded === 0 && wordsDeleted === 0 && charsAdded === 0) {
            const oldLen = oldState.doc.content.size;
            const newLen = newState.doc.content.size;
            if (newLen > oldLen) {
              charsAdded = newLen - oldLen;
            }
          }

          if (wordsAdded === 0 && wordsDeleted === 0 && charsAdded === 0) {
            return null;
          }

          if (origin === 'pasted' && pasteCharCount === 0) {
            pasteCharCount = charsAdded;
          }

          const sectionHeading =
            explicitMeta?.sectionHeading ??
            findNearestHeading(newState.doc, newState.selection.from);

          coalescer.record({
            timestamp: now,
            origin,
            wordsAdded,
            wordsDeleted,
            charsAdded,
            pasteCharCount,
            sectionHeading,
            modelId: explicitMeta?.modelId,
            promptSummary: explicitMeta?.promptSummary,
          });

          scheduleFlush();
          return null;
        },
        view() {
          const handleVisibilityChange = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
              flush(true);
            }
          };

          const handleBeforeUnload = () => {
            flush(true);
          };

          const handleExternalEvent = (event: Event) => {
            const custom = event as CustomEvent<ExternalWritingRecordEventDetail>;
            const detail = custom.detail;
            if (!detail || !detail.sessionId) return;
            const activeSid = currentSessionId || extensionOptions.sessionId;
            if (detail.sessionId !== activeSid) return;

            coalescer.record({
              timestamp: Date.now(),
              origin: detail.origin,
              wordsAdded: detail.wordsAdded,
              wordsDeleted: detail.wordsDeleted ?? 0,
              charsAdded: detail.charsAdded ?? detail.wordsAdded * 6,
              sectionHeading: detail.sectionHeading ?? '',
              modelId: detail.modelId ?? '',
              promptSummary: detail.promptSummary ?? '',
            });
            // Flush external AI / import bursts promptly so WritingRecordPanel reflects them quickly
            flush(false);
          };

          if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', handleVisibilityChange);
          }
          if (typeof window !== 'undefined') {
            window.addEventListener('beforeunload', handleBeforeUnload);
            window.addEventListener(WRITING_RECORD_EXTERNAL_EVENT, handleExternalEvent);
          }

          return {
            update() {
              if (extensionOptions.sessionId && extensionOptions.sessionId !== currentSessionId) {
                flush(false);
                currentSessionId = extensionOptions.sessionId;
              }
            },
            destroy() {
              if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', handleVisibilityChange);
              }
              if (typeof window !== 'undefined') {
                window.removeEventListener('beforeunload', handleBeforeUnload);
                window.removeEventListener(WRITING_RECORD_EXTERNAL_EVENT, handleExternalEvent);
              }
              flush(true);
            },
          };
        },
      }),
    ];
  },
});
