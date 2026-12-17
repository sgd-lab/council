import Heading from '@tiptap/extension-heading';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { allocateUniqueTocSlug } from '../council/reportToc';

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
            }),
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
 * Heading extension that attaches deterministic `id` and `data-toc-id` attributes
 * via ProseMirror decorations without mutating document state or undo history.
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
