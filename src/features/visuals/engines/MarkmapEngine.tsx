import { sanitizeDownloadSlug, triggerBlobDownload, triggerDataUrlDownload } from '../../../council/downloadHelper';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Transformer } from 'markmap-lib';
import { Markmap } from 'markmap-view';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { ChevronsDownUp, ChevronsUpDown, FileCode2, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import type { MarkmapVisualSpec } from '../schemas';
import type { VisualEngineProps } from '../registry';
import { useVisualTheme } from '../visualTheme';
import { useSafeTimeout } from '../../../hooks/useSafeTimeout';

interface MarkmapTreeNode {
  content: string;
  children?: MarkmapTreeNode[];
  payload?: { fold?: number };
  state?: { depth?: number; id?: number };
}

function escapeHtmlEntities(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const MARKMAP_ALLOWED_TAGS = new Set([
  'a', 'b', 'br', 'code', 'del', 'em', 'i', 'kbd', 'mark', 'math', 'mi', 'mn', 'mo',
  'mrow', 'mspace', 'msqrt', 'mstyle', 'msub', 'msubsup', 'msup', 'mtable', 'mtd',
  'mtext', 'mtr', 'p', 's', 'semantics', 'span', 'strong', 'sub', 'sup', 'u',
  'annotation',
]);

function sanitizeMarkmapNodeHtml(html: string): string {
  if (typeof DOMParser === 'undefined') {
    return escapeHtmlEntities(html);
  }
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '';
  const walk = (el: Element): void => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase();
      if (!MARKMAP_ALLOWED_TAGS.has(tag)) {
        if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object' || tag === 'embed' || tag === 'svg') {
          child.remove();
        } else {
          child.replaceWith(doc.createTextNode(child.textContent ?? ''));
        }
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
          child.removeAttribute(attr.name);
        } else if (name === 'href') {
          if (!/^https?:\/\//i.test(val)) {
            child.removeAttribute(attr.name);
          } else {
            child.setAttribute('rel', 'noopener noreferrer');
            child.setAttribute('target', '_blank');
          }
        } else if (name === 'style') {
          if (
            /url\s*\(|expression\s*\(|javascript:|(?:^|;)\s*(?:position|z-index|inset|top|left|right|bottom|fixed|clip-path)\s*:/i.test(
              val,
            )
          ) {
            child.removeAttribute(attr.name);
          }
        } else if (
          name !== 'class' &&
          name !== 'aria-hidden' &&
          name !== 'encoding' &&
          name !== 'xmlns' &&
          name !== 'rel' &&
          name !== 'target'
        ) {
          child.removeAttribute(attr.name);
        }
      }
      walk(child);
    }
  };
  walk(root);
  return root.innerHTML;
}

function renderInlineKatexInHtml(html: string): string {
  return html.replace(/\$([^$\n]{1,120})\$/g, (_match, expr: string) => {
    try {
      return katex.renderToString(expr.trim(), {
        throwOnError: false,
        displayMode: false,
        trust: false,
      });
    } catch {
      return escapeHtmlEntities(expr);
    }
  });
}

function hydrateKatexRecursive(node: MarkmapTreeNode): void {
  if (node.content) {
    const withKatex = node.content.includes('$') ? renderInlineKatexInHtml(node.content) : node.content;
    node.content = sanitizeMarkmapNodeHtml(withKatex);
  }
  if (node.children) {
    for (const child of node.children) {
      hydrateKatexRecursive(child);
    }
  }
}

function setFoldRecursive(node: MarkmapTreeNode, depth: number, maxOpenDepth: number): void {
  if (depth >= maxOpenDepth && node.children && node.children.length > 0) {
    node.payload = { ...(node.payload ?? {}), fold: 1 };
  } else if (node.payload) {
    node.payload.fold = 0;
  }
  if (node.children) {
    for (const child of node.children) {
      setFoldRecursive(child, depth + 1, maxOpenDepth);
    }
  }
}

