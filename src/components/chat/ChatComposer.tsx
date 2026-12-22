import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type Dispatch,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Compass,
  FileText,
  Link2,
  Loader2,
  Maximize2,
  MessageSquare,
  Mic,
  Minimize2,
  Paperclip,
  PencilLine,
  Plus,
  Quote,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  CostEstimateResult,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ResearchMode,
  RoutingPresetId,
  ThinkingLevelOption,
} from '../../council/types';
import type { ResearchSkill } from '../../council/researchSkills';
import { VAULT_ACCEPT_ATTRIBUTE } from '../../council/ragCore';
import type { resolveComposerReasoningState } from '../../council/reasoningSupport';
import type { LibraryCollection, LibraryDocument } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import { CustomSelect, type SelectOption } from '../CustomSelect';
import { ModelPicker } from '../ui/ModelPicker';
import { ActionableErrorBanner } from '../ActionableErrorBanner';
import { ResearchModeToggle } from '../ResearchModeToggle';
import {
  detectSmartIdentifier,
  InlineLibraryScopePopover,
} from '../InlineLibraryScopePopover';
import {
  formatBytesCompact,
  LARGE_PASTE_ATTACHMENT_BYTES,
  shouldConvertPasteToAttachment,
  type ComposerMentionChipData,
} from '../../lib/composerMentions';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import { useComposerStore } from '../../stores/composerStore';
import { useThreadStore } from '../../stores/threadStore';
import { PROVIDER_OPTIONS, ScopedDocBadgeIcon } from './chatHelpers';
import { ComposerPromptEditorTiptap, type ComposerPromptEditorHandle } from './ComposerPromptEditorTiptap';
import { ModelMentionChip } from './ModelMentionChip';
import { useComposerMenuItems, type ComposerMenuItem } from './useComposerMenuItems';
import { VoiceInputPill } from './VoiceInputPill';
import {
  useDictationShortcut,
  useVoiceInputSession,
  voiceInputBlocksSubmission,
} from '../../speech';
import type {
  ChatPaneSkillInput,
  ChatRoutingMode,
  LargePasteState,
  QuotedExcerpt,
  QuotedQuickActionMode,
} from './types';
import { normalizeResearchSkills } from './chatHelpers';

interface ChatModeOption {
  id: ChatRoutingMode;
  label: string;
  hint: string;
  placeholder: string;
  Icon: typeof Sparkles;
}

const CHAT_MODE_OPTIONS: ReadonlyArray<ChatModeOption> = [
  {
    id: 'auto',
    label: 'Auto',
    hint: 'Smart routing: chat, edit report, or research automatically',
    placeholder: 'Ask a question, update the report, add a diagram, or research a new topic…',
    Icon: Sparkles,
  },
  {
    id: 'chat',
    label: 'Chat',
    hint: 'Fast conversational reply — never modifies the report',
    placeholder: 'Ask a question about the report or topic (chat reply only)…',
    Icon: MessageSquare,
  },
  {
    id: 'edit_report',
    label: 'Edit Report',
    hint: 'Update report text, or add a diagram, chart, or image',
    placeholder: 'Update a section, tighten prose, or add a diagram, chart, or image…',
    Icon: PencilLine,
  },
  {
    id: 'research',
    label: 'Research',
    hint: 'Deep or targeted multi-agent research',
    placeholder: 'Research a new topic or run deep multi-agent verification…',
    Icon: Compass,
  },
];

