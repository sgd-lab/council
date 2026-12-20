import type { ChatMessage, CouncilSession, ModelCatalogEntry } from '../../council/types';
import type { CompactionSummaryItem } from '../../council/longChatTypes';
import {
  MAX_VAULT_BATCH_FILES,
  MAX_VAULT_FILE_BYTES,
  validateUploadedDocumentMeta,
} from '../../council/ragCore';

export const MAX_RAW_PROMPT_BYTES = 128 * 1024;
export const CONTEXT_WARN_RATIO = 0.7;
export const CONTEXT_ERROR_RATIO = 0.92;
export const LAYER2_PINNED_BUDGET_CAP_TOKENS = 12_000;

export interface PromptSizeValidation {
  ok: boolean;
  bytes: number;
  maxBytes: number;
  error?: string;
}

export function getUtf8ByteLength(text: string): number {
  if (!text) return 0;
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return Buffer.byteLength(text, 'utf8');
}

/**
 * Enforces the 128 KB raw prompt hard cap before dispatch (C-33).
 */
export function validatePromptSize(
  text: string,
  maxBytes: number = MAX_RAW_PROMPT_BYTES,
): PromptSizeValidation {
  const bytes = getUtf8ByteLength(text);
  if (bytes > maxBytes) {
    const kb = (bytes / 1024).toFixed(1);
    const maxKb = Math.round(maxBytes / 1024);
    return {
      ok: false,
      bytes,
      maxBytes,
      error: `Prompt is ${kb} KB, exceeding the ${maxKb} KB limit. Save oversized notes as a .md attachment instead.`,
    };
  }
  return { ok: true, bytes, maxBytes };
}

export interface FileLikeMeta {
  name: string;
  type?: string;
  size: number;
}

export interface UploadBatchValidation<T extends FileLikeMeta = FileLikeMeta> {
  validFiles: T[];
  errors: string[];
}

/**
 * Validates an upload batch client-side using shared ragCore constraints (C-33):
 * max 5 files per batch, max 25 MB per file, allowed extensions and MIME match.
 */
export function validateUploadBatch<T extends FileLikeMeta>(files: T[]): UploadBatchValidation<T> {
  const errors: string[] = [];
  if (files.length === 0) return { validFiles: [], errors };

  let candidates = files;
  if (files.length > MAX_VAULT_BATCH_FILES) {
    errors.push(
      `Upload limited to ${MAX_VAULT_BATCH_FILES} files per batch (received ${files.length}). Only the first ${MAX_VAULT_BATCH_FILES} were validated.`,
    );
    candidates = files.slice(0, MAX_VAULT_BATCH_FILES);
  }

  const validFiles: T[] = [];
  for (const file of candidates) {
    const check = validateUploadedDocumentMeta(file.name, file.type, file.size);
    if (check.ok) {
      validFiles.push(file);
    } else {
      errors.push(check.error);
    }
  }

  if (validFiles.length === 0 && files.some((f) => f.size > MAX_VAULT_FILE_BYTES)) {
    // Error already descriptive from validateUploadedDocumentMeta
  }
  return { validFiles, errors };
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m >= 10 ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return String(Math.round(tokens));
}

export type ContextMeterTone = 'normal' | 'warn' | 'error';

export function getContextMeterTone(ratio: number): ContextMeterTone {
  if (!Number.isFinite(ratio)) return 'normal';
  if (ratio >= CONTEXT_ERROR_RATIO) return 'error';
  if (ratio >= CONTEXT_WARN_RATIO) return 'warn';
  return 'normal';
}

export interface ModelSwitchWarning {
  warn: boolean;
  overHardLimit: boolean;
  currentPromptTokens: number;
  nextLimit: number;
  utilizationRatio: number;
}

/**
 * Checks whether switching to `nextModel` risks overflowing the active prompt (Section 4.5, 8.1).
 */
export function evaluateModelSwitchWarning(
  currentPromptTokens: number,
  nextModel?: Pick<ModelCatalogEntry, 'inputTokenLimit' | 'id'> | null,
): ModelSwitchWarning {
  const nextLimit = nextModel?.inputTokenLimit ?? 0;
  if (!Number.isFinite(nextLimit) || nextLimit <= 0 || currentPromptTokens <= 0) {
    return {
      warn: false,
      overHardLimit: false,
      currentPromptTokens,
      nextLimit,
      utilizationRatio: 0,
    };
  }
  const utilizationRatio = currentPromptTokens / nextLimit;
  return {
    warn: utilizationRatio > CONTEXT_WARN_RATIO,
    overHardLimit: currentPromptTokens >= nextLimit,
    currentPromptTokens,
    nextLimit,
    utilizationRatio,
  };
}

export function getMessageDisplayText(msg: Pick<ChatMessage, 'text' | 'partialText'>): string {
  if (msg.text && msg.text.length > 0) return msg.text;
  return msg.partialText ?? '';
}

