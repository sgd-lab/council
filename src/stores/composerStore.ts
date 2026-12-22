/**
 * Zustand store owning composer model selection, thinking level, routing mode,
 * quoted excerpts, pending manuscript actions, `@model`/`@agent`/`@source` mention chips,
 * and 32 KiB+ pasted-text attachment pills.
 */

import { create } from 'zustand';
import type { ChatManuscriptActionPayload } from '../council/manuscriptPatch';
import type { ChatRoutingMode } from '../components/chat/types';
import type {
  ProviderRoutingMode,
  ResearchMode,
  ThinkingLevelOption,
} from '../council/types';
import {
  buildPasteAttachment,
  type ComposerMentionChipData,
  type ComposerPasteAttachment,
} from '../lib/composerMentions';

type Updater<T> = T | ((prev: T) => T);
const resolveUpdater = <T,>(prev: T, next: Updater<T>): T =>
  typeof next === 'function' ? (next as (p: T) => T)(prev) : next;

export interface ComposerQuotedExcerpt {
  readonly id: string;
  readonly text: string;
  readonly sectionHeading?: string;
}

export interface ComposerStoreState {
  selectedModel: string;
  selectedThinking: ThinkingLevelOption;
  selectedProvider: ProviderRoutingMode;
  selectedResearchMode: ResearchMode;
  selectedChatMode: ChatRoutingMode;
  chatSubmitting: boolean;
  vaultUploading: boolean;
  quotedExcerpt: ComposerQuotedExcerpt | null;
  pendingManuscriptAction: ChatManuscriptActionPayload | null;
  mentionChips: ComposerMentionChipData[];
  pasteAttachments: ComposerPasteAttachment[];

  setSelectedModel: (next: Updater<string>) => void;
  setSelectedThinking: (next: Updater<ThinkingLevelOption>) => void;
  setSelectedProvider: (next: Updater<ProviderRoutingMode>) => void;
  setSelectedResearchMode: (next: Updater<ResearchMode>) => void;
  setSelectedChatMode: (next: Updater<ChatRoutingMode>) => void;
  setChatSubmitting: (next: Updater<boolean>) => void;
  setVaultUploading: (next: Updater<boolean>) => void;
  setQuotedExcerpt: (next: Updater<ComposerQuotedExcerpt | null>) => void;
  setPendingManuscriptAction: (next: Updater<ChatManuscriptActionPayload | null>) => void;

  addMentionChip: (chip: ComposerMentionChipData) => void;
  removeMentionChip: (id: string) => void;
  clearMentionChips: () => void;

  addPasteAttachmentFromText: (text: string) => ComposerPasteAttachment;
  removePasteAttachment: (id: string) => void;
  clearPasteAttachments: () => void;
}

export const useComposerStore = create<ComposerStoreState>((set, get) => ({
  selectedModel: 'gemini-4-hydrogen',
  selectedThinking: 'AUTO',
  selectedProvider: 'auto',
  selectedResearchMode: 'deep',
  selectedChatMode: 'auto',
  chatSubmitting: false,
  vaultUploading: false,
  quotedExcerpt: null,
  pendingManuscriptAction: null,
  mentionChips: [],
  pasteAttachments: [],

  setSelectedModel: (next) =>
    set((s) => ({ selectedModel: resolveUpdater(s.selectedModel, next) })),
  setSelectedThinking: (next) =>
    set((s) => ({ selectedThinking: resolveUpdater(s.selectedThinking, next) })),
  setSelectedProvider: (next) =>
    set((s) => ({ selectedProvider: resolveUpdater(s.selectedProvider, next) })),
  setSelectedResearchMode: (next) =>
    set((s) => ({ selectedResearchMode: resolveUpdater(s.selectedResearchMode, next) })),
  setSelectedChatMode: (next) =>
    set((s) => ({ selectedChatMode: resolveUpdater(s.selectedChatMode, next) })),
  setChatSubmitting: (next) =>
    set((s) => ({ chatSubmitting: resolveUpdater(s.chatSubmitting, next) })),
  setVaultUploading: (next) =>
    set((s) => ({ vaultUploading: resolveUpdater(s.vaultUploading, next) })),
  setQuotedExcerpt: (next) =>
    set((s) => ({ quotedExcerpt: resolveUpdater(s.quotedExcerpt, next) })),
  setPendingManuscriptAction: (next) =>
    set((s) => ({ pendingManuscriptAction: resolveUpdater(s.pendingManuscriptAction, next) })),

  addMentionChip: (chip) =>
    set((s) => {
      if (s.mentionChips.some((c) => c.source === chip.source)) return s;
      return { mentionChips: [...s.mentionChips, chip] };
    }),
  removeMentionChip: (id) =>
    set((s) => ({ mentionChips: s.mentionChips.filter((c) => c.id !== id) })),
  clearMentionChips: () => set({ mentionChips: [] }),

  addPasteAttachmentFromText: (text) => {
    const attachment = buildPasteAttachment(text, get().pasteAttachments.length + 1);
    set((s) => ({ pasteAttachments: [...s.pasteAttachments, attachment] }));
    return attachment;
  },
  removePasteAttachment: (id) =>
    set((s) => ({ pasteAttachments: s.pasteAttachments.filter((a) => a.id !== id) })),
  clearPasteAttachments: () => set({ pasteAttachments: [] }),
}));
