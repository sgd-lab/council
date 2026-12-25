import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { TermDriftWarning } from '../../council/termDriftTypes';
import { escapeRegExp } from '../../council/termDriftScanner';

export const TERM_DRIFT_PLUGIN_KEY = new PluginKey<TermDriftPluginState>('councilTermDrift');

export const TERM_DRIFT_CHANGED_EVENT = 'council:term-drift-changed';
export const TERM_DRIFT_JUMP_EVENT = 'council:term-drift-jump';

export interface TermDriftChangedDetail {
  sessionId: string;
}

export interface TermDriftJumpDetail {
  sessionId: string;
  warningId: string;
}

export function notifyTermDriftChanged(sessionId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<TermDriftChangedDetail>(TERM_DRIFT_CHANGED_EVENT, {
      detail: { sessionId },
    }),
  );
}

export function requestJumpToTermDriftWarning(sessionId: string, warningId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<TermDriftJumpDetail>(TERM_DRIFT_JUMP_EVENT, {
      detail: { sessionId, warningId },
    }),
  );
}

const IGNORED_STORAGE_PREFIX = 'council:term-drift:ignored:';

export function loadIgnoredTermDriftKeys(sessionId: string): string[] {
  if (typeof window === 'undefined' || !sessionId) return [];
  try {
    const raw = window.localStorage.getItem(`${IGNORED_STORAGE_PREFIX}${sessionId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 400)
      : [];
  } catch {
    return [];
  }
}

export function addIgnoredTermDriftKey(sessionId: string, sentenceKey: string): string[] {
  const existing = loadIgnoredTermDriftKeys(sessionId);
  if (existing.includes(sentenceKey)) return existing;
  const next = [...existing, sentenceKey].slice(-400);
  if (typeof window !== 'undefined' && sessionId) {
    try {
      window.localStorage.setItem(`${IGNORED_STORAGE_PREFIX}${sessionId}`, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  notifyTermDriftChanged(sessionId);
  return next;
}

export function clearIgnoredTermDriftKeys(sessionId: string): void {
  if (typeof window !== 'undefined' && sessionId) {
    try {
      window.localStorage.removeItem(`${IGNORED_STORAGE_PREFIX}${sessionId}`);
    } catch {
      // ignore
    }
  }
  notifyTermDriftChanged(sessionId);
}

export interface TermDriftPluginState {
  warnings: ReadonlyArray<TermDriftWarning>;
  warningMap: ReadonlyMap<string, TermDriftWarning>;
  decorations: DecorationSet;
}

interface TermDriftPluginMeta {
  warnings: ReadonlyArray<TermDriftWarning>;
}

interface CharPosEntry {
  pmFrom: number;
  pmTo: number;
}

interface IndexedTextblock {
  blockText: string;
  charMap: CharPosEntry[];
  blockStartPos: number;
  blockEndPos: number;
}

/**
 * Extracts a textblock's linear text along with an exact character-to-ProseMirror-pos table.
 * Atomic `evidenceCitation` nodes are projected as `[ev-N]` so citations in TipTap align
 * cleanly with both `[ev-N]` and `[N]` tokens from the markdown drift scanner.
 */
function indexTextblock(node: ProseMirrorNode, blockPos: number): IndexedTextblock {
  let blockText = '';
  const charMap: CharPosEntry[] = [];
  const contentStart = blockPos + 1;

  node.forEach((child, offset) => {
    const childPos = contentStart + offset;
    if (child.isText && child.text) {
      for (let i = 0; i < child.text.length; i += 1) {
        blockText += child.text[i];
        charMap.push({ pmFrom: childPos + i, pmTo: childPos + i + 1 });
      }
    } else if (child.type.name === 'evidenceCitation') {
      const evId = String(child.attrs?.evId ?? '').trim();
      const token = evId ? `[${evId}]` : '[ev]';
      for (let i = 0; i < token.length; i += 1) {
        blockText += token[i];
        charMap.push({ pmFrom: childPos, pmTo: childPos + child.nodeSize });
      }
    } else if (child.isLeaf) {
      // Preserve single placeholder space for other inline leaf atoms (e.g. inline math)
      blockText += ' ';
      charMap.push({ pmFrom: childPos, pmTo: childPos + child.nodeSize });
    }
  });

  return {
    blockText,
    charMap,
    blockStartPos: contentStart,
    blockEndPos: blockPos + node.nodeSize - 1,
  };
}

function buildCitationMatchers(citationToken: string): RegExp[] {
  const matchers: RegExp[] = [];
  const trimmed = citationToken.trim();
  if (!trimmed) return matchers;

  matchers.push(new RegExp(escapeRegExp(trimmed), 'gi'));

  // Handle numeric `[2]` matching atomic `[ev-2]` (or vice versa) inside TipTap
  const evNum = trimmed.match(/^\[(?:ev-)?(\d+)\]$/i);
  if (evNum) {
    const n = evNum[1];
    matchers.push(new RegExp(`\\[(?:ev-)?${escapeRegExp(n)}\\]`, 'gi'));
  }

  return matchers;
}

function normalizeForContainment(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[(?:ev-)?(\d+)\]/gi, '[$1]')
    .replace(/[*_`~#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ResolvedWarningProseMirrorRange {
  warning: TermDriftWarning;
  from: number;
  to: number;
  insertAfterPos: number;
}

export function resolveWarningRangesInDoc(
  doc: ProseMirrorNode,
  warnings: ReadonlyArray<TermDriftWarning>,
): ResolvedWarningProseMirrorRange[] {
  if (warnings.length === 0) return [];

  const blocks: Array<IndexedTextblock & { normalizedText: string }> = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && node.type.name !== 'codeBlock') {
      const indexed = indexTextblock(node, pos);
      if (indexed.blockText.trim().length > 0) {
        blocks.push({
          ...indexed,
          normalizedText: normalizeForContainment(indexed.blockText),
        });
      }
      return false;
    }
    return true;
  });

  if (blocks.length === 0) return [];

  const resolved: ResolvedWarningProseMirrorRange[] = [];

  for (const warning of warnings) {
    const termPattern = new RegExp(
      `(?<![A-Za-z0-9_])${escapeRegExp(warning.matchedTermText)}(?![A-Za-z0-9_])`,
      'gi',
    );
    const citationMatchers = buildCitationMatchers(warning.citationToken);
    const sentenceNeedle = normalizeForContainment(warning.sentenceText).slice(0, 64);

    // Prefer the textblock containing the sentence probe; fallback to any textblock containing both term & citation
    const candidateBlocks = sentenceNeedle
      ? [
          ...blocks.filter((b) => b.normalizedText.includes(sentenceNeedle)),
          ...blocks.filter((b) => !b.normalizedText.includes(sentenceNeedle)),
        ]
      : blocks;

    let bestMatch: { from: number; to: number; insertAfterPos: number } | null = null;

    for (const block of candidateBlocks) {
      termPattern.lastIndex = 0;
      const termHits: Array<{ start: number; end: number }> = [];
      let tm: RegExpExecArray | null;
      while ((tm = termPattern.exec(block.blockText)) !== null) {
        termHits.push({ start: tm.index, end: tm.index + tm[0].length });
      }
      if (termHits.length === 0) continue;

      const citationHits: Array<{ start: number; end: number }> = [];
      for (const cRe of citationMatchers) {
        cRe.lastIndex = 0;
        let cm: RegExpExecArray | null;
        while ((cm = cRe.exec(block.blockText)) !== null) {
          citationHits.push({ start: cm.index, end: cm.index + cm[0].length });
        }
        if (citationHits.length > 0) break;
      }
      if (citationHits.length === 0) continue;

      // Pick the closest term-citation pair in this textblock
      let chosenTerm = termHits[0];
      let chosenCit = citationHits[0];
      let minDist = Math.abs(chosenTerm.start - chosenCit.start);
      for (const th of termHits) {
        for (const ch of citationHits) {
          const dist = Math.abs(th.start - ch.start);
          if (dist < minDist) {
            minDist = dist;
            chosenTerm = th;
            chosenCit = ch;
          }
        }
      }

      // Guard against overly distant matches across unrelated sentences in a long paragraph
      if (minDist > 360) continue;

      const spanCharStart = Math.min(chosenTerm.start, chosenCit.start);
      const spanCharEnd = Math.max(chosenTerm.end, chosenCit.end) - 1;
      const citEndChar = Math.max(0, chosenCit.end - 1);

      const startEntry = block.charMap[spanCharStart];
      const endEntry = block.charMap[spanCharEnd];
      const citEndEntry = block.charMap[citEndChar];

      if (startEntry && endEntry && startEntry.pmFrom < endEntry.pmTo) {
        bestMatch = {
          from: startEntry.pmFrom,
          to: endEntry.pmTo,
          insertAfterPos: citEndEntry ? citEndEntry.pmTo : endEntry.pmTo,
        };
        break;
      }
    }

    if (bestMatch) {
      resolved.push({
        warning,
        from: bestMatch.from,
        to: bestMatch.to,
        insertAfterPos: bestMatch.insertAfterPos,
      });
    }
  }

  return resolved;
}