export function isMessageStreaming(msg: Pick<ChatMessage, 'status' | 'stage'>): boolean {
  if (msg.status === 'streaming' || msg.status === 'pending') return true;
  return (
    msg.stage === 'planning' ||
    msg.stage === 'researching' ||
    msg.stage === 'synthesizing' ||
    msg.stage === 'auditing'
  );
}

export function isMessagePartial(
  msg: Pick<ChatMessage, 'status' | 'text' | 'partialText'>,
): boolean {
  if (msg.status === 'partial' || msg.status === 'interrupted') return true;
  return (
    !msg.text &&
    typeof msg.partialText === 'string' &&
    msg.partialText.length > 0 &&
    msg.status !== 'streaming' &&
    msg.status !== 'complete'
  );
}

export function getPartialCharCount(msg: Pick<ChatMessage, 'partialText' | 'text'>): number {
  return (msg.partialText ?? msg.text ?? '').length;
}

export function estimateContextRatioFromSession(
  session: CouncilSession | null,
  model?: Pick<ModelCatalogEntry, 'inputTokenLimit'> | null,
): { usedTokens: number; limit: number; ratio: number } {
  const limit = model?.inputTokenLimit && model.inputTokenLimit > 0 ? model.inputTokenLimit : 128_000;
  if (!session) return { usedTokens: 0, limit, ratio: 0 };
  let chars = (session.researchBrief?.length ?? 0) + 1000;
  for (const m of session.chat) {
    chars += (m.text?.length || m.partialText?.length || 0) + 16;
  }
  const usedTokens = Math.ceil(chars / 3.7);
  return { usedTokens, limit, ratio: Math.min(1, usedTokens / limit) };
}

export type ChatStreamEntry =
  | { kind: 'compacted_marker'; id: string; summary: CompactionSummaryItem }
  | { kind: 'message'; id: string; message: ChatMessage; msgIndex: number };

/**
 * Interleaves non-superseded chat compaction summaries into the ordered message stream
 * as inline hairline folio markers directly before the first turn after `endSeq`.
 */
export function buildChatStreamItems(
  messages: ChatMessage[],
  compactions: CompactionSummaryItem[],
): ChatStreamEntry[] {
  const activeSummaries = compactions
    .filter((s) => s.scope === 'chat' && !s.superseded)
    .sort((a, b) => a.startSeq - b.startSeq || a.endSeq - b.endSeq);

  if (activeSummaries.length === 0) {
    return messages.map((message, msgIndex) => ({
      kind: 'message',
      id: `msg:${message.id}`,
      message,
      msgIndex,
    }));
  }

  const items: ChatStreamEntry[] = [];
  let sumIdx = 0;

  for (let msgIndex = 0; msgIndex < messages.length; msgIndex++) {
    const message = messages[msgIndex];
    const msgSeq = typeof message.seq === 'number' ? message.seq : null;

    while (sumIdx < activeSummaries.length) {
      const summary = activeSummaries[sumIdx];
      // Insert marker before the first loaded message whose seq is past summary.endSeq
      // (or right at the top when no message has seq <= endSeq).
      if (msgSeq !== null && msgSeq > summary.endSeq) {
        items.push({
          kind: 'compacted_marker',
          id: `compact:${summary.id}`,
          summary,
        });
        sumIdx += 1;
      } else {
        break;
      }
    }

    items.push({
      kind: 'message',
      id: `msg:${message.id}`,
      message,
      msgIndex,
    });
  }

  // If all loaded messages were inside or earlier than remaining summaries, place trailing markers
  while (sumIdx < activeSummaries.length) {
    const summary = activeSummaries[sumIdx];
    items.push({
      kind: 'compacted_marker',
      id: `compact:${summary.id}`,
      summary,
    });
    sumIdx += 1;
  }

  return items;
}

export interface TimelineSortableItem {
  source: 'activity' | 'turn' | 'board';
  id: string;
  timestamp: string;
  seq?: number;
}

/**
 * Deduplicates sub-agent timeline entries strictly by `(source, id)` and sorts
 * chronologically by numeric `Date.parse(timestamp)` with `seq` tie-breaker (C-36).
 */
export function dedupeAndSortSubAgentTimeline<T extends TimelineSortableItem>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = `${item.source}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  out.sort((a, b) => {
    const ta = Date.parse(a.timestamp);
    const tb = Date.parse(b.timestamp);
    const na = Number.isFinite(ta) ? ta : 0;
    const nb = Number.isFinite(tb) ? tb : 0;
    if (na !== nb) return na - nb;
    const sa = typeof a.seq === 'number' ? a.seq : Number.MAX_SAFE_INTEGER;
    const sb = typeof b.seq === 'number' ? b.seq : Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    return `${a.source}:${a.id}`.localeCompare(`${b.source}:${b.id}`);
  });
  return out;
}
