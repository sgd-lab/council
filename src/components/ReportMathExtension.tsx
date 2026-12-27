import { useEffect, useMemo, useRef, useState } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { Check, Copy, Pencil, X } from 'lucide-react';
import { normalizeChemAndLatex } from '../council/markdownBridge';

export { normalizeChemAndLatex };

type KatexModule = typeof import('katex')['default'];

let loadedKatex: KatexModule | null = null;
let katexLoadPromise: Promise<KatexModule | null> | null = null;

function loadKatexModule(): Promise<KatexModule | null> {
  if (loadedKatex) return Promise.resolve(loadedKatex);
  if (!katexLoadPromise) {
    katexLoadPromise = Promise.all([
      import('katex'),
      typeof document !== 'undefined' ? import('katex/dist/katex.min.css') : Promise.resolve(null),
    ])
      .then(([mod]) => {
        loadedKatex = (mod.default ?? mod) as KatexModule;
        return loadedKatex;
      })
      .catch(() => {
        katexLoadPromise = null;
        return null;
      });
  }
  return katexLoadPromise;
}

function useLazyKatex(): KatexModule | null {
  const [katexMod, setKatexMod] = useState<KatexModule | null>(() => loadedKatex);
  useEffect(() => {
    if (katexMod) return;
    let cancelled = false;
    void loadKatexModule().then((loaded) => {
      if (!cancelled && loaded) setKatexMod(() => loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [katexMod]);
  return katexMod;
}

function renderKatexSafe(
  katexMod: KatexModule | null,
  rawLatex: string,
  displayMode: boolean,
): { html: string | null; error?: string; normalized: string } {
  const normalized = normalizeChemAndLatex(rawLatex);
  if (!normalized) {
    return { html: null, error: 'Empty equation', normalized: '' };
  }
  if (!katexMod) {
    return { html: null, normalized };
  }
  try {
    const html = katexMod.renderToString(normalized, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
    });
    return { html, normalized };
  } catch (err) {
    return {
      html: null,
      error: err instanceof Error ? err.message : 'Invalid LaTeX expression',
      normalized,
    };
  }
}

function ReportBlockMathView({ node, updateAttributes, selected }: NodeViewProps) {
  const latex = String(node.attrs?.latex ?? '');
  const label = typeof node.attrs?.label === 'string' && node.attrs.label.trim()
    ? node.attrs.label.trim()
    : null;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latex);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const katexMod = useLazyKatex();
  const rendered = useMemo(
    () => renderKatexSafe(katexMod, editing ? draft : latex, true),
    [katexMod, editing, draft, latex],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(latex);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
    }
  };

  const handleSave = () => {
    const next = draft.trim();
    if (next) {
      updateAttributes({ latex: next });
    }
    setEditing(false);
  };

  const handleCancel = () => {
    setDraft(latex);
    setEditing(false);
  };

  return (
    <NodeViewWrapper
      as="div"
      data-report-block-math="true"
      data-latex={latex}
      spellCheck={false}
      contentEditable={false}
      onMouseDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
      className={`report-math-plate group relative my-6 rounded-xl border transition-colors not-prose select-none ${
        selected
          ? 'border-accent/60 bg-desk/80'
          : 'border-hairline bg-desk/55 hover:border-hairline-strong'
      }`}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-2 left-3 font-mono text-[9.5px] font-semibold uppercase tracking-[0.09em] text-ink-faint select-none"
      >
        Eq.
      </span>
      <div
        className={`print-hide absolute top-2 right-2 z-10 flex items-center gap-1 transition-opacity ${
          editing || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
        }`}
      >
        <button
          type="button"
          onClick={handleCopy}
          title="Copy LaTeX"
          aria-label="Copy LaTeX"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono bg-paper/90 border border-hairline text-ink-muted hover:text-ink hover:border-hairline-strong transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-signal-done" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? 'Copied' : 'TeX'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (!editing) {
              setDraft(latex);
              setEditing(true);
            } else {
              handleCancel();
            }
          }}
          title={editing ? 'Cancel editing equation' : 'Edit equation'}
          aria-label={editing ? 'Cancel editing equation' : 'Edit equation'}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono bg-paper/90 border border-hairline text-ink-muted hover:text-ink hover:border-hairline-strong transition-colors"
        >
          {editing ? <X className="w-3 h-3" /> : <Pencil className="w-3 h-3" />}
          <span>{editing ? 'Close' : 'Edit'}</span>
        </button>
      </div>

      <div className="px-5 py-5 flex items-center justify-center gap-4 overflow-x-auto">
        {rendered.html ? (
          <div
            className="report-katex-display flex-1 text-center text-ink overflow-x-auto"
            dangerouslySetInnerHTML={{ __html: rendered.html }}
          />
        ) : (
          <div className="flex-1 text-center space-y-1.5">
            <code
              spellCheck={false}
              className="block font-mono text-[13px] text-ink bg-recessed/70 px-3 py-2 rounded-lg border border-hairline break-all"
            >
              {editing ? draft : latex}
            </code>
            {rendered.error && (
              <div className="text-[11px] font-mono text-signal-warn">
                TeX render fallback: {rendered.error}
              </div>
            )}
          </div>
        )}

        {label && (
          <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink-muted select-none">
            {label}
          </span>
        )}
      </div>

      {editing && (
        <div className="print-hide border-t border-hairline bg-paper/80 px-4 py-3 rounded-b-xl space-y-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            rows={2}
            aria-label="LaTeX equation source"
            placeholder="\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                handleSave();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                handleCancel();
              }
            }}
            className="w-full font-mono text-[12.5px] leading-relaxed bg-desk text-ink border border-hairline rounded-lg px-3 py-2 focus:outline-none focus:border-accent resize-y"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-mono text-ink-faint">
              KaTeX / LaTeX · Ctrl+Enter to apply
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCancel}
                className="px-2.5 py-1 rounded-md text-[11.5px] font-medium text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="px-2.5 py-1 rounded-md text-[11.5px] font-medium bg-ink text-paper hover:opacity-90 transition-opacity"
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}
    </NodeViewWrapper>
  );
}