function buildDecorationSet(
  doc: ProseMirrorNode,
  warnings: ReadonlyArray<TermDriftWarning>,
): DecorationSet {
  if (warnings.length === 0) return DecorationSet.empty;
  const resolved = resolveWarningRangesInDoc(doc, warnings);
  if (resolved.length === 0) return DecorationSet.empty;

  const decorations = resolved.map(({ warning, from, to }) =>
    Decoration.inline(from, to, {
      class: 'term-drift-underline',
      'data-term-drift-id': warning.id,
      'data-term-drift-compat': warning.compatibility,
      'data-term-drift-term': warning.term,
      title: `Construct drift (${warning.compatibility}): "${warning.term}" in ${warning.citationLabel}`,
    }),
  );

  return DecorationSet.create(doc, decorations);
}

/**
 * Updates TermDrift decorations via ProseMirror transaction metadata with `addToHistory: false`,
 * ensuring zero impact on undo/redo stacks and smooth 60fps typing.
 */
export function dispatchTermDriftWarnings(
  editor: Editor | null,
  warnings: ReadonlyArray<TermDriftWarning>,
): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr
    .setMeta(TERM_DRIFT_PLUGIN_KEY, { warnings } satisfies TermDriftPluginMeta)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

export interface TermDriftExtensionOptions {
  onSelectWarning?: (warning: TermDriftWarning, anchorRect: DOMRect) => void;
  onHoverWarning?: (warning: TermDriftWarning, anchorRect: DOMRect) => void;
}