export function MarkmapEngine({ spec }: VisualEngineProps<MarkmapVisualSpec>) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const mmRef = useRef<Markmap | null>(null);
  const { setSafeTimeout } = useSafeTimeout();
  const [selectedNote, setSelectedNote] = useState<{ heading: string; note: string } | null>(null);
  const visualTheme = useVisualTheme();
  const branchPalette = visualTheme.series;

  const transformer = useMemo(() => new Transformer(), []);

  const parsedRoot = useMemo(() => {
    const { root } = transformer.transform(spec.markdown);
    hydrateKatexRecursive(root as MarkmapTreeNode);
    return root;
  }, [transformer, spec.markdown]);

  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    svgEl.innerHTML = '';
    const mm = Markmap.create(
      svgEl,
      {
        color: (node) =>
          branchPalette[(node.state?.depth ?? 0) % branchPalette.length],
        paddingX: 16,
        spacingHorizontal: 72,
        spacingVertical: 8,
        initialExpandLevel: spec.initialExpandLevel ?? 3,
        duration: 240,
        maxWidth: 260,
        zoom: true,
        pan: true,
      },
      parsedRoot,
    );
    mmRef.current = mm;

    const fitTimer = window.setTimeout(() => {
      void mm.fit();
    }, 60);

    const handleClick = (evt: MouseEvent) => {
      if (!spec.notes) return;
      const target = evt.target as HTMLElement | null;
      const fo = target?.closest('foreignObject');
      const text = fo?.textContent?.trim();
      if (!text) return;
      const matchedKey = Object.keys(spec.notes).find(
        (k) => text.toLowerCase().includes(k.toLowerCase()),
      );
      if (matchedKey) {
        setSelectedNote({ heading: matchedKey, note: spec.notes[matchedKey] });
      }
    };
    svgEl.addEventListener('click', handleClick);

    let resizeRaf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        const rect = svgEl.getBoundingClientRect();
        if (svgEl.isConnected && rect.width > 0 && rect.height > 0) {
          void mm.fit();
        }
      });
    });
    ro.observe(svgEl);

    return () => {
      window.clearTimeout(fitTimer);
      cancelAnimationFrame(resizeRaf);
      svgEl.removeEventListener('click', handleClick);
      ro.disconnect();
      mm.destroy();
      mmRef.current = null;
    };
  }, [parsedRoot, spec.initialExpandLevel, spec.notes, branchPalette]);

  const handleFit = useCallback(() => {
    void mmRef.current?.fit();
  }, []);

  const handleExpandLevel = useCallback(
    (level: number) => {
      const mm = mmRef.current;
      if (!mm) return;
      const { root } = transformer.transform(spec.markdown);
      hydrateKatexRecursive(root as MarkmapTreeNode);
      setFoldRecursive(root as MarkmapTreeNode, 0, level);
      void mm.setData(root);
      setSafeTimeout(() => void mm.fit(), 80);
    },
    [transformer, spec.markdown, setSafeTimeout],
  );

  const handleExportSvg = useCallback(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    const rect = svgEl.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width || svgEl.clientWidth || 720));
    const height = Math.max(1, Math.round(rect.height || svgEl.clientHeight || spec.height || 360));
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    clone.setAttribute('style', `color: ${visualTheme.ink}; fill: ${visualTheme.ink}; font-family: system-ui, -apple-system, sans-serif;`);
    if (!clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
    }
    const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bgRect.setAttribute('width', '100%');
    bgRect.setAttribute('height', '100%');
    bgRect.setAttribute('fill', visualTheme.desk);
    clone.insertBefore(bgRect, clone.firstChild);
    const serialized = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    triggerBlobDownload(blob, `${sanitizeDownloadSlug(spec.title, 'mindmap')}.svg`);
  }, [spec.height, spec.title, visualTheme.desk, visualTheme.ink]);

  return (
    <div className="bg-desk print:bg-white">
      <div className="print-hide px-4 py-2 bg-paper border-b border-hairline flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-ink-muted truncate">
          Click circles to fold · Scroll to zoom
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleExpandLevel(6)}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
          >
            <ChevronsUpDown className="w-3 h-3" aria-hidden="true" />
            Expand
          </button>
          <button
            type="button"
            onClick={() => handleExpandLevel(1)}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
          >
            <ChevronsDownUp className="w-3 h-3" aria-hidden="true" />
            Collapse
          </button>
          <button
            type="button"
            onClick={() => {
              void mmRef.current?.rescale(1.25);
            }}
            aria-label="Zoom in mindmap"
            title="Zoom in"
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center px-1.5 py-1 rounded-md text-[11px] font-medium"
          >
            <ZoomIn className="w-3 h-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              void mmRef.current?.rescale(0.8);
            }}
            aria-label="Zoom out mindmap"
            title="Zoom out"
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center px-1.5 py-1 rounded-md text-[11px] font-medium"
          >
            <ZoomOut className="w-3 h-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleFit}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
          >
            <Maximize2 className="w-3 h-3" aria-hidden="true" />
            Fit
          </button>
          <button
            type="button"
            onClick={handleExportSvg}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
          >
            <FileCode2 className="w-3 h-3" aria-hidden="true" />
            SVG
          </button>
        </div>
      </div>

      <div style={{ height: spec.height ?? 360 }} className="w-full relative overflow-hidden print:overflow-visible">
        <svg
          ref={svgRef}
          className="w-full h-full block text-ink"
          style={{ fontFamily: 'var(--font-sans)', fontSize: '13px' }}
        />
      </div>

      {selectedNote && (
        <div className="print-hide px-5 py-3 bg-paper border-t border-hairline flex items-start justify-between gap-3 text-[12.5px]">
          <div>
            <span className="font-semibold text-ink">{selectedNote.heading}: </span>
            <span className="text-ink-secondary">{selectedNote.note}</span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedNote(null)}
            className="text-[11px] font-mono text-ink-muted hover:text-ink shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