export interface ChatComposerProps {
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  formError: string | null;
  setFormError: Dispatch<SetStateAction<string | null>>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  messages: ChatMessage[];
  submitting: boolean;
  isOrchestrating: boolean;
  stopping: boolean;
  selectedModel: string;
  models?: ModelCatalogEntry[];
  modelOptions: Array<SelectOption<string>>;
  onChangeModel: (model: string) => void;
  reasoningState: ReturnType<typeof resolveComposerReasoningState>;
  thinkingOptions: Array<SelectOption<ThinkingLevelOption>>;
  onChangeThinking: (level: ThinkingLevelOption) => void;
  selectedProvider: ProviderRoutingMode;
  onChangeProvider: (provider: ProviderRoutingMode) => void;
  showSearchSettings: boolean;
  onToggleSearchSettings: () => void;
  shownCount: number;
  catalogTotal: number;
  onOpenModelSettings: () => void;
  researchMode: ResearchMode;
  onChangeResearchMode: (mode: ResearchMode) => void;
  chatMode: ChatRoutingMode;
  onChangeChatMode: (mode: ChatRoutingMode) => void;
  vaultDocumentCount: number;
  vaultUploading: boolean;
  onUploadVaultFiles?: (files: File[]) => Promise<void>;
  onOpenVault?: () => void;
  onOpenImportModal?: () => void;
  scopedDocIds: string[];
  onScopedDocIdsChange?: (ids: string[]) => void;
  onClearScopedDocs?: () => void;
  documents: LibraryDocument[];
  collections: LibraryCollection[];
  onOpenDocument?: (doc: LibraryDocument) => void;
  plusMenuOpen: boolean;
  setPlusMenuOpen: Dispatch<SetStateAction<boolean>>;
  plusMenuView: 'menu' | 'scope';
  setPlusMenuView: Dispatch<SetStateAction<'menu' | 'scope'>>;
  onQuickImportIdentifier?: (identifier: string) => Promise<void>;
  onInvokeSkill?: (skill: ResearchSkill) => void;
  researchSkills?: Array<ResearchSkill | ChatPaneSkillInput>;
  quotedExcerpt: QuotedExcerpt | null;
  onClearQuotedExcerpt?: () => void;
  onQuotedQuickAction: (mode: QuotedQuickActionMode) => Promise<void>;
  pastingUploadLabel: string | null;
  largePaste: LargePasteState | null;
  savingLargePaste: boolean;
  onComposerPaste: (e: ClipboardEvent<HTMLElement>) => void;
  onSaveLargePasteAsMd: () => Promise<void>;
  onDismissLargePaste: () => void;
  onSubmit: (e?: FormEvent) => Promise<void>;
  onStop: () => Promise<void>;
  contextMeter?: ReactNode;
  routingPreset?: RoutingPresetId;
  onChangeRoutingPreset?: (preset: RoutingPresetId) => void;
  costEstimate?: CostEstimateResult | null;
  costEstimateLoading?: boolean;
}

