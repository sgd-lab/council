import { createContext, useContext } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import {
  formatCrossRefDisplayLabel,
  type ScholarlyRegistry,
} from '../../council/scholarlyNodes';

export interface ScholarlyRegistryContextValue {
  registry: ScholarlyRegistry;
  activeFootnoteId: string | null;
  onInspectFootnote: (footnoteId: string) => void;
  onInspectObject: (refLabel: string) => void;
}

const EMPTY_REGISTRY: ScholarlyRegistry = {
  footnotes: [],
  footnoteById: new Map(),
  objectByLabel: new Map(),
  figures: [],
  tables: [],
};

export const ScholarlyRegistryContext = createContext<ScholarlyRegistryContextValue>({
  registry: EMPTY_REGISTRY,
  activeFootnoteId: null,
  onInspectFootnote: () => {},
  onInspectObject: () => {},
});

function FootnoteRefNodeView({ node }: NodeViewProps) {
  const footnoteId = String(node.attrs.footnoteId ?? '').trim();
  const { registry, activeFootnoteId, onInspectFootnote } = useContext(ScholarlyRegistryContext);
  const entry = registry.footnoteById.get(footnoteId);
  const displayNumber = entry?.number ?? '?';
  const preview = entry?.body?.trim()
    ? `${displayNumber}. ${entry.body.trim().slice(0, 140)}`
    : `Footnote ${displayNumber} (click to edit)`;
  const isActive = activeFootnoteId === footnoteId;

  return (
    <NodeViewWrapper as="span" className="inline align-baseline" contentEditable={false}>
      <button
        type="button"
        data-testid={`footnote-ref-${footnoteId}`}
        data-footnote-ref-anchor={footnoteId}
        title={preview}
        aria-label={`Jump to footnote ${displayNumber}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onInspectFootnote(footnoteId);
        }}
        className={`inline-flex items-center justify-center align-super text-[10.5px] font-mono tabular-nums font-semibold leading-none px-1 py-[1px] mx-[1px] rounded transition-colors cursor-pointer ${
          isActive
            ? 'bg-accent text-white'
            : 'text-accent hover:bg-accent-tint'
        }`}
      >
        {displayNumber}
      </button>
    </NodeViewWrapper>
  );
}

function CrossRefNodeView({ node }: NodeViewProps) {
  const refLabel = String(node.attrs.refLabel ?? '').trim();
  const { registry, onInspectObject } = useContext(ScholarlyRegistryContext);
  const display = formatCrossRefDisplayLabel(refLabel, registry);
  const target = display.target;
  const isBroken = !display.resolved;

  return (
    <NodeViewWrapper as="span" className="inline align-baseline" contentEditable={false}>
      <button
        type="button"
        data-testid={`cross-ref-${refLabel}`}
        data-cross-ref-chip={refLabel}
        title={
          target
            ? `${display.text}: ${target.caption} (click to jump)`
            : `Missing target {#${refLabel}} — insert a figure or table with this label`
        }
        aria-label={target ? `Jump to ${display.text}` : `Unresolved reference ${refLabel}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onInspectObject(refLabel);
        }}
        className={`inline items-baseline font-medium text-[0.95em] leading-none px-0.5 rounded transition-colors cursor-pointer underline decoration-dotted underline-offset-[3px] ${
          isBroken
            ? 'text-signal-warn decoration-signal-warn/80 hover:bg-signal-warn/10'
            : 'text-accent decoration-accent/50 hover:bg-accent-tint'
        }`}
      >
        {display.text}
      </button>
    </NodeViewWrapper>
  );
}

export const FootnoteRefExtension = Node.create({
  name: 'footnoteRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      footnoteId: {
        default: 'fn-1',
        parseHTML: (element) => element.getAttribute('data-footnote-id') ?? 'fn-1',
        renderHTML: (attributes) => ({
          'data-footnote-id': attributes.footnoteId,
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'sup[data-type="footnote-ref"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['sup', mergeAttributes(HTMLAttributes, { 'data-type': 'footnote-ref' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FootnoteRefNodeView);
  },
});

export const CrossRefExtension = Node.create({
  name: 'crossRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      refLabel: {
        default: 'fig:1',
        parseHTML: (element) => element.getAttribute('data-ref-label') ?? 'fig:1',
        renderHTML: (attributes) => ({
          'data-ref-label': attributes.refLabel,
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="cross-ref"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'cross-ref' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CrossRefNodeView);
  },
});