function ReportInlineMathView({ node, updateAttributes, selected }: NodeViewProps) {
  const latex = String(node.attrs?.latex ?? '');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latex);

  const katexMod = useLazyKatex();
  const rendered = useMemo(() => renderKatexSafe(katexMod, latex, false), [katexMod, latex]);

  const handleSave = () => {
    const next = draft.trim();
    if (next) {
      updateAttributes({ latex: next });
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <NodeViewWrapper
        as="span"
        data-report-inline-math="true"
        spellCheck={false}
        contentEditable={false}
        onMouseDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
        className="inline-flex items-center gap-1 align-baseline mx-0.5 px-1.5 py-0.5 rounded-md bg-desk border border-accent"
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          autoFocus
          aria-label="Inline LaTeX source"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleSave();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setDraft(latex);
              setEditing(false);
            }
          }}
          onBlur={handleSave}
          className="font-mono text-[12px] bg-transparent text-ink focus:outline-none min-w-[6rem]"
        />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      data-report-inline-math="true"
      data-latex={latex}
      spellCheck={false}
      contentEditable={false}
      title="Click to edit inline equation"
      onClick={(e: { stopPropagation: () => void }) => {
        e.stopPropagation();
        setDraft(latex);
        setEditing(true);
      }}
      className={`report-inline-math inline-block align-baseline px-0.5 rounded transition-colors cursor-pointer ${
        selected ? 'bg-accent-tint/70 ring-1 ring-accent/50' : 'hover:bg-recessed/70'
      }`}
    >
      {rendered.html ? (
        <span dangerouslySetInnerHTML={{ __html: rendered.html }} />
      ) : (
        <code spellCheck={false} className="font-mono text-[0.86em] text-ink">
          {latex}
        </code>
      )}
    </NodeViewWrapper>
  );
}

export const ReportBlockMath = Node.create({
  name: 'reportBlockMath',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') ?? el.textContent ?? '',
        renderHTML: (attrs) => ({ 'data-latex': String(attrs.latex ?? '') }),
      },
      label: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-label') ?? null,
        renderHTML: (attrs) =>
          attrs.label ? { 'data-label': String(attrs.label) } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-report-block-math="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-report-block-math': 'true', spellcheck: 'false' }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ReportBlockMathView);
  },
});

export const ReportInlineMath = Node.create({
  name: 'reportInlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') ?? el.textContent ?? '',
        renderHTML: (attrs) => ({ 'data-latex': String(attrs.latex ?? '') }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-report-inline-math="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-report-inline-math': 'true', spellcheck: 'false' }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ReportInlineMathView);
  },
});

export const ReportCalloutBlockquote = Node.create({
  name: 'blockquote',
  content: 'block+',
  group: 'block',
  defining: true,

  addAttributes() {
    return {
      callout: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-callout') ?? null,
        renderHTML: (attrs) =>
          attrs.callout ? { 'data-callout': String(attrs.callout) } : {},
      },
      calloutTitle: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-callout-title') ?? null,
        renderHTML: (attrs) =>
          attrs.calloutTitle ? { 'data-callout-title': String(attrs.calloutTitle) } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: 'blockquote' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['blockquote', mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setBlockquote:
        () =>
        ({ commands }) =>
          commands.wrapIn(this.name),
      toggleBlockquote:
        () =>
        ({ commands }) =>
          commands.toggleWrap(this.name),
      unsetBlockquote:
        () =>
        ({ commands }) =>
          commands.lift(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Shift-b': () => this.editor.commands.toggleBlockquote(),
    };
  },
});
