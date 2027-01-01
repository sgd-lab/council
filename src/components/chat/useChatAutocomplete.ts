import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { ResearchMode } from '../../council/types';
import {
  filterResearchSkills,
  type ResearchSkill,
} from '../../council/researchSkills';
import type { LibraryCollection, LibraryDocument } from '../../council/client';
import {
  findActiveAtMention,
  formatDocBadge,
  matchesDocumentQuery,
} from '../InlineLibraryScopePopover';
import { normalizeResearchSkills } from './chatHelpers';
import type { ChatMentionItem, ChatPaneSkillInput } from './types';

export interface UseChatAutocompleteParams {
  draft: string;
  setDraft: (value: string) => void;
  cursorPos: number;
  setCursorPos: (pos: number) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  documents: LibraryDocument[];
  collections: LibraryCollection[];
  scopedDocIds: string[];
  onScopedDocIdsChange?: (ids: string[]) => void;
  researchMode: ResearchMode;
  onChangeResearchMode: (mode: ResearchMode) => void;
  onInvokeSkill?: (skill: ResearchSkill) => void;
  researchSkills?: Array<ResearchSkill | ChatPaneSkillInput>;
}

export function useChatAutocomplete({
  draft,
  setDraft,
  cursorPos,
  setCursorPos,
  textareaRef,
  documents,
  collections,
  scopedDocIds,
  onScopedDocIdsChange,
  researchMode,
  onChangeResearchMode,
  onInvokeSkill,
  researchSkills,
}: UseChatAutocompleteParams) {
  const [skillActiveIndex, setSkillActiveIndex] = useState(0);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [skillsDismissed, setSkillsDismissed] = useState(false);

  const allSkills = useMemo<ResearchSkill[]>(
    () => normalizeResearchSkills(researchSkills),
    [researchSkills],
  );

  const slashQuery = useMemo(() => {
    if (!draft.startsWith('/')) return null;
    if (draft.includes('\n')) return null;
    return draft.slice(1);
  }, [draft]);

  const matchedSkills = useMemo(
    () => (slashQuery !== null ? filterResearchSkills(slashQuery, allSkills) : []),
    [slashQuery, allSkills],
  );
  const skillsPopoverOpen = !skillsDismissed && slashQuery !== null && matchedSkills.length > 0;

  useEffect(() => {
    setSkillActiveIndex(0);
    setSkillsDismissed(false);
  }, [slashQuery]);

  const collectionNameById = useMemo(
    () => new Map(collections.map((c) => [c.id, c.name])),
    [collections],
  );

  const activeAtMention = useMemo(() => {
    if (skillsPopoverOpen || !onScopedDocIdsChange) return null;
    return findActiveAtMention(draft, cursorPos);
  }, [draft, cursorPos, skillsPopoverOpen, onScopedDocIdsChange]);

  const matchedMentions = useMemo<ChatMentionItem[]>(() => {
    if (!activeAtMention) return [];
    const q = activeAtMention.query.trim().toLowerCase();
    const items: ChatMentionItem[] = [];

    for (const col of collections) {
      if (!q || col.name.toLowerCase().includes(q)) {
        const docIds = documents
          .filter((d) => d.collectionIds?.includes(col.id))
          .map((d) => d.id);
        if (docIds.length > 0) {
          items.push({
            kind: 'folder',
            id: col.id,
            label: col.name,
            docIds,
            count: docIds.length,
          });
        }
      }
      if (items.length >= 2) break;
    }

    for (const doc of documents) {
      if (matchesDocumentQuery(doc, q, collectionNameById)) {
        items.push({
          kind: 'doc',
          id: doc.id,
          label: doc.title || doc.filename,
          badge: formatDocBadge(doc),
          doc,
        });
      }
      if (items.length >= 5) break;
    }

    return items.slice(0, 5);
  }, [activeAtMention, collections, documents, collectionNameById]);

  const mentionPopoverOpen = activeAtMention !== null && matchedMentions.length > 0;

  useEffect(() => {
    setMentionActiveIndex(0);
  }, [activeAtMention?.query]);

  const handleSelectMention = (item: ChatMentionItem) => {
    if (!activeAtMention || !onScopedDocIdsChange) return;
    const idsToAdd = item.kind === 'folder' ? item.docIds : [item.id];
    onScopedDocIdsChange(Array.from(new Set([...scopedDocIds, ...idsToAdd])));

    const before = draft.slice(0, activeAtMention.start);
    const after = draft.slice(activeAtMention.end);
    const nextText =
      before.endsWith(' ') && after.startsWith(' ')
        ? `${before}${after.slice(1)}`
        : `${before}${after}`;
    setDraft(nextText);
    const nextCursor = before.length;
    setCursorPos(nextCursor);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const handleSelectSkill = (skill: ResearchSkill) => {
    if (skill.recommendedMode && skill.recommendedMode !== researchMode) {
      onChangeResearchMode(skill.recommendedMode);
    }
    if (onInvokeSkill) {
      setDraft('');
      onInvokeSkill(skill);
      return;
    }
    setDraft(skill.promptTemplate);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleAutocompleteKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return false;
    if (mentionPopoverOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionActiveIndex((prev) => (prev + 1) % matchedMentions.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionActiveIndex((prev) => (prev - 1 + matchedMentions.length) % matchedMentions.length);
        return true;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const chosen = matchedMentions[mentionActiveIndex] ?? matchedMentions[0];
        if (chosen) handleSelectMention(chosen);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setCursorPos(0);
        return true;
      }
    }

    if (skillsPopoverOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSkillActiveIndex((prev) => (prev + 1) % matchedSkills.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSkillActiveIndex((prev) => (prev - 1 + matchedSkills.length) % matchedSkills.length);
        return true;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const chosen = matchedSkills[skillActiveIndex] ?? matchedSkills[0];
        if (chosen) handleSelectSkill(chosen);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSkillsDismissed(true);
        return true;
      }
    }

    return false;
  };

  return {
    matchedSkills,
    skillsPopoverOpen,
    skillActiveIndex,
    setSkillActiveIndex,
    matchedMentions,
    mentionPopoverOpen,
    mentionActiveIndex,
    setMentionActiveIndex,
    handleSelectMention,
    handleSelectSkill,
    handleAutocompleteKeyDown,
  };
}
