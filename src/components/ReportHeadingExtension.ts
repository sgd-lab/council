import Heading from '@tiptap/extension-heading';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { allocateUniqueTocSlug } from '../council/reportToc';
import { DEFAULT_COPY_FEEDBACK_MS, writeTextToClipboard } from '../hooks/useCopyFeedback';

const tocHeadingPluginKey = new PluginKey<DecorationSet>('councilTocHeadings');

function buildHeadingDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  const usedCounts = new Map<string, number>();

  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs?.level ?? 2);
      if (level >= 1 && level <= 4) {
        const text = node.textContent.replace(/\s+/g, ' ').trim();
        if (text) {
          const slug = allocateUniqueTocSlug(text, usedCounts);
          decorations.push(
            Decoration.node(pos, pos + node.nodeSize, {
              id: slug,
              'data-toc-id': slug,
              'data-toc-level': String(level),
              class: 'council-heading-anchor',
            }),
          );
          // Heading hover anchor & 1-click section link (#12)
          decorations.push(
            Decoration.widget(
              pos + 1,
              () => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.contentEditable = 'false';
                btn.className =
                  'heading-anchor-btn print-hide -ml-5 mr-1 inline-flex items-center justify-center w-4 h-4 rounded font-mono text-[12px] text-ink-faint hover:text-accent hover:bg-recessed select-none align-baseline cursor-pointer';
                btn.textContent = '#';
                btn.title = `Copy section link: #${slug}`;
                btn.setAttribute('aria-label', `Copy link to section ${text}`);
                btn.setAttribute('data-testid', `heading-anchor-${slug}`);
                btn.addEventListener('mousedown', (e) => e.preventDefault());
                btn.addEventListener('click', (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const refText = `${'#'.repeat(level)} ${text} (#${slug})`;
                  void writeTextToClipboard(refText).then((ok) => {
                    if (!ok) return;
                    btn.textContent = '✓';
                    btn.style.color = 'var(--c-signal-done)';
                    window.setTimeout(() => {
                      btn.textContent = '#';
                      btn.style.color = '';
                    }, DEFAULT_COPY_FEEDBACK_MS);
                  });
                });
                return btn;
              },
              { side: -1, key: `anchor-${slug}` },
            ),
          );
        }
      }
      return false;
    }
    return true;
  });

  return DecorationSet.create(doc, decorations);
}

/**
 * Heading extension that attaches deterministic `id`, `data-toc-id`, and a
 * hover `#` anchor widget via ProseMirror decorations without mutating undo history.
 */
export const ReportHeadingExtension = Heading.extend({
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: tocHeadingPluginKey,
        state: {
          init(_config, instance) {
            return buildHeadingDecorations(instance.doc);
          },
          apply(tr, prev) {
            if (!tr.docChanged) return prev;
            return buildHeadingDecorations(tr.doc);
          },
        },
        props: {
          decorations(state) {
            return tocHeadingPluginKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
