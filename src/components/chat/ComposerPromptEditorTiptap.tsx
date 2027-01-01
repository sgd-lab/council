/**
 * ComposerPromptEditorTiptap: Tiptap-powered research prompt editor supporting:
 *  - Inline `@model` / `@agent` / `@source` mention chip Node extension
 *  - Popup suggestion menu for `@` mentions and `/` slash commands
 *  - Automatic 32 KiB+ paste-to-attachment conversion (prevents editor freeze)
 *  - Enter to submit, Shift+Enter for newline, ArrowUp history recall
 */

import { Node as TiptapNode, mergeAttributes } from '@tiptap/core';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  FileText,
} from 'lucide-react';
import { BrainResearchIcon, ModelStackIcon, TopologyStarIcon } from '../icons';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
} from 'react';
import type { LibraryCollection, LibraryDocument } from '../../council/client';
import type { ResearchSkill } from '../../council/researchSkills';
import type { CouncilMember, ModelCatalogEntry } from '../../council/types';
import {
  LARGE_PASTE_ATTACHMENT_BYTES,
  shouldConvertPasteToAttachment,
  type ComposerMentionChipData,
} from '../../lib/composerMentions';
import { cn } from '../../lib/utils';
import { useComposerMenuItems, type ComposerMenuItem } from './useComposerMenuItems';

function MentionChipNodeView({ node }: NodeViewProps) {
  const kind = (node.attrs.kind as ComposerMentionChipData['kind']) || 'model';
  const label = String(node.attrs.label || node.attrs.source || '');
  const tone =
    kind === 'model'
      ? 'border-accent/40 bg-accent-tint text-accent'
      : kind === 'agent'
        ? 'border-warn-border bg-warn-tint text-signal-warn'
        : 'border-hairline-strong bg-desk text-ink-secondary';
  return (
    <NodeViewWrapper
      as="span"
      data-slot="inline-mention-node"
      data-mention-kind={kind}
      data-mention-source={String(node.attrs.source || '')}
      contentEditable={false}
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-1.5 py-0 mx-0.5 text-[11.5px] font-medium leading-[1.5] align-baseline select-none',
        tone,
      )}
    >
      {kind === 'model' ? (
        <ModelStackIcon className="size-3 shrink-0" aria-hidden="true" />
      ) : kind === 'agent' ? (
        <TopologyStarIcon className="size-3 shrink-0" aria-hidden="true" />
      ) : (
        <FileText className="size-3 shrink-0" aria-hidden="true" />
      )}
      <span>{label}</span>
    </NodeViewWrapper>
  );
}

export const MentionChipExtension = TiptapNode.create({
  name: 'councilMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      kind: { default: 'model' },
      label: { default: '' },
      source: { default: '' },
      provider: { default: null },
      model: { default: null },
      agentName: { default: null },
      docId: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-council-mention]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-council-mention': '' }),
      String(HTMLAttributes.source || HTMLAttributes.label || ''),
    ];
  },

  renderText({ node }) {
    return String(node.attrs.source || node.attrs.label || '');
  },

  addNodeView() {
    return ReactNodeViewRenderer(MentionChipNodeView);
  },
});

export interface ComposerPromptEditorHandle {
  focus: () => void;
  clear: () => void;
  setText: (text: string) => void;
  insertMention: (chip: ComposerMentionChipData) => void;
  getText: () => string;
}

export interface ComposerPromptEditorTiptapProps {
  value: string;
  onChange: (nextValue: string) => void;
  placeholder: string;
  disabled?: boolean;
  expanded?: boolean;
  models: ReadonlyArray<ModelCatalogEntry>;
  members?: ReadonlyArray<CouncilMember>;
  documents: ReadonlyArray<LibraryDocument>;
  collections: ReadonlyArray<LibraryCollection>;
  skills: ReadonlyArray<ResearchSkill>;
  onSubmit: () => void;
  onSelectMentionChip?: (chip: ComposerMentionChipData) => void;
  onSlashAction?: (item: Extract<ComposerMenuItem, { kind: 'slash' }>) => void;
  onLargePasteToAttachment?: (text: string) => void;
  onArrowUpEmpty?: () => void;
  onPasteFallback?: (e: ClipboardEvent<HTMLElement>) => void;
  onMenuOpenChange?: (open: boolean) => void;
  className?: string;
}

