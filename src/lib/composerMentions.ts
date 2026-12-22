/**
 * Structured `@model`, `@agent`, and `@source` mention parsing, ranking,
 * routing payload generation, and 32 KiB+ paste-to-attachment conversion.
 */

export const LARGE_PASTE_ATTACHMENT_BYTES = 32_768; // 32 KiB exact threshold
export const COMPOSER_MODEL_MENTION_LIMIT = 8;

export type ComposerMentionKind = 'model' | 'agent' | 'source';

export interface ComposerMentionChipData {
  readonly id: string;
  readonly kind: ComposerMentionKind;
  readonly label: string;
  readonly source: string; // e.g. model:byok:openai/gpt-5, agent:methodologist, source:doc-123
  readonly provider?: string;
  readonly model?: string;
  readonly agentName?: string;
  readonly role?: string;
  readonly docId?: string;
  readonly subtitle?: string;
}

export interface ParsedComposerMentionOccurrence {
  readonly kind: ComposerMentionKind;
  readonly source: string;
  readonly start: number;
  readonly end: number;
  readonly provider?: string;
  readonly model?: string;
  readonly agentName?: string;
  readonly docId?: string;
}

export interface ComposerRoutingPayload {
  readonly cleanPrompt: string;
  readonly rawPrompt: string;
  readonly modelMentions: ReadonlyArray<{ readonly provider: string; readonly model: string; readonly source: string }>;
  readonly agentMentions: ReadonlyArray<{ readonly agentName: string; readonly source: string }>;
  readonly sourceMentions: ReadonlyArray<{ readonly docId: string; readonly source: string }>;
  readonly primaryModelOverride?: string;
}

export interface ComposerPasteAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly charCount: number;
  readonly text: string;
  readonly preview: string;
  readonly createdAt: string;
  readonly kind: 'pasted_text';
}

export function getUtf8Bytes(text: string): number {
  if (!text) return 0;
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return Buffer.byteLength(text, 'utf8');
}

export function shouldConvertPasteToAttachment(
  text: string,
  thresholdBytes: number = LARGE_PASTE_ATTACHMENT_BYTES,
): boolean {
  return getUtf8Bytes(text) >= thresholdBytes;
}

