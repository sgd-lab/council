import { useContext, useEffect, useMemo, useState } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { ExternalLink } from 'lucide-react';
import { extractCitationOrdinal, extractSourceLabel } from '../council/markdownBridge';
import { isSafeExternalUrl } from '../council/protocol';
import { withAuthFetchInit } from '../council/apiAuth';
import { parseCouncilFigureSpec } from '../features/visuals/schemas';
import { VisualRenderer } from '../features/visuals/VisualRenderer';
import { EvidenceRegistryContext } from './EvidenceCitationExtension';
import { SiteLogo } from './SiteLogo';

function CouncilVisualNodeView({ node, updateAttributes }: NodeViewProps) {
  const rawSpec = String(node.attrs?.spec ?? '')
    .trim()
    .replace(/^council-visual\s*:?\s*/i, '');

  return (
    <NodeViewWrapper
      as="figure"
      data-visual-block="council-visual"
      contentEditable={false}
      onMouseDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
      className="my-7 select-none not-prose"
    >
      <VisualRenderer
        rawSpec={rawSpec}
        onRepairSpec={(repairedJson) => {
          updateAttributes({ spec: repairedJson });
        }}
      />
    </NodeViewWrapper>
  );
}

function CouncilFigureNodeView({ node }: NodeViewProps) {
  const rawSpec = String(node.attrs?.spec ?? '');
  const parsed = useMemo(() => parseCouncilFigureSpec(rawSpec), [rawSpec]);
  const [failed, setFailed] = useState(false);
  const [mediaBlobUrl, setMediaBlobUrl] = useState<string | null>(null);
  const { evidenceMap, hideCitations, onInspectEvidence } = useContext(EvidenceRegistryContext);
  const imageUrl = parsed.spec?.imageUrl ?? null;

  useEffect(() => {
    if (!imageUrl) {
      setMediaBlobUrl(null);
      return;
    }
    setFailed(false);
    const controller = new AbortController();
    let objectUrl: string | null = null;
    void fetch(
      `/api/media?url=${encodeURIComponent(imageUrl)}`,
      withAuthFetchInit({ credentials: 'same-origin', signal: controller.signal }),
    )
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob) {
          setFailed(true);
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setMediaBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [imageUrl]);

  if (!parsed.spec || failed) {
    return null;
  }

  const spec = parsed.spec;
  const ev = spec.sourceId ? evidenceMap.get(spec.sourceId) : undefined;
  const domain =
    spec.publisher || extractSourceLabel(ev?.url ?? spec.imageUrl, ev?.title, ev?.provider);

  return (
    <NodeViewWrapper
      as="figure"
      data-visual-block="council-figure"
      contentEditable={false}
      className="my-7 select-none overflow-hidden rounded-2xl border border-hairline bg-paper shadow-[var(--shadow-paper)] not-prose"
      style={{ fontFamily: 'var(--font-sans)' }}
    >
      <div className="flex items-center justify-center bg-recessed/70 p-4">
        {mediaBlobUrl ? (
          <img
            src={mediaBlobUrl}
            alt={spec.alt || spec.caption}
            loading="lazy"
            onError={() => setFailed(true)}
            className="max-h-[380px] w-auto max-w-full rounded-lg border border-hairline bg-elevated object-contain"
          />
        ) : (
          <div className="h-32 w-full rounded-lg border border-hairline bg-elevated/60 animate-pulse" />
        )}
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline bg-paper px-5 py-3.5 text-[12px]">
        <span className="max-w-2xl leading-snug text-ink-secondary">{spec.caption}</span>
        {!hideCitations && (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {spec.sourceId ? (
              <button
                type="button"
                onClick={() => onInspectEvidence(spec.sourceId!)}
                className="inline-flex items-center gap-1 rounded-md border border-hairline bg-recessed px-2 py-0.5 text-[11px] font-medium text-ink-secondary hover:border-hairline-strong hover:text-ink transition-colors"
              >
                <SiteLogo url={ev?.url ?? spec.imageUrl} label={domain} size="xs" />
                <span>{domain}</span>
                <span className="font-mono text-[10px] text-ink-muted">
                  [{extractCitationOrdinal(spec.sourceId)}]
                </span>
              </button>
            ) : null}
            {isSafeExternalUrl(ev?.url ?? spec.imageUrl) ? (
              <a
                href={ev?.url ?? spec.imageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
              >
                Origin
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </div>
        )}
      </figcaption>
    </NodeViewWrapper>
  );
}

export const CouncilVisualExtension = Node.create({
  name: 'councilVisual',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      spec: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-spec') || '',
        renderHTML: (attrs) => ({ 'data-spec': attrs.spec }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="council-visual"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'council-visual' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CouncilVisualNodeView);
  },
});

export const CouncilFigureExtension = Node.create({
  name: 'councilFigure',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      spec: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-spec') || '',
        renderHTML: (attrs) => ({ 'data-spec': attrs.spec }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="council-figure"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'council-figure' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CouncilFigureNodeView);
  },
});