function detectActiveTrigger(
  textBeforeCursor: string,
): { kind: 'mention' | 'slash'; query: string; startOffset: number } | null {
  // Check leading slash command first
  if (textBeforeCursor.startsWith('/') && !textBeforeCursor.includes('\n') && !textBeforeCursor.includes(' ')) {
    return { kind: 'slash', query: textBeforeCursor.slice(1), startOffset: 0 };
  }
  const atMatch = /(?:^|[\s,(])@([^\s@]*)$/.exec(textBeforeCursor);
  if (atMatch) {
    const query = atMatch[1] ?? '';
    const tokenLen = query.length + 1;
    return {
      kind: 'mention',
      query,
      startOffset: Math.max(0, textBeforeCursor.length - tokenLen),
    };
  }
  return null;
}

export const ComposerPromptEditorTiptap = forwardRef<
  ComposerPromptEditorHandle,
  ComposerPromptEditorTiptapProps
>(function ComposerPromptEditorTiptap(
  {
    value,
    onChange,
    placeholder,
    disabled = false,
    expanded = false,
    models,
    members = [],
    documents,
    collections,
    skills,
    onSubmit,
    onSelectMentionChip,
    onSlashAction,
    onLargePasteToAttachment,
    onArrowUpEmpty,
    onPasteFallback,
    onMenuOpenChange,
    className,
  },
  ref,
) {
  const [trigger, setTrigger] = useState<{ kind: 'mention' | 'slash'; query: string; rangeLen: number } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const isInternalSyncRef = useRef(false);

  const menuItems = useComposerMenuItems({
    triggerKind: trigger?.kind ?? null,
    query: trigger?.query ?? '',
    models,
    members,
    documents,
    collections,
    skills,
  });

  const menuOpen = Boolean(trigger && menuItems.length > 0);
  const menuOpenRef = useRef(menuOpen);
  menuOpenRef.current = menuOpen;
  const menuItemsRef = useRef(menuItems);
  menuItemsRef.current = menuItems;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const triggerRef = useRef(trigger);
  triggerRef.current = trigger;

  useEffect(() => {
    setActiveIndex(0);
  }, [trigger?.kind, trigger?.query]);

  useEffect(() => {
    onMenuOpenChange?.(menuOpen);
  }, [menuOpen, onMenuOpenChange]);

  useEffect(() => {
    return () => {
      onMenuOpenChange?.(false);
    };
  }, [onMenuOpenChange]);

  const selectMenuItemRef = useRef<(item: ComposerMenuItem) => void>(() => {});
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const onArrowUpEmptyRef = useRef(onArrowUpEmpty);
  onArrowUpEmptyRef.current = onArrowUpEmpty;
  const onLargePasteRef = useRef(onLargePasteToAttachment);
  onLargePasteRef.current = onLargePasteToAttachment;
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
      }),
      Placeholder.configure({ placeholder: () => placeholderRef.current }),
      MentionChipExtension,
    ],
    content: value
      ? value
          .split('\n')
          .map((line) => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
          .join('')
      : '',
    editable: !disabled,
    editorProps: {
      attributes: {
        class: cn(
          'composer-tiptap outline-none text-[13.5px] leading-[1.55] text-ink px-1 py-1.5 overflow-y-auto break-words',
          expanded ? 'min-h-[168px] max-h-[420px]' : 'min-h-[52px] max-h-[200px]',
        ),
        'data-testid': 'chat-composer-tiptap',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Research prompt composer',
      },
      handlePaste: (_view, event) => {
        const plainText = event.clipboardData?.getData('text/plain') ?? '';
        if (plainText && shouldConvertPasteToAttachment(plainText, LARGE_PASTE_ATTACHMENT_BYTES)) {
          if (onLargePasteRef.current) {
            event.preventDefault();
            event.stopPropagation();
            onLargePasteRef.current(plainText);
            return true;
          }
        }
        return false;
      },
      handleKeyDown: (view, event) => {
        if (event.isComposing || event.keyCode === 229) return false;
        if (menuOpenRef.current) {
          const list = menuItemsRef.current;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((idx) => (idx + 1) % list.length);
            return true;
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((idx) => (idx - 1 + list.length) % list.length);
            return true;
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            const chosen = list[activeIndexRef.current] ?? list[0];
            if (chosen) selectMenuItemRef.current(chosen);
            return true;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            setTrigger(null);
            return true;
          }
        }

        if (event.key === 'ArrowUp' && !event.shiftKey && onArrowUpEmptyRef.current) {
          const txt = view.state.doc.textBetween(0, view.state.doc.content.size, '\n', ' ');
          if (txt.trim() === '') {
            event.preventDefault();
            onArrowUpEmptyRef.current();
            return true;
          }
        }

        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          onSubmitRef.current();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const text = ed.getText({ blockSeparator: '\n' });
      isInternalSyncRef.current = true;
      onChange(text);
      const { from } = ed.state.selection;
      const before = ed.state.doc.textBetween(0, from, '\n', ' ');
      const found = detectActiveTrigger(before);
      if (found) {
        setTrigger({
          kind: found.kind,
          query: found.query,
          rangeLen: before.length - found.startOffset,
        });
      } else {
        setTrigger(null);
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from } = ed.state.selection;
      const before = ed.state.doc.textBetween(0, from, '\n', ' ');
      const found = detectActiveTrigger(before);
      if (found) {
        setTrigger({
          kind: found.kind,
          query: found.query,
          rangeLen: before.length - found.startOffset,
        });
      } else {
        setTrigger(null);
      }
    },
  });

  const handleSelectMenuItem = useCallback(
    (item: ComposerMenuItem) => {
      if (!editor) return;
      const active = triggerRef.current;
      const { from } = editor.state.selection;
      const deleteFrom = active ? Math.max(1, from - active.rangeLen) : from;

      if (item.kind === 'mention') {
        editor
          .chain()
          .focus()
          .deleteRange({ from: deleteFrom, to: from })
          .insertContent([
            {
              type: 'councilMention',
              attrs: {
                kind: item.chip.kind,
                label: item.chip.label,
                source: item.chip.source,
                provider: item.chip.provider ?? null,
                model: item.chip.model ?? null,
                agentName: item.chip.agentName ?? null,
                docId: item.chip.docId ?? null,
              },
            },
            { type: 'text', text: ' ' },
          ])
          .run();
        onSelectMentionChip?.(item.chip);
        setTrigger(null);
        return;
      }

      editor.chain().focus().deleteRange({ from: 1, to: editor.state.doc.content.size }).run();
      setTrigger(null);
      onSlashAction?.(item);
    },
    [editor, onSelectMentionChip, onSlashAction],
  );
  selectMenuItemRef.current = handleSelectMenuItem;

  // Keep dynamic placeholder decoration in sync when preferences/session change
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta('placeholderUpdate', placeholder));
  }, [editor, placeholder]);

  // Keep editor editable flag in sync
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  // Sync external draft changes (e.g., Clear draft, starter prompt click, session switch)
  useEffect(() => {
    if (!editor || editor.isDestroyed || !editor.schema) return;
    if (isInternalSyncRef.current) {
      isInternalSyncRef.current = false;
      return;
    }
    const current = editor.getText({ blockSeparator: '\n' });
    if (current !== value) {
      const html = value
        ? value
            .split('\n')
            .map((line) => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
            .join('')
        : '';
      editor.commands.setContent(html, { emitUpdate: false });
    }
  }, [editor, value]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.focus('end');
      },
      clear: () => {
        if (editor && !editor.isDestroyed) {
          editor.commands.clearContent(true);
        }
        setTrigger(null);
      },
      setText: (text: string) => {
        if (!editor || editor.isDestroyed) return;
        const html = text
          ? text
              .split('\n')
              .map((line) => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
              .join('')
          : '';
        editor.commands.setContent(html, { emitUpdate: true });
      },
      insertMention: (chip: ComposerMentionChipData) => {
        if (!editor || editor.isDestroyed) return;
        editor
          .chain()
          .focus()
          .insertContent([
            {
              type: 'councilMention',
              attrs: {
                kind: chip.kind,
                label: chip.label,
                source: chip.source,
                provider: chip.provider ?? null,
                model: chip.model ?? null,
                agentName: chip.agentName ?? null,
                docId: chip.docId ?? null,
              },
            },
            { type: 'text', text: ' ' },
          ])
          .run();
        onSelectMentionChip?.(chip);
      },
      getText: () => editor?.getText({ blockSeparator: '\n' }) ?? '',
    }),
    [editor, onSelectMentionChip],
  );

  const groupedLabel = useMemo(
    () => (trigger?.kind === 'slash' ? 'Slash commands' : 'Route to @model, @agent, or @source'),
    [trigger?.kind],
  );

  return (
    <div
      className={cn('relative w-full', className)}
      onPaste={(e) => {
        if (e.defaultPrevented) return;
        const plainText = e.clipboardData?.getData('text/plain') ?? '';
        if (plainText && shouldConvertPasteToAttachment(plainText, LARGE_PASTE_ATTACHMENT_BYTES)) {
          if (onLargePasteToAttachment) {
            e.preventDefault();
            onLargePasteToAttachment(plainText);
            return;
          }
        }
        onPasteFallback?.(e);
      }}
    >
      {menuOpen && (
        <div
          role="listbox"
          aria-label={groupedLabel}
          data-testid="composer-mention-menu"
          className="absolute bottom-full left-0 right-8 mb-2 z-40 max-h-64 overflow-y-auto rounded-xl border border-hairline-strong bg-elevated shadow-[var(--shadow-popover)] p-1.5 space-y-0.5"
        >
          <div className="px-2 py-1 text-[10.5px] font-mono uppercase tracking-wider text-ink-faint">
            {groupedLabel}
          </div>
          {menuItems.map((item, idx) => {
            const isSelected = idx === activeIndex;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-testid={`composer-menu-item-${idx}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelectMenuItem(item);
                }}
                className={cn(
                  'w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors',
                  isSelected ? 'bg-accent-tint text-ink' : 'text-ink-secondary hover:bg-recessed',
                )}
              >
                <span className="flex items-center gap-2 min-w-0">
                  {item.kind === 'slash' ? (
                    <BrainResearchIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                  ) : item.category === 'model' ? (
                    <ModelStackIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                  ) : item.category === 'agent' ? (
                    <TopologyStarIcon className="size-3.5 text-signal-warn shrink-0" aria-hidden="true" />
                  ) : (
                    <FileText className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                  )}
                  <span className="font-medium truncate">
                    {item.kind === 'slash' ? item.command : item.label}
                  </span>
                </span>
                <span className="text-[11px] text-ink-faint truncate max-w-[200px]">
                  {item.kind === 'slash' ? item.description : item.subtitle}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <EditorContent editor={editor} />
    </div>
  );
});