export function buildPasteAttachment(text: string, index = 1): ComposerPasteAttachment {
  const byteLength = getUtf8Bytes(text);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(11, 19);
  const preview = text.trim().slice(0, 140).replace(/\s+/g, ' ');
  return {
    id: `paste-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    name: `pasted-excerpt-${stamp}-${index}.md`,
    mimeType: 'text/markdown',
    byteLength,
    charCount: text.length,
    text,
    preview,
    createdAt: new Date().toISOString(),
    kind: 'pasted_text',
  };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(kib >= 100 ? 0 : 1)} KiB`;
  return `${(kib / 1024).toFixed(2)} MiB`;
}

export function formatModelMention(provider: string, model: string): string {
  return `model:${provider}/${model}`;
}

export function formatAgentMention(agentName: string): string {
  return `agent:${agentName}`;
}

export function formatSourceMention(docId: string): string {
  return `source:${docId}`;
}

const SENTENCE_PUNCTUATION = '.;:!?';
const CLOSING_BRACKETS: Readonly<Record<string, string>> = { ')': '(', ']': '[' };

function trimBalancedSlug(slug: string): string {
  let end = slug.length;
  const open: string[] = [];
  for (let i = 0; i < end; i += 1) {
    const ch = slug[i]!;
    const expected = CLOSING_BRACKETS[ch];
    if (ch === '(' || ch === '[') {
      open.push(ch);
    } else if (expected !== undefined) {
      if (open.pop() !== expected) {
        end = i;
        break;
      }
    }
  }
  while (end > 0 && SENTENCE_PUNCTUATION.includes(slug[end - 1]!)) {
    end -= 1;
  }
  return slug.slice(0, end);
}

const MODEL_PATTERN = /(?<![^\s,(["'])model:([a-zA-Z][a-zA-Z0-9_:-]*)\/([^\s,"']+)/gu;
const AGENT_PATTERN = /(?<![^\s,(["'])agent:([a-zA-Z0-9][a-zA-Z0-9_-]*)/gu;
const SOURCE_PATTERN = /(?<![^\s,(["'])source:([a-zA-Z0-9][a-zA-Z0-9_.:-]*)/gu;
const AT_MODEL_PATTERN = /(?<![^\s,(["'])@model:([a-zA-Z0-9_.:/-]+)/gu;
const AT_AGENT_PATTERN = /(?<![^\s,(["'])@agent:([a-zA-Z0-9_-]+)/gu;
const AT_SOURCE_PATTERN = /(?<![^\s,(["'])@source:([a-zA-Z0-9_.:-]+)/gu;

/** Collects all structured `model:...`, `agent:...`, `source:...` (and `@model:`/`@agent:`/`@source:`) tokens. */
export function collectComposerMentions(text: string): ParsedComposerMentionOccurrence[] {
  const found: ParsedComposerMentionOccurrence[] = [];

  for (const match of text.matchAll(MODEL_PATTERN)) {
    const provider = match[1]!;
    const model = trimBalancedSlug(match[2]!);
    if (!model) continue;
    const start = match.index;
    const end = start + 'model:'.length + provider.length + 1 + model.length;
    found.push({
      kind: 'model',
      source: text.slice(start, end),
      start,
      end,
      provider,
      model,
    });
  }

  for (const match of text.matchAll(AT_MODEL_PATTERN)) {
    const raw = trimBalancedSlug(match[1]!);
    if (!raw) continue;
    const slashIdx = raw.indexOf('/');
    const provider = slashIdx > 0 ? raw.slice(0, slashIdx) : 'auto';
    const model = slashIdx > 0 ? raw.slice(slashIdx + 1) : raw;
    const start = match.index;
    const end = start + '@model:'.length + raw.length;
    found.push({
      kind: 'model',
      source: text.slice(start, end),
      start,
      end,
      provider,
      model,
    });
  }

  for (const match of text.matchAll(AGENT_PATTERN)) {
    const agentName = trimBalancedSlug(match[1]!);
    if (!agentName) continue;
    const start = match.index;
    const end = start + 'agent:'.length + agentName.length;
    found.push({
      kind: 'agent',
      source: text.slice(start, end),
      start,
      end,
      agentName,
    });
  }

  for (const match of text.matchAll(AT_AGENT_PATTERN)) {
    const agentName = trimBalancedSlug(match[1]!);
    if (!agentName) continue;
    const start = match.index;
    const end = start + '@agent:'.length + agentName.length;
    found.push({
      kind: 'agent',
      source: text.slice(start, end),
      start,
      end,
      agentName,
    });
  }

  for (const match of text.matchAll(SOURCE_PATTERN)) {
    const docId = trimBalancedSlug(match[1]!);
    if (!docId) continue;
    const start = match.index;
    const end = start + 'source:'.length + docId.length;
    found.push({
      kind: 'source',
      source: text.slice(start, end),
      start,
      end,
      docId,
    });
  }

  for (const match of text.matchAll(AT_SOURCE_PATTERN)) {
    const docId = trimBalancedSlug(match[1]!);
    if (!docId) continue;
    const start = match.index;
    const end = start + '@source:'.length + docId.length;
    found.push({
      kind: 'source',
      source: text.slice(start, end),
      start,
      end,
      docId,
    });
  }

  return found.sort((a, b) => a.start - b.start);
}

/** Builds structured routing payload from editor text + attached mention chips. */
export function buildComposerRoutingPayload(
  rawPrompt: string,
  extraChips: ReadonlyArray<ComposerMentionChipData> = [],
): ComposerRoutingPayload {
  const occurrences = collectComposerMentions(rawPrompt);
  const modelMap = new Map<string, { provider: string; model: string; source: string }>();
  const agentMap = new Map<string, { agentName: string; source: string }>();
  const sourceMap = new Map<string, { docId: string; source: string }>();

  for (const occ of occurrences) {
    if (occ.kind === 'model' && occ.provider && occ.model) {
      modelMap.set(`${occ.provider}/${occ.model}`, {
        provider: occ.provider,
        model: occ.model,
        source: occ.source,
      });
    } else if (occ.kind === 'agent' && occ.agentName) {
      agentMap.set(occ.agentName, { agentName: occ.agentName, source: occ.source });
    } else if (occ.kind === 'source' && occ.docId) {
      sourceMap.set(occ.docId, { docId: occ.docId, source: occ.source });
    }
  }

  for (const chip of extraChips) {
    if (chip.kind === 'model' && chip.model) {
      const provider = chip.provider || 'auto';
      modelMap.set(`${provider}/${chip.model}`, {
        provider,
        model: chip.model,
        source: chip.source,
      });
    } else if (chip.kind === 'agent' && chip.agentName) {
      agentMap.set(chip.agentName, { agentName: chip.agentName, source: chip.source });
    } else if (chip.kind === 'source' && chip.docId) {
      sourceMap.set(chip.docId, { docId: chip.docId, source: chip.source });
    }
  }

  const modelMentions = Array.from(modelMap.values());
  const firstModel = modelMentions[0];
  return {
    cleanPrompt: rawPrompt.trim(),
    rawPrompt,
    modelMentions,
    agentMentions: Array.from(agentMap.values()),
    sourceMentions: Array.from(sourceMap.values()),
    primaryModelOverride: firstModel?.model,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function foldSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

export interface SearchableModelCandidate {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
}

export function rankComposerModelMentions<T extends SearchableModelCandidate>(
  candidates: ReadonlyArray<T>,
  query: string,
): T[] {
  const cleaned = foldSearchText(query.replace(/^model:/i, '')).replace(/[:/-]+/gu, ' ').trim();
  if (cleaned.replace(/\s+/gu, '').length < 1) {
    return candidates.slice(0, COMPOSER_MODEL_MENTION_LIMIT);
  }
  const tokens = cleaned
    .split(/\s+/u)
    .filter(Boolean)
    .map((tok) => new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])${escapeRegExp(tok)}`, 'u'));

  const scored: Array<{ item: T; score: number }> = [];
  for (const candidate of candidates) {
    const haystack = foldSearchText(`${candidate.name} ${candidate.id} ${candidate.provider}`);
    if (!tokens.every((re) => re.test(haystack))) continue;
    let score = 0;
    const foldedId = foldSearchText(candidate.id);
    const foldedName = foldSearchText(candidate.name);
    if (foldedId === cleaned || foldedName === cleaned) score += 100;
    if (foldedId.startsWith(cleaned) || foldedName.startsWith(cleaned)) score += 50;
    if (foldedId.includes(cleaned)) score += 20;
    score -= candidate.id.length * 0.05;
    scored.push({ item: candidate, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, COMPOSER_MODEL_MENTION_LIMIT)
    .map((entry) => entry.item);
}