export const ChatComposer = memo(function ChatComposer({
  draft,
  setDraft,
  formError,
  setFormError,
  textareaRef,
  messages,
  submitting,
  isOrchestrating,
  stopping,
  selectedModel,
  models: propModels,
  modelOptions,
  onChangeModel,
  reasoningState,
  thinkingOptions,
  onChangeThinking,
  selectedProvider,
  onChangeProvider,
  showSearchSettings,
  onToggleSearchSettings,
  shownCount,
  catalogTotal,
  onOpenModelSettings,
  researchMode,
  onChangeResearchMode,
  chatMode,
  onChangeChatMode,
  vaultDocumentCount,
  vaultUploading,
  onUploadVaultFiles,
  onOpenVault,
  onOpenImportModal,
  scopedDocIds,
  onScopedDocIdsChange,
  onClearScopedDocs,
  documents,
  collections,
  onOpenDocument,
  plusMenuOpen,
  setPlusMenuOpen,
  plusMenuView,
  setPlusMenuView,
  onQuickImportIdentifier,
  onInvokeSkill,
  researchSkills,
  quotedExcerpt,
  onClearQuotedExcerpt,
  onQuotedQuickAction,
  pastingUploadLabel,
  largePaste,
  savingLargePaste,
  onComposerPaste,
  onSaveLargePasteAsMd,
  onDismissLargePaste,
  onSubmit,
  onStop,
  contextMeter,
  routingPreset = 'balanced',
  onChangeRoutingPreset,
  costEstimate,
  costEstimateLoading = false,
}: ChatComposerProps) {
  const [cursorPos, setCursorPos] = useState(0);
  const [dismissedIdentifier, setDismissedIdentifier] = useState<string | null>(null);
  const [importingIdentifier, setImportingIdentifier] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);

  const plusMenuRef = useRef<HTMLDivElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const tiptapRef = useRef<ComposerPromptEditorHandle | null>(null);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const mentionChips = useComposerStore((s) => s.mentionChips);
  const addMentionChip = useComposerStore((s) => s.addMentionChip);
  const removeMentionChip = useComposerStore((s) => s.removeMentionChip);
  const pasteAttachments = useComposerStore((s) => s.pasteAttachments);
  const addPasteAttachmentFromText = useComposerStore((s) => s.addPasteAttachmentFromText);
  const removePasteAttachment = useComposerStore((s) => s.removePasteAttachment);

  const activeSession = useThreadStore((s) => s.session);
  const catalogModels = useThreadStore((s) => s.models);
  const recordModelSwitchDivider = useThreadStore((s) => s.recordModelSwitchDivider);

  // Draft-only voice dictation: NEVER auto-sends transcripts.
  const voice = useVoiceInputSession({
    ownerKey: activeSession?.id || 'draft',
    getText: () => draftRef.current,
    setDraftText: (nextText) => {
      setDraft(nextText);
      tiptapRef.current?.setText(nextText);
      if (formError) setFormError(null);
    },
    onDraftCommitted: () => {
      window.requestAnimationFrame(() => tiptapRef.current?.focus());
    },
  });
  const voiceBlocksSubmit = voiceInputBlocksSubmission(voice.state);
  const dictationShortcutLabel = useDictationShortcut({
    state: voice.state,
    start: voice.start,
    stop: voice.stop,
    cancel: voice.cancel,
    targetRef: composerFormRef,
  });

  const allSkills = useMemo<ResearchSkill[]>(
    () => normalizeResearchSkills(researchSkills),
    [researchSkills],
  );

  const editorModels = useMemo<ModelCatalogEntry[]>(() => {
    if (catalogModels.length > 0) return catalogModels;
    return modelOptions.map((opt) => ({
      id: opt.value,
      label: opt.label,
      shortLabel: opt.label,
      description: opt.description ?? '',
      tier: 'default' as const,
      supportedThinkingLevels: [],
      defaultThinkingLevel: 'MEDIUM' as const,
      quotaRemaining: 100,
      quotaResets: '',
      available: true,
    }));
  }, [catalogModels, modelOptions]);

  const handleModelSwitchWithDivider = (nextModel: string) => {
    if (nextModel && nextModel !== selectedModel && activeSession && messages.length > 0) {
      const lastMsg = messages[messages.length - 1];
      recordModelSwitchDivider({
        councilId: activeSession.id,
        fromModel: selectedModel,
        toModel: nextModel,
        afterMessageId: lastMsg?.id ?? null,
        afterMessageCount: messages.length,
      });
    }
    onChangeModel(nextModel);
  };

  const handleSlashAction = (item: Extract<ComposerMenuItem, { kind: 'slash' }>) => {
    if (item.action === 'skill' && item.skill) {
      if (item.skill.recommendedMode && item.skill.recommendedMode !== researchMode) {
        onChangeResearchMode(item.skill.recommendedMode);
      }
      if (onInvokeSkill) {
        setDraft('');
        onInvokeSkill(item.skill);
      } else {
        setDraft(item.skill.promptTemplate);
      }
      return;
    }
    if (item.action === 'clear') {
      setDraft('');
      tiptapRef.current?.clear();
      return;
    }
    if (item.action === 'model') {
      const idx = modelOptions.findIndex((o) => o.value === selectedModel);
      const next = modelOptions[(idx + 1) % Math.max(1, modelOptions.length)];
      if (next) handleModelSwitchWithDivider(next.value);
    }
  };

  const handleLargePaste = (text: string) => {
    if (shouldConvertPasteToAttachment(text, LARGE_PASTE_ATTACHMENT_BYTES)) {
      addPasteAttachmentFromText(text);
    }
  };

  // Suppress unused variable notice for legacy hook args
  void useComposerMenuItems;
  void textareaRef;
  void cursorPos;
  void setCursorPos;

  useEffect(() => {
    if (!plusMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false);
        setPlusMenuView('menu');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlusMenuOpen(false);
        setPlusMenuView('menu');
      }
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [plusMenuOpen, setPlusMenuOpen, setPlusMenuView]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const cap = composerExpanded ? 420 : 200;
    const minH = composerExpanded ? 180 : 44;
    el.style.height = 'auto';
    el.style.height = `${Math.min(cap, Math.max(minH, el.scrollHeight))}px`;
  }, [draft, composerExpanded, textareaRef]);

  const docsById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  const detectedIdentifier = useMemo(() => {
    const found = detectSmartIdentifier(draft);
    if (!found || found.raw === dismissedIdentifier) return null;
    return found;
  }, [draft, dismissedIdentifier]);

  const draftWordCount = useMemo(() => {
    const trimmed = draft.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [draft]);
  const draftTokenEst = Math.round(draftWordCount * 1.3);
  const showExpandToggle =
    composerExpanded || draft.length >= 120 || draft.split('\n').length > 2;

  const handleSelectMentionChip = (chip: ComposerMentionChipData) => {
    addMentionChip(chip);
    if (chip.kind === 'source' && chip.docId && onScopedDocIdsChange) {
      onScopedDocIdsChange(Array.from(new Set([...scopedDocIds, chip.docId])));
    }
  };

  const handleArrowUpEmpty = () => {
    if (draft.trim() === '' && messages.length > 0) {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
      if (lastUserMsg?.text) {
        setDraft(lastUserMsg.text);
        tiptapRef.current?.setText(lastUserMsg.text);
      }
    }
  };

  // Keep reference to handleKeyDown compatibility symbol unused safely
  void (0 as unknown as ReactKeyboardEvent<HTMLTextAreaElement>);

  return (
    <form
      ref={composerFormRef}
      onSubmit={(e) => {
        if (voiceBlocksSubmit) {
          e.preventDefault();
          return;
        }
        void onSubmit(e);
      }}
      data-chat-composer-form=""
      {...workspaceAreaProps('composer', 3.5, 'Research prompt composer')}
      className="shrink-0 px-4 pb-4 pt-2 bg-paper focus:outline-none"
    >
      <div className="max-w-3xl mx-auto space-y-2 relative">
        {formError && (
          <ActionableErrorBanner
            error={formError}
            handlers={{
              open_providers: onOpenModelSettings,
              retry: () => setFormError(null),
            }}
            onDismiss={() => setFormError(null)}
            testId="chat-form-error"
          />
        )}

        {onUploadVaultFiles && (
          <input
            ref={chatFileInputRef}
            type="file"
            multiple
            accept={VAULT_ACCEPT_ATTRIBUTE}
            className="hidden"
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              if (files.length > 0) {
                void onUploadVaultFiles(files).catch((err) => {
                  setFormError(
                    err instanceof Error ? err.message : 'Unable to attach file.',
                  );
                });
              }
              e.target.value = '';
            }}
          />
        )}

        <AnimatePresence>
          {detectedIdentifier && onQuickImportIdentifier && (
            <motion.div
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={COUNCIL_MOTION.springSnappy}
              data-testid="chat-smart-identifier-chip"
              className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-desk border border-accent/40 text-[12px]"
            >
              <button
                type="button"
                disabled={importingIdentifier}
                onClick={() => {
                  setImportingIdentifier(true);
                  void onQuickImportIdentifier(detectedIdentifier.raw)
                    .then(() => {
                      setDismissedIdentifier(detectedIdentifier.raw);
                    })
                    .catch((err) => {
                      setFormError(
                        err instanceof Error ? err.message : 'Unable to import identifier.',
                      );
                    })
                    .finally(() => setImportingIdentifier(false));
                }}
                className="inline-flex items-center gap-2 text-left text-ink hover:text-accent transition-colors min-w-0 flex-1 disabled:opacity-60"
              >
                {importingIdentifier ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" />
                ) : (
                  <Link2 className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">
                  Detected {detectedIdentifier.kind}{' '}
                  <strong className="font-mono font-semibold">
                    {detectedIdentifier.label}
                  </strong>{' '}
                  — Import to Library &amp; Scope
                </span>
              </button>
              <button
                type="button"
                onClick={() => setDismissedIdentifier(detectedIdentifier.raw)}
                aria-label="Dismiss detected identifier"
                className="p-0.5 rounded text-ink-muted hover:text-ink shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <div data-slot="composer-host" onPaste={onComposerPaste} className="pill-composer rounded-2xl">
          <div className="px-3 pt-2 pb-1.5 flex flex-wrap items-center justify-between gap-1.5 border-b border-hairline/60">
            <div
              role="radiogroup"
              aria-label="Chat routing mode"
              data-testid="chat-mode-selector"
              className="inline-flex flex-wrap items-center gap-0.5 rounded-xl bg-desk border border-hairline p-0.5 max-w-full"
            >
              {CHAT_MODE_OPTIONS.map(({ id, label, hint, Icon }) => {
                const active = chatMode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`chat-mode-pill-${id}`}
                    title={hint}
                    onClick={() => {
                      if (chatMode !== id) onChangeChatMode(id);
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors border ${
                      active
                        ? 'bg-paper text-ink border-hairline-strong shadow-2xs'
                        : 'border-transparent text-ink-muted hover:text-ink'
                    }`}
                  >
                    <Icon
                      className={`w-3 h-3 shrink-0 ${active ? 'text-accent' : 'text-ink-faint'}`}
                      aria-hidden="true"
                    />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
            <span className="hidden xl:inline font-mono text-[10px] text-ink-faint whitespace-nowrap">
              {chatMode === 'chat'
                ? 'Report untouched'
                : chatMode === 'edit_report'
                  ? 'Surgical edit'
                  : chatMode === 'research'
                    ? 'Multi-agent'
                    : 'Smart routing'}
            </span>
          </div>

          {(mentionChips.length > 0 || pasteAttachments.length > 0 || pastingUploadLabel || (largePaste && onUploadVaultFiles)) && (
            <div className="px-3.5 pt-2 pb-0.5 flex flex-wrap items-center gap-1.5">
              {mentionChips.map((chip) => (
                <ModelMentionChip
                  key={chip.id}
                  chip={chip}
                  compact
                  onRemove={(id) => removeMentionChip(id)}
                />
              ))}
              {pasteAttachments.map((att) => (
                <span
                  key={att.id}
                  data-slot="paste-attachment-pill"
                  data-attachment-bytes={att.byteLength}
                  className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent-tint/70 px-2 py-0.5 text-[11px] font-medium text-accent max-w-[230px]"
                  title={`${att.name} (${formatBytesCompact(att.byteLength)}) — ${att.preview}`}
                >
                  <FileText className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{att.name}</span>
                  <span className="font-mono text-[10px] text-ink-muted shrink-0">
                    {formatBytesCompact(att.byteLength)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${att.name}`}
                    onClick={() => removePasteAttachment(att.id)}
                    className="rounded hover:bg-black/10 p-0.5 shrink-0"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                </span>
              ))}
              {pastingUploadLabel && (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-desk px-2 py-0.5 text-[11px] text-ink-secondary">
                  <Loader2 className="size-3 animate-spin text-accent shrink-0" aria-hidden="true" />
                  <span className="truncate">{pastingUploadLabel}</span>
                </span>
              )}
              {largePaste && onUploadVaultFiles && (
                <button
                  type="button"
                  disabled={savingLargePaste}
                  onClick={() => void onSaveLargePasteAsMd()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-desk px-2 py-0.5 text-[11px] text-accent hover:underline"
                >
                  <FileText className="size-3 shrink-0" aria-hidden="true" />
                  <span>Save {largePaste.charCount.toLocaleString()} chars as .md</span>
                </button>
              )}
              {largePaste && (
                <button
                  type="button"
                  onClick={onDismissLargePaste}
                  aria-label="Dismiss large paste suggestion"
                  className="p-0.5 text-ink-muted hover:text-ink"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {scopedDocIds.length > 0 && (
            <div
              data-testid="chat-scoped-docs-pill"
              className="px-3.5 pt-2.5 pb-0.5 flex flex-wrap items-center gap-1.5"
            >
              {scopedDocIds.slice(0, 3).map((docId) => {
                const doc = docsById.get(docId);
                const label = doc ? doc.title || doc.filename : 'Library doc';
                return (
                  <span
                    key={docId}
                    data-testid={`chat-scoped-chip-${docId}`}
                    className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-accent-tint border border-accent/30 text-[11.5px] font-medium text-accent max-w-[190px]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (doc && onOpenDocument) onOpenDocument(doc);
                        else if (onScopedDocIdsChange) {
                          setPlusMenuView('scope');
                          setPlusMenuOpen(true);
                        } else {
                          onOpenVault?.();
                        }
                      }}
                      title={`Open ${label}`}
                      className="inline-flex items-center gap-1.5 min-w-0 hover:underline"
                    >
                      <ScopedDocBadgeIcon doc={doc} />
                      <span className="truncate">{label}</span>
                    </button>
                    {(onScopedDocIdsChange || onClearScopedDocs) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (onScopedDocIdsChange) {
                            onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId));
                          } else {
                            onClearScopedDocs?.();
                          }
                        }}
                        aria-label={`Remove ${label} from scope`}
                        className="p-0.5 rounded-full hover:bg-paper/60 transition-colors shrink-0"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                );
              })}

              {scopedDocIds.length > 3 && (
                <button
                  type="button"
                  onClick={() => {
                    if (onScopedDocIdsChange) {
                      setPlusMenuView('scope');
                      setPlusMenuOpen(true);
                    } else {
                      onOpenVault?.();
                    }
                  }}
                  className="px-2 py-0.5 rounded-full bg-desk border border-hairline text-[11px] font-mono text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors"
                >
                  +{scopedDocIds.length - 3} more
                </button>
              )}

              {onClearScopedDocs && scopedDocIds.length > 1 && (
                <button
                  type="button"
                  data-testid="chat-clear-scoped-docs-btn"
                  onClick={onClearScopedDocs}
                  aria-label="Clear library document scope"
                  className="text-[11px] text-ink-muted hover:text-signal-error transition-colors px-1"
                >
                  Clear
                </button>
              )}
            </div>
          )}

          <AnimatePresence>
            {quotedExcerpt && (
              <motion.div
                key={quotedExcerpt.id}
                initial={{ opacity: 0, y: -4, height: 0 }}
                animate={{ opacity: 1, y: 0, height: 'auto' }}
                exit={{ opacity: 0, y: -4, height: 0 }}
                transition={COUNCIL_MOTION.springSnappy}
                className="overflow-hidden"
              >
                <div className="px-3 pt-2.5 pb-0.5">
                  <div
                    data-testid="chat-quoted-excerpt-card"
                    className="relative overflow-hidden bg-desk border border-hairline rounded-xl pl-3.5 pr-2.5 py-2 space-y-1.5"
                  >
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 left-0 w-[2.5px] bg-accent"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Quote className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
                        <span className="text-[11px] font-medium text-ink shrink-0">
                          Selected from Report
                        </span>
                        {quotedExcerpt.sectionHeading && (
                          <span className="px-1.5 py-0.5 rounded-md bg-paper border border-hairline font-mono text-[10px] text-ink-muted truncate max-w-[180px]">
                            {quotedExcerpt.sectionHeading}
                          </span>
                        )}
                      </div>
                      {onClearQuotedExcerpt && (
                        <button
                          type="button"
                          onClick={onClearQuotedExcerpt}
                          aria-label="Clear selected report excerpt"
                          data-testid="chat-quoted-excerpt-clear"
                          className="p-0.5 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors shrink-0"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <p className="font-editorial text-[12.5px] text-ink-secondary leading-snug line-clamp-3">
                      {quotedExcerpt.text}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {[
                        { mode: 'explain' as const, label: 'Explain simply' },
                        { mode: 'verify' as const, label: 'Verify claim' },
                        { mode: 'simplify' as const, label: 'Simplify' },
                        { mode: 'challenge' as const, label: 'Counter-evidence' },
                      ].map((action) => (
                        <button
                          key={action.mode}
                          type="button"
                          disabled={submitting || isOrchestrating}
                          data-testid={`chat-quoted-excerpt-action-${action.mode}`}
                          onClick={() => void onQuotedQuickAction(action.mode)}
                          className="px-2 py-0.5 rounded-full bg-paper border border-hairline text-[11px] font-medium text-ink-secondary hover:text-accent hover:border-accent/40 transition-colors disabled:opacity-45"
                        >
                          {action.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex items-start gap-2 px-3 pt-2.5 pb-1.5">
            <div ref={plusMenuRef} className="relative pt-1 shrink-0">
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => {
                  setPlusMenuOpen((v) => {
                    if (v) setPlusMenuView('menu');
                    return !v;
                  });
                }}
                aria-expanded={plusMenuOpen}
                aria-haspopup="menu"
                aria-label="Add files, sources, or research skills"
                data-testid="chat-attach-vault-btn"
                title="Upload files, import DOI/Zotero, scope docs, or run a skill"
                className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors relative ${
                  plusMenuOpen
                    ? 'bg-ink text-paper border-ink'
                    : 'bg-desk border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong'
                }`}
              >
                {vaultUploading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-accent" aria-hidden="true" />
                ) : (
                  <Plus className="w-4 h-4" aria-hidden="true" />
                )}
                {scopedDocIds.length > 0 && !vaultUploading && (
                  <span
                    title={`${scopedDocIds.length} scoped doc${scopedDocIds.length === 1 ? '' : 's'}`}
                    className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-accent text-[9px] font-mono font-semibold text-white flex items-center justify-center"
                  >
                    {scopedDocIds.length}
                  </span>
                )}
              </motion.button>

              <AnimatePresence>
                {plusMenuOpen && (
                  <motion.div
                    initial={COUNCIL_MOTION.popoverSpring.initial}
                    animate={COUNCIL_MOTION.popoverSpring.animate}
                    exit={COUNCIL_MOTION.popoverSpring.exit}
                    transition={COUNCIL_MOTION.popoverSpring.transition}
                    className="absolute left-0 bottom-10 z-40"
                  >
                    {plusMenuView === 'scope' && onScopedDocIdsChange ? (
                      <InlineLibraryScopePopover
                        documents={documents}
                        collections={collections}
                        scopedDocIds={scopedDocIds}
                        onScopedDocIdsChange={onScopedDocIdsChange}
                        onBack={() => setPlusMenuView('menu')}
                        onClose={() => {
                          setPlusMenuOpen(false);
                          setPlusMenuView('menu');
                        }}
                        onOpenFullLibrary={onOpenVault}
                        onOpenDocument={onOpenDocument}
                      />
                    ) : (
                      <div
                        role="menu"
                        data-testid="chat-plus-popover"
                        className="w-64 popover-surface rounded-xl p-1.5 space-y-0.5"
                      >
                        {onUploadVaultFiles && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              chatFileInputRef.current?.click();
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                          >
                            <Paperclip className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                            <div className="min-w-0">
                              <div className="font-medium leading-tight">Upload files</div>
                              <div className="text-[11px] text-ink-muted">PDF, DOCX, XLSX, CSV, MD</div>
                            </div>
                          </button>
                        )}

                        {(onOpenImportModal || onOpenVault) && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              if (onOpenImportModal) onOpenImportModal();
                              else onOpenVault?.();
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                          >
                            <Upload className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                            <div className="min-w-0">
                              <div className="font-medium leading-tight">Import DOI / Zotero / BibTeX</div>
                              <div className="text-[11px] text-ink-muted">Pull papers directly to Library</div>
                            </div>
                          </button>
                        )}

                        {(onScopedDocIdsChange || onOpenVault) && (
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="chat-scope-library-docs-btn"
                            onClick={() => {
                              if (onScopedDocIdsChange) {
                                setPlusMenuView('scope');
                              } else {
                                setPlusMenuOpen(false);
                                onOpenVault?.();
                              }
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                          >
                            <BookOpen className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                            <div className="min-w-0">
                              <div className="font-medium leading-tight">Scope library docs</div>
                              <div className="text-[11px] text-ink-muted">
                                {vaultDocumentCount > 0
                                  ? `${vaultDocumentCount} indexed in library`
                                  : 'Ground chat in your files'}
                              </div>
                            </div>
                          </button>
                        )}

                        <div className="my-1 border-t border-hairline" />

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setPlusMenuOpen(false);
                            setDraft('/');
                            tiptapRef.current?.setText('/');
                            window.requestAnimationFrame(() => tiptapRef.current?.focus());
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                        >
                          <Sparkles className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="font-medium leading-tight">Use a Research Skill (/)</div>
                            <div className="text-[11px] text-ink-muted">Audit, Matrix, Peer Review…</div>
                          </div>
                        </button>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <ComposerPromptEditorTiptap
              ref={tiptapRef}
              value={draft}
              onChange={(nextValue) => {
                setDraft(nextValue);
                if (formError) setFormError(null);
              }}
              placeholder={
                quotedExcerpt
                  ? 'Ask anything about this report excerpt…'
                  : (CHAT_MODE_OPTIONS.find((o) => o.id === chatMode)?.placeholder ??
                    'Ask a question, use @model/@agent/@source, or type / for commands…')
              }
              expanded={composerExpanded}
              models={editorModels}
              members={activeSession?.members ?? []}
              documents={documents}
              collections={collections}
              skills={allSkills}
              onSubmit={() => {
                if (!submitting && !isOrchestrating && !voiceBlocksSubmit) {
                  void onSubmit();
                }
              }}
              onSelectMentionChip={handleSelectMentionChip}
              onSlashAction={handleSlashAction}
              onLargePasteToAttachment={handleLargePaste}
              onArrowUpEmpty={handleArrowUpEmpty}
              onPasteFallback={onComposerPaste}
              className="flex-1 min-w-0"
            />
          </div>

          {voice.state.phase !== 'idle' && (
            <div className="px-3 pb-1.5">
              <VoiceInputPill
                state={voice.state}
                providers={voice.providers}
                selectedProvider={voice.selectedProvider}
                onSelectProvider={voice.setSelectedProvider}
                levelBus={voice.levelBus}
                onStop={() => void voice.stop()}
                onCancel={voice.cancel}
                onRetry={() => void voice.start()}
              />
            </div>
          )}

          <div className="px-3 pb-2.5 pt-1 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <ModelPicker
                id="gemini-model-select"
                ariaLabel="Research model"
                value={selectedModel}
                models={propModels && propModels.length > 0 ? propModels : catalogModels}
                totalCatalogCount={catalogTotal}
                direction="up"
                onChange={handleModelSwitchWithDivider}
                onManageModels={onOpenModelSettings}
              />

              {reasoningState.visible && reasoningState.interactive ? (
                <CustomSelect
                  id="gemini-thinking-select"
                  ariaLabel="Thinking level"
                  prefix="Think:"
                  value={reasoningState.effectiveValue as ThinkingLevelOption}
                  options={thinkingOptions}
                  direction="up"
                  minMenuWidth="w-56"
                  onChange={onChangeThinking}
                />
              ) : reasoningState.mode === 'fixed' && reasoningState.badgeLabel ? (
                <span
                  data-testid="fixed-thinking-badge"
                  title="This model uses fixed internal reasoning that cannot be overridden"
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full border border-hairline bg-desk text-[11px] font-mono text-ink-muted whitespace-nowrap select-none"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-accent" aria-hidden="true" />
                  {reasoningState.badgeLabel}
                </span>
              ) : null}

              {onChangeRoutingPreset ? (
                <CustomSelect
                  id="routing-preset-select"
                  ariaLabel="Cost and quality routing preset"
                  value={routingPreset}
                  options={[
                    { value: 'fast', label: 'Fast', description: 'Budget/mini models across stages' },
                    { value: 'balanced', label: 'Balanced', description: 'Cheap scouts, strong synthesis & audit' },
                    { value: 'max_rigor', label: 'Max rigor', description: 'Strongest reasoning across authoring & audit' },
                  ]}
                  direction="up"
                  minMenuWidth="w-60"
                  onChange={(next) => {
                    onChangeRoutingPreset(next);
                    onChangeResearchMode(next === 'fast' ? 'fast' : 'deep');
                  }}
                />
              ) : (
                <ResearchModeToggle
                  value={researchMode}
                  onChange={onChangeResearchMode}
                  testId="research-mode-toggle"
                  fastTestId="research-mode-fast"
                  deepTestId="research-mode-deep"
                />
              )}
            </div>

            <div className="flex items-center gap-1.5 ml-auto shrink-0">
              {costEstimateLoading ? (
                <span
                  data-testid="composer-cost-estimate-loading"
                  className="font-mono text-[10.5px] tabular-nums text-ink-faint select-none px-1.5 py-0.5 rounded-full border border-hairline bg-desk hidden sm:inline"
                >
                  Est. …
                </span>
              ) : costEstimate ? (
                <span
                  data-testid="composer-cost-estimate-pill"
                  title={`Estimated ${costEstimate.estimatedInputTokens.toLocaleString()} in / ${costEstimate.estimatedOutputTokens.toLocaleString()} out tokens · ~${costEstimate.estimatedDurationSec.low}–${costEstimate.estimatedDurationSec.high}s · ${costEstimate.disclaimer}`}
                  className={`font-mono text-[10.5px] tabular-nums select-none px-2 py-0.5 rounded-full border hidden sm:inline ${
                    costEstimate.exceedsCap
                      ? 'border-error-border bg-error-tint text-signal-error'
                      : 'border-hairline bg-desk text-ink-muted'
                  }`}
                >
                  ~${costEstimate.lowUsd < 0.01 ? costEstimate.lowUsd.toFixed(3) : costEstimate.lowUsd.toFixed(2)}–${costEstimate.highUsd < 0.01 ? costEstimate.highUsd.toFixed(3) : costEstimate.highUsd.toFixed(2)}
                </span>
              ) : null}

              {contextMeter}

              {draftWordCount >= 20 && (
                <span
                  data-testid="chat-word-token-estimator"
                  title={`Estimated ${draftWordCount} words (~${draftTokenEst} tokens)`}
                  className="font-mono text-[10.5px] tabular-nums text-ink-faint select-none px-1 hidden sm:inline"
                >
                  {draftWordCount}w · ~{draftTokenEst} tok
                </span>
              )}

              {showExpandToggle && (
                <button
                  type="button"
                  onClick={() => setComposerExpanded((v) => !v)}
                  aria-label={composerExpanded ? 'Collapse composer' : 'Expand composer'}
                  title={composerExpanded ? 'Collapse composer height' : 'Expand composer for long briefs'}
                  data-testid="chat-composer-expand-btn"
                  className={`w-7 h-7 rounded-full border flex items-center justify-center transition-colors ${
                    composerExpanded
                      ? 'border-ink text-ink bg-recessed'
                      : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
                  }`}
                >
                  {composerExpanded ? (
                    <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
              )}

              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => {
                  if (voice.state.phase === 'recording') {
                    void voice.stop();
                  } else if (voiceBlocksSubmit) {
                    voice.cancel();
                  } else {
                    void voice.start();
                  }
                }}
                aria-pressed={voice.state.phase === 'recording'}
                aria-label={
                  voice.state.phase === 'recording'
                    ? 'Stop voice dictation and insert into draft'
                    : `Dictate prompt (${dictationShortcutLabel})`
                }
                title={
                  voice.state.phase === 'recording'
                    ? 'Stop & insert into draft (never auto-sends)'
                    : `Voice dictation (${dictationShortcutLabel}) — inserts into draft only`
                }
                data-testid="chat-voice-dictate-btn"
                className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors ${
                  voice.state.phase === 'recording'
                    ? 'border-error-border bg-error-tint text-signal-error'
                    : voiceBlocksSubmit
                      ? 'border-accent/40 bg-accent-tint text-accent'
                      : voice.state.phase === 'error'
                        ? 'border-error-border text-signal-error hover:bg-error-tint'
                        : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
                }`}
              >
                {voice.state.phase === 'preparing' ||
                voice.state.phase === 'transcribing' ||
                voice.state.phase === 'post-processing' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </motion.button>

              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={onToggleSearchSettings}
                aria-expanded={showSearchSettings}
                aria-label="Search engine and model options"
                title="Search engine & model customization"
                className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors ${
                  showSearchSettings || selectedProvider !== 'auto'
                    ? 'border-ink text-ink bg-recessed'
                    : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              </motion.button>

              {isOrchestrating ? (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  disabled={stopping}
                  onClick={() => void onStop()}
                  aria-label="Stop generation"
                  title={stopping ? 'Stopping…' : 'Stop generation'}
                  className="w-8 h-8 rounded-full bg-signal-error text-paper hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center shrink-0"
                >
                  <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                </motion.button>
              ) : (
                <motion.button
                  type="submit"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  disabled={submitting || !draft.trim() || voiceBlocksSubmit}
                  aria-label={messages.length === 0 ? 'Start research' : 'Send message'}
                  title={messages.length === 0 ? 'Start research' : 'Send message'}
                  className="btn-ink w-8 h-8 rounded-full disabled:opacity-35 flex items-center justify-center shrink-0"
                >
                  {submitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <ArrowUp className="w-4 h-4" aria-hidden="true" />
                  )}
                </motion.button>
              )}
            </div>
          </div>

          <AnimatePresence initial={false}>
            {showSearchSettings && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={COUNCIL_MOTION.springSnappy}
                className="overflow-hidden"
              >
                <div className="px-3.5 py-2.5 border-t border-hairline bg-desk rounded-b-2xl flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-secondary">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-ink">Search Mesh:</span>
                    <CustomSelect
                      id="chat-provider-select"
                      ariaLabel="Search engine routing"
                      value={selectedProvider}
                      options={PROVIDER_OPTIONS}
                      direction="up"
                      minMenuWidth="w-64"
                      onChange={onChangeProvider}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={onOpenModelSettings}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ink hover:text-accent transition-colors whitespace-nowrap"
                  >
                    <span>
                      Customize models ({shownCount}/{catalogTotal})
                    </span>
                    <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </form>
  );
});