export const TermDriftExtension = Extension.create<TermDriftExtensionOptions>({
  name: 'termDriftGuard',

  addOptions() {
    return {
      onSelectWarning: undefined,
      onHoverWarning: undefined,
    };
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options;
    let lastHoveredId: string | null = null;

    return [
      new Plugin<TermDriftPluginState>({
        key: TERM_DRIFT_PLUGIN_KEY,
        state: {
          init: () => ({
            warnings: [],
            warningMap: new Map(),
            decorations: DecorationSet.empty,
          }),
          apply: (tr, prevState, _oldState, newState) => {
            const meta = tr.getMeta(TERM_DRIFT_PLUGIN_KEY) as TermDriftPluginMeta | undefined;
            if (meta) {
              const warningMap = new Map<string, TermDriftWarning>(
                meta.warnings.map((w) => [w.id, w]),
              );
              return {
                warnings: meta.warnings,
                warningMap,
                decorations: buildDecorationSet(newState.doc, meta.warnings),
              };
            }
            if (tr.docChanged && prevState.decorations !== DecorationSet.empty) {
              return {
                ...prevState,
                decorations: prevState.decorations.map(tr.mapping, newState.doc),
              };
            }
            return prevState;
          },
        },
        props: {
          decorations(state) {
            return TERM_DRIFT_PLUGIN_KEY.getState(state)?.decorations ?? DecorationSet.empty;
          },
          handleDOMEvents: {
            click: (view, event) => {
              const target = event.target as HTMLElement | null;
              const span = target?.closest?.('[data-term-drift-id]') as HTMLElement | null;
              if (!span) return false;
              const id = span.getAttribute('data-term-drift-id');
              if (!id) return false;
              const pluginState = TERM_DRIFT_PLUGIN_KEY.getState(view.state);
              const warning = pluginState?.warningMap.get(id);
              if (!warning) return false;
              extensionOptions.onSelectWarning?.(warning, span.getBoundingClientRect());
              return false;
            },
            mouseover: (view, event) => {
              const target = event.target as HTMLElement | null;
              const span = target?.closest?.('[data-term-drift-id]') as HTMLElement | null;
              if (!span) {
                lastHoveredId = null;
                return false;
              }
              const id = span.getAttribute('data-term-drift-id');
              if (!id || id === lastHoveredId) return false;
              const pluginState = TERM_DRIFT_PLUGIN_KEY.getState(view.state);
              const warning = pluginState?.warningMap.get(id);
              if (!warning) return false;
              lastHoveredId = id;
              extensionOptions.onHoverWarning?.(warning, span.getBoundingClientRect());
              return false;
            },
          },
        },
        view() {
          return {
            destroy() {
              lastHoveredId = null;
            },
          };
        },
      }),
    ];
  },
});
