import { createContext, useContext } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import type { CitationCheck, CitationVerdict, EvidenceRecord } from '../council/types';
import { CitationBadge } from './CitationBadge';

export interface EvidenceRegistryContextValue {
  evidenceMap: Map<string, EvidenceRecord>;
  verdictMap: Map<string, CitationVerdict>;
  citationMap: Map<string, CitationCheck>;
  activeEvidenceId: string | null;
  hideCitations?: boolean;
  onInspectEvidence: (evId: string) => void;
}

export const EvidenceRegistryContext = createContext<EvidenceRegistryContextValue>({
  evidenceMap: new Map(),
  verdictMap: new Map(),
  citationMap: new Map(),
  activeEvidenceId: null,
  hideCitations: false,
  onInspectEvidence: () => {},
});

function EvidenceCitationNodeView({ node }: NodeViewProps) {
  const evId = String(node.attrs.evId ?? '');
  const { evidenceMap, verdictMap, citationMap, activeEvidenceId, hideCitations, onInspectEvidence } =
    useContext(EvidenceRegistryContext);

  if (hideCitations) {
    return (
      <NodeViewWrapper
        as="span"
        className="hidden"
        aria-hidden="true"
        data-hidden-citation="true"
        contentEditable={false}
      />
    );
  }

  return (
    <NodeViewWrapper as="span" className="inline align-baseline" contentEditable={false}>
      <CitationBadge
        evId={evId}
        variant="pill"
        record={evidenceMap.get(evId)}
        citationCheck={citationMap.get(evId)}
        verdict={verdictMap.get(evId)}
        active={activeEvidenceId === evId}
        onInspect={onInspectEvidence}
      />
    </NodeViewWrapper>
  );
}

export const EvidenceCitationExtension = Node.create({
  name: 'evidenceCitation',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      evId: {
        default: 'ev-1',
        parseHTML: (element) => element.getAttribute('data-ev-id') ?? 'ev-1',
        renderHTML: (attributes) => ({
          'data-ev-id': attributes.evId,
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="evidence-citation"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-type': 'evidence-citation' }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EvidenceCitationNodeView);
  },
});
