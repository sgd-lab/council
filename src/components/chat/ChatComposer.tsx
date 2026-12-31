import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import {
  ArrowUp,
  ChevronDown,
  FileText,
  Maximize2,
  Minimize2,
  Paperclip,
  Plus,
  Quote,
  RotateCw,
  SlidersHorizontal,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { BooksMethodIcon, BrainResearchIcon, BridgeIcon, MessageAiIcon, PenNibIcon, StudioMicIcon, TelescopeIcon } from '../icons';
import type {
  ChatMessage,
  CostEstimateResult,
  CouncilSummary,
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
import { generatePersonalizedComposerPrompts } from '../../council/personalizedSuggestions';
import {
  getNextSessionSuggestionSeed,
  useUserResearchPreferences,
} from './ResearchTopicPrefsPopover';
import { formatCompactResearchModeLabel } from '../../design/editorialLayoutHelpers';
import { cn } from '../../lib/utils';
import {
  Button,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  OptionSelect,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Spinner,
  type SelectOption,
} from '../ui';
import { ModelPicker } from '../ui/ModelPicker';
import { ActionableErrorBanner } from '../ActionableErrorBanner';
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
import { normalizeResearchSkills, PROVIDER_OPTIONS, ScopedDocBadgeIcon } from './chatHelpers';
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from './ComposerPromptEditorTiptap';
import { ModelMentionChip } from './ModelMentionChip';
import {
  resolveActiveComposerOverlaySide,
  type ComposerOverlaySide,
} from './jumpToLatestLayout';
import type { ComposerMenuItem } from './useComposerMenuItems';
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

/** Guard window (ms) after stopping a run so a late click on Stop never submits a stale prompt. */
export const STOP_LANDED_CLICK_GUARD_MS = 500;

interface ChatModeOption {
  id: ChatRoutingMode;
  label: string;
  hint: string;
  placeholder: string;
  Icon: typeof BrainResearchIcon;
}

const CHAT_MODE_OPTIONS: ReadonlyArray<ChatModeOption> = [
  {
    id: 'auto',
    label: 'Auto',
    hint: 'Smart routing: chat, edit report, or research automatically',
    placeholder: 'Ask a question, update the report, add a diagram, or research a topic…',
    Icon: BrainResearchIcon,
  },
  {
    id: 'chat',
    label: 'Chat',
    hint: 'Fast conversational reply — never modifies the report',
    placeholder: 'Ask a question about the report or topic (chat reply only)…',
    Icon: MessageAiIcon,
  },
  {
    id: 'edit_report',
    label: 'Edit',
    hint: 'Update report text, or add a diagram, chart, or image',
    placeholder: 'Update a section, tighten prose, or add a diagram, chart, or image…',
    Icon: PenNibIcon,
  },
  {
    id: 'research',
    label: 'Research',
    hint: 'Deep or targeted multi-agent research',
    placeholder: 'Research a new topic or run deep multi-agent verification…',
    Icon: TelescopeIcon,
  },
];

export interface ChatComposerProps {
  summaries?: ReadonlyArray<CouncilSummary>;
  sessionTitle?: string;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  formError: string | null;
  setFormError: Dispatch<SetStateAction<string | null>>;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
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
  showSearchSettings?: boolean;
  onToggleSearchSettings?: () => void;
  shownCount?: number;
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
  bannerSlot?: ReactNode;
  routingPreset?: RoutingPresetId;
  onChangeRoutingPreset?: (preset: RoutingPresetId) => void;
  costEstimate?: CostEstimateResult | null;
  costEstimateLoading?: boolean;
  onOverlaySideChange?: (side: ComposerOverlaySide) => void;
}

export const ChatComposer = memo(function ChatComposer({
  summaries = [],
  sessionTitle,
  draft,
  setDraft,
  formError,
  setFormError,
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
  bannerSlot,
  routingPreset = 'balanced',
  onChangeRoutingPreset,
  onOverlaySideChange,
}: ChatComposerProps) {
  const [dismissedIdentifier, setDismissedIdentifier] = useState<string | null>(null);
  const [importingIdentifier, setImportingIdentifier] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [compactMenuOpen, setCompactMenuOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  useEffect(() => {
    if (!onOverlaySideChange) return;
    onOverlaySideChange(
      resolveActiveComposerOverlaySide({
        slashOrMentionOpen: slashMenuOpen,
        plusMenuOpen,
        modeMenuOpen: modeMenuOpen || compactMenuOpen,
        modelPickerOpen,
        presetPickerOpen: false,
      }),
    );
  }, [
    onOverlaySideChange,
    slashMenuOpen,
    plusMenuOpen,
    modeMenuOpen,
    compactMenuOpen,
    modelPickerOpen,
  ]);
  const { preferences: topicPrefs } = useUserResearchPreferences();
  const [promptSeed, setPromptSeed] = useState<number>(() => getNextSessionSuggestionSeed());
  const personalizedComposer = useMemo(
    () =>
      generatePersonalizedComposerPrompts({
        preferences: topicPrefs,
        summaries,
        documents,
        sessionTitle,
        hasMessages: messages.length > 0,
        chatMode,
        seed: promptSeed,
        count: 3,
      }),
    [topicPrefs, summaries, documents, sessionTitle, messages.length, chatMode, promptSeed],
  );

  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const audioUploadInputRef = useRef<HTMLInputElement>(null);
  const tiptapRef = useRef<ComposerPromptEditorHandle | null>(null);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // STOP_LANDED_CLICK_GUARD_MS: prevent a click intended for Stop from firing Submit right as a run finishes.
  const prevOrchestratingRef = useRef(isOrchestrating);
  const lastStopLandedAtRef = useRef(0);
  useEffect(() => {
    if (prevOrchestratingRef.current && !isOrchestrating) {
      lastStopLandedAtRef.current = Date.now();
    }
    prevOrchestratingRef.current = isOrchestrating;
  }, [isOrchestrating]);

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

  const docsById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  const detectedIdentifier = useMemo(() => {
    const found = detectSmartIdentifier(draft);
    if (!found || found.raw === dismissedIdentifier) return null;
    return found;
  }, [draft, dismissedIdentifier]);

  const showExpandToggle =
    composerExpanded || draft.length >= 160 || draft.split('\n').length > 3;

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

  const activeChatModeObj =
    CHAT_MODE_OPTIONS.find((o) => o.id === chatMode) ?? CHAT_MODE_OPTIONS[0];
  const ActiveModeIcon = activeChatModeObj.Icon;

  const searchMeshEnabled = selectedProvider !== 'auto';
  const handleToggleSearchMesh = () => {
    onChangeProvider(searchMeshEnabled ? 'auto' : 'openalex');
  };

  const handleResearchModeChange = (nextMode: ResearchMode) => {
    onChangeResearchMode(nextMode);
    if (onChangeRoutingPreset) {
      onChangeRoutingPreset(nextMode === 'fast' ? 'fast' : 'balanced');
    }
  };

  const guardedSubmit = (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (voiceBlocksSubmit) return;
    if (Date.now() - lastStopLandedAtRef.current < STOP_LANDED_CLICK_GUARD_MS) {
      return;
    }
    void onSubmit(e);
  };

  return (
    <form
      ref={composerFormRef}
      onSubmit={guardedSubmit}
      data-chat-composer-form=""
      {...workspaceAreaProps('composer', 3.5, 'Research prompt composer')}
      className="relative z-30 shrink-0 px-3 sm:px-4 pb-3 pt-1.5 bg-surface focus:outline-none"
    >
      <div className="max-w-(--chat-content-max-width) mx-auto relative">
        {formError && (
          <div className="mb-2">
            <ActionableErrorBanner
              error={formError}
              handlers={{
                open_providers: onOpenModelSettings,
                retry: () => setFormError(null),
              }}
              onDismiss={() => setFormError(null)}
              testId="chat-form-error"
            />
          </div>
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

        {detectedIdentifier && onQuickImportIdentifier && (
          <div
            data-testid="chat-smart-identifier-chip"
            className="mb-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-desk border border-accent/40 text-[12px]"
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
                <Spinner size="xs" className="text-accent shrink-0" />
              ) : (
                <BridgeIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">
                Detected {detectedIdentifier.kind}{' '}
                <strong className="font-mono font-semibold">{detectedIdentifier.label}</strong> —
                Import to Library &amp; Scope
              </span>
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon-tiny"
              onClick={() => setDismissedIdentifier(detectedIdentifier.raw)}
              aria-label="Dismiss detected identifier"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        )}

        {bannerSlot}

        {messages.length > 0 && draft.trim().length === 0 && !isOrchestrating && !quotedExcerpt && personalizedComposer.suggestions.length > 0 && (
          <div
            data-testid="chat-composer-suggestions"
            className="flex flex-wrap items-center gap-1.5 px-0.5 pb-0.5"
          >
            {personalizedComposer.suggestions.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid="chat-composer-suggestion-chip"
                onClick={() => {
                  setDraft(item.prompt);
                  tiptapRef.current?.setText(item.prompt);
                  window.requestAnimationFrame(() => tiptapRef.current?.focus());
                }}
                title={item.prompt}
                className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md border border-hairline bg-surface text-[11.5px] text-ink-secondary hover:text-ink hover:border-hairline-strong hover:bg-desk transition-colors max-w-[240px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="truncate">{item.label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPromptSeed((s) => s + 1)}
              aria-label="Refresh prompt suggestions"
              title="Refresh prompt suggestions"
              data-testid="chat-composer-refresh-suggestions-btn"
              className="inline-flex items-center justify-center size-6 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <RotateCw className="size-3" aria-hidden="true" />
            </button>
          </div>
        )}

        <div
          data-slot="composer-host"
          onPaste={onComposerPaste}
          className="relative z-10 pill-composer rounded-2xl border border-hairline-strong bg-surface-raised shadow-xs"
        >
          {(mentionChips.length > 0 ||
            pasteAttachments.length > 0 ||
            pastingUploadLabel ||
            (largePaste && onUploadVaultFiles) ||
            scopedDocIds.length > 0) && (
            <div className="px-3.5 pt-2.5 pb-0.5 flex flex-wrap items-center gap-1.5">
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
                  className="inline-flex items-center gap-1.5 rounded-md border border-accent/35 bg-accent-tint/70 px-2 h-6 text-[11px] font-medium text-accent max-w-[230px]"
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
                    className="rounded hover:bg-recessed p-0.5 shrink-0"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                </span>
              ))}

              {largePaste && onUploadVaultFiles && pasteAttachments.length === 0 && (
                <span className="inline-flex items-center gap-1 rounded-md border border-accent/35 bg-desk px-2 h-6 text-[11px]">
                  <button
                    type="button"
                    disabled={savingLargePaste}
                    onClick={() => void onSaveLargePasteAsMd()}
                    className="inline-flex items-center gap-1.5 text-accent hover:underline"
                  >
                    {savingLargePaste ? (
                      <Spinner size="xs" />
                    ) : (
                      <FileText className="size-3 shrink-0" aria-hidden="true" />
                    )}
                    <span>Save {largePaste.charCount.toLocaleString()} chars as .md</span>
                  </button>
                  <button
                    type="button"
                    onClick={onDismissLargePaste}
                    aria-label="Dismiss save as markdown"
                    className="p-0.5 text-ink-muted hover:text-ink"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </span>
              )}

              {pastingUploadLabel && (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-desk px-2 h-6 text-[11px] text-ink-secondary">
                  <Spinner size="xs" className="text-accent shrink-0" />
                  <span className="truncate">{pastingUploadLabel}</span>
                </span>
              )}

              {scopedDocIds.slice(0, 3).map((docId) => {
                const doc = docsById.get(docId);
                const label = doc ? doc.title || doc.filename : 'Library doc';
                return (
                  <span
                    key={docId}
                    data-testid={`chat-scoped-chip-${docId}`}
                    className="inline-flex items-center gap-1 pl-2 pr-1 h-6 rounded-md bg-accent-tint border border-accent/30 text-[11px] font-medium text-accent max-w-[190px]"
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
                        className="p-0.5 rounded hover:bg-surface/60 transition-colors shrink-0"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                );
              })}

              {scopedDocIds.length > 3 && (
                <Button
                  type="button"
                  variant="outline"
                  size="micro"
                  onClick={() => {
                    if (onScopedDocIdsChange) {
                      setPlusMenuView('scope');
                      setPlusMenuOpen(true);
                    } else {
                      onOpenVault?.();
                    }
                  }}
                  className="font-mono text-[10.5px]"
                >
                  +{scopedDocIds.length - 3} more
                </Button>
              )}

              {onClearScopedDocs && scopedDocIds.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="micro"
                  data-testid="chat-clear-scoped-docs-btn"
                  onClick={onClearScopedDocs}
                  aria-label="Clear library document scope"
                  className="text-ink-muted hover:text-signal-error"
                >
                  Clear
                </Button>
              )}
            </div>
          )}

          {quotedExcerpt && (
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
                    <Quote className="size-3 text-accent shrink-0" aria-hidden="true" />
                    <span className="text-[11px] font-medium text-ink shrink-0">
                      Selected from Report
                    </span>
                    {quotedExcerpt.sectionHeading && (
                      <span className="px-1.5 py-0.5 rounded bg-surface border border-hairline font-mono text-[10px] text-ink-muted truncate max-w-[180px]">
                        {quotedExcerpt.sectionHeading}
                      </span>
                    )}
                  </div>
                  {onClearQuotedExcerpt && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-tiny"
                      onClick={onClearQuotedExcerpt}
                      aria-label="Clear selected report excerpt"
                      data-testid="chat-quoted-excerpt-clear"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <p className="font-editorial text-[12.5px] text-ink-secondary leading-snug line-clamp-3">
                  {quotedExcerpt.text}
                </p>
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {[
                    { mode: 'explain' as const, label: 'Explain simply' },
                    { mode: 'verify' as const, label: 'Verify claim' },
                    { mode: 'simplify' as const, label: 'Simplify' },
                    { mode: 'challenge' as const, label: 'Counter-evidence' },
                  ].map((action) => (
                    <Button
                      key={action.mode}
                      type="button"
                      variant="outline"
                      size="micro"
                      disabled={submitting || isOrchestrating}
                      data-testid={`chat-quoted-excerpt-action-${action.mode}`}
                      onClick={() => void onQuotedQuickAction(action.mode)}
                    >
                      {action.label}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="px-3.5 pt-2.5 pb-1">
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
                  : personalizedComposer.placeholder
              }
              expanded={composerExpanded}
              models={editorModels}
              members={activeSession?.members ?? []}
              documents={documents}
              collections={collections}
              skills={allSkills}
              onSubmit={() => {
                if (!submitting && !isOrchestrating && !voiceBlocksSubmit) {
                  guardedSubmit();
                }
              }}
              onSelectMentionChip={handleSelectMentionChip}
              onSlashAction={handleSlashAction}
              onLargePasteToAttachment={handleLargePaste}
              onArrowUpEmpty={handleArrowUpEmpty}
              onMenuOpenChange={setSlashMenuOpen}
              className="w-full min-w-0"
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
                onAcceptCloudFallback={(mode) => void voice.acceptCloudFallback(mode)}
                onOpenSetup={voice.openSetupModal}
              />
            </div>
          )}

          <input
            ref={audioUploadInputRef}
            type="file"
            accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.flac"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void voice.transcribeFile(file);
            }}
            className="hidden"
            data-testid="chat-audio-upload-input"
          />

          {/* Unified composer footer */}
          <div className="@container/composer-footer px-2.5 pb-2 pt-1 flex items-center justify-between gap-1.5 min-w-0">
            <div className="flex items-center gap-1 min-w-0 flex-1">
              <Popover
                open={plusMenuOpen}
                onOpenChange={(next) => {
                  setPlusMenuOpen(next);
                  if (!next) setPlusMenuView('menu');
                }}
              >
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      variant={plusMenuOpen ? 'primary' : 'ghost'}
                      size="icon-sm"
                      aria-label="Add files, sources, or research skills"
                      data-testid="chat-attach-vault-btn"
                      title="Upload files, import DOI/Zotero, scope docs, or run a skill"
                      className="relative shrink-0"
                    />
                  }
                >
                  {vaultUploading ? (
                    <Spinner size="xs" className="text-accent" />
                  ) : (
                    <Plus className="size-4" aria-hidden="true" />
                  )}
                  {scopedDocIds.length > 0 && !vaultUploading && (
                    <span
                      title={`${scopedDocIds.length} scoped doc${scopedDocIds.length === 1 ? '' : 's'}`}
                      className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-accent text-[9px] font-mono font-semibold text-primary-foreground flex items-center justify-center"
                    >
                      {scopedDocIds.length}
                    </span>
                  )}
                </PopoverTrigger>
                <PopoverPopup
                  side="top"
                  align="start"
                  sideOffset={8}
                  className={cn('p-0 overflow-hidden', plusMenuView === 'scope' ? 'w-auto' : 'w-64 p-1.5')}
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
                    <div role="menu" data-testid="chat-plus-popover" className="space-y-0.5">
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
                          <Paperclip className="size-4 text-ink-muted shrink-0" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="font-medium leading-tight">Upload files</div>
                            <div className="text-[11px] text-ink-muted">PDF, DOCX, XLSX, CSV, MD</div>
                          </div>
                        </button>
                      )}

                      <button
                        type="button"
                        role="menuitem"
                        data-testid="chat-transcribe-audio-menu-item"
                        onClick={() => {
                          setPlusMenuOpen(false);
                          if (!voice.anyConfigured) {
                            voice.openSetupModal();
                          } else {
                            audioUploadInputRef.current?.click();
                          }
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                      >
                        <StudioMicIcon className="size-4 text-ink-muted shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="font-medium leading-tight">Transcribe audio file</div>
                          <div className="text-[11px] text-ink-muted">WAV, MP3, M4A, OGG, FLAC</div>
                        </div>
                      </button>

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
                          <Upload className="size-4 text-ink-muted shrink-0" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="font-medium leading-tight">Import DOI / Zotero / BibTeX</div>
                            <div className="text-[11px] text-ink-muted">Pull papers into Library</div>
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
                          <BooksMethodIcon className="size-4 text-ink-muted shrink-0" aria-hidden="true" />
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
                        <BrainResearchIcon className="size-4 text-accent shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="font-medium leading-tight">Research Skill (/)</div>
                          <div className="text-[11px] text-ink-muted">Audit, Matrix, Peer Review…</div>
                        </div>
                      </button>
                    </div>
                  )}
                </PopoverPopup>
              </Popover>

              {/* Unified mode + report depth selector (frees space so ModelPicker never truncates) */}
              <div className="hidden @[360px]/composer-footer:flex items-center shrink-0">
                <Menu open={modeMenuOpen} onOpenChange={setModeMenuOpen}>
                  <MenuTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid="chat-mode-selector"
                        title={`${activeChatModeObj.hint} · Report depth: ${routingPreset === 'max_rigor' ? 'Max rigor' : routingPreset}`}
                        aria-label={`Research mode and depth: ${formatCompactResearchModeLabel(
                          chatMode,
                          routingPreset === 'max_rigor' ? 'deep' : routingPreset,
                          searchMeshEnabled,
                        )}`}
                        className="h-7 shrink-0 gap-1 px-1.5 text-[11.5px] text-ink-secondary hover:text-ink whitespace-nowrap"
                      />
                    }
                  >
                    <ActiveModeIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                    <span>
                      {formatCompactResearchModeLabel(
                        chatMode,
                        routingPreset === 'max_rigor' ? 'deep' : routingPreset,
                        searchMeshEnabled,
                      )}
                    </span>
                    <ChevronDown className="size-3 text-ink-faint shrink-0" aria-hidden="true" />
                  </MenuTrigger>
                  <MenuPopup side="top" align="start" sideOffset={8} className="w-64">
                    <MenuGroup>
                      <MenuGroupLabel>Routing Mode</MenuGroupLabel>
                      <MenuRadioGroup
                        value={chatMode}
                        onValueChange={(v) => onChangeChatMode(v as ChatRoutingMode)}
                      >
                        {CHAT_MODE_OPTIONS.map((opt) => (
                          <MenuRadioItem
                            key={opt.id}
                            value={opt.id}
                            data-testid={`chat-mode-pill-${opt.id}`}
                          >
                            <div className="min-w-0">
                              <div className="text-[12px] font-medium text-ink">{opt.label}</div>
                              <div className="text-[10.5px] text-ink-muted truncate">{opt.hint}</div>
                            </div>
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuGroup>
                    {onChangeRoutingPreset && (
                      <>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuGroupLabel>Report Depth</MenuGroupLabel>
                          <MenuRadioGroup
                            value={routingPreset}
                            onValueChange={(v) => {
                              const next = v as RoutingPresetId;
                              onChangeRoutingPreset(next);
                              onChangeResearchMode(next === 'fast' ? 'fast' : 'deep');
                            }}
                          >
                            <MenuRadioItem value="fast" data-testid="chat-routing-preset-fast">
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-ink">Fast</div>
                                <div className="text-[10.5px] text-ink-muted truncate">Quick brief using fast models</div>
                              </div>
                            </MenuRadioItem>
                            <MenuRadioItem value="balanced" data-testid="chat-routing-preset-balanced">
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-ink">Balanced</div>
                                <div className="text-[10.5px] text-ink-muted truncate">Thorough report with strong synthesis &amp; audit</div>
                              </div>
                            </MenuRadioItem>
                            <MenuRadioItem value="max_rigor" data-testid="chat-routing-preset-max_rigor">
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-ink">Max rigor</div>
                                <div className="text-[10.5px] text-ink-muted truncate">Deep detailed report with strongest reasoning</div>
                              </div>
                            </MenuRadioItem>
                          </MenuRadioGroup>
                        </MenuGroup>
                      </>
                    )}
                    {onChangeProvider && (
                      <>
                        <MenuSeparator />
                        <div className="px-2 py-1.5 space-y-1">
                          <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                            Search Mesh Engine
                          </div>
                          <OptionSelect
                            id="chat-provider-select"
                            ariaLabel="Search engine routing"
                            value={selectedProvider}
                            options={PROVIDER_OPTIONS}
                            direction="up"
                            fullWidth
                            onChange={onChangeProvider}
                          />
                        </div>
                      </>
                    )}
                  </MenuPopup>
                </Menu>
              </div>

              {/* Compact ultra-narrow pane menu (< 360px) */}
              <div className="flex @[360px]/composer-footer:hidden items-center shrink-0">
                <Menu open={compactMenuOpen} onOpenChange={setCompactMenuOpen}>
                  <MenuTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Mode and report depth options"
                        title="Mode & report depth"
                        className="shrink-0"
                      />
                    }
                  >
                    <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                  </MenuTrigger>
                  <MenuPopup side="top" align="start" sideOffset={8} className="w-56">
                    <MenuGroup>
                      <MenuGroupLabel>Mode</MenuGroupLabel>
                      <MenuRadioGroup
                        value={chatMode}
                        onValueChange={(v) => onChangeChatMode(v as ChatRoutingMode)}
                      >
                        {CHAT_MODE_OPTIONS.map((opt) => (
                          <MenuRadioItem key={opt.id} value={opt.id}>
                            {opt.label}
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuGroup>
                    {onChangeRoutingPreset && (
                      <>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuGroupLabel>Report Depth</MenuGroupLabel>
                          <MenuRadioGroup
                            value={routingPreset}
                            onValueChange={(v) => {
                              const next = v as RoutingPresetId;
                              onChangeRoutingPreset(next);
                              onChangeResearchMode(next === 'fast' ? 'fast' : 'deep');
                            }}
                          >
                            <MenuRadioItem value="fast">Fast</MenuRadioItem>
                            <MenuRadioItem value="balanced">Balanced</MenuRadioItem>
                            <MenuRadioItem value="max_rigor">Max rigor</MenuRadioItem>
                          </MenuRadioGroup>
                        </MenuGroup>
                      </>
                    )}
                    <MenuSeparator />
                    <MenuItem onClick={onOpenModelSettings}>Manage models…</MenuItem>
                  </MenuPopup>
                </Menu>
              </div>

              {/* Generously sized ModelPicker so full model names stay legible in split-pane layouts */}
              <div className="min-w-0 flex-1 max-w-[220px] @[420px]/composer-footer:max-w-[260px]">
                <ModelPicker
                  id="gemini-model-select"
                  ariaLabel="Research model"
                  value={selectedModel}
                  models={propModels && propModels.length > 0 ? propModels : catalogModels}
                  totalCatalogCount={catalogTotal}
                  direction="up"
                  variant="subtle"
                  size="sm"
                  className="h-7 px-1.5 text-[11.5px] max-w-full"
                  onChange={handleModelSwitchWithDivider}
                  onOpenChange={setModelPickerOpen}
                  onManageModels={onOpenModelSettings}
                  thinkingLevel={reasoningState.effectiveValue as ThinkingLevelOption}
                  thinkingLevels={thinkingOptions.map((o) => ({
                    value: o.value,
                    label: o.label,
                    description: o.description,
                  }))}
                  onThinkingLevelChange={onChangeThinking}
                  searchMeshEnabled={searchMeshEnabled}
                  onToggleSearchMesh={handleToggleSearchMesh}
                  researchMode={researchMode}
                  onResearchModeChange={handleResearchModeChange}
                />
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {contextMeter}

              {showExpandToggle && (
                <Button
                  type="button"
                  variant={composerExpanded ? 'secondary' : 'ghost'}
                  size="icon-xs"
                  onClick={() => setComposerExpanded((v) => !v)}
                  aria-label={composerExpanded ? 'Collapse composer' : 'Expand composer'}
                  title={composerExpanded ? 'Collapse composer height' : 'Expand composer'}
                  data-testid="chat-composer-expand-btn"
                >
                  {composerExpanded ? (
                    <Minimize2 className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="size-3.5" aria-hidden="true" />
                  )}
                </Button>
              )}

              <Button
                type="button"
                variant={voice.state.phase === 'recording' ? 'destructive' : 'ghost'}
                size="icon-sm"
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
                    : voice.uploadingFile
                      ? 'Transcribing uploaded audio file'
                      : !voice.anyConfigured
                        ? 'Set up speech-to-text'
                        : `Dictate prompt (${dictationShortcutLabel})`
                }
                title={
                  voice.state.phase === 'recording'
                    ? 'Stop & insert into draft'
                    : voice.uploadingFile
                      ? 'Transcribing uploaded audio…'
                      : !voice.anyConfigured
                        ? 'Set up Speech-to-Text (Local TinyASR 34 MB or Cloud API)'
                        : `Voice dictation (${dictationShortcutLabel})`
                }
                data-testid="chat-voice-dictate-btn"
                className={cn(
                  'rounded-full',
                  (voiceBlocksSubmit || voice.uploadingFile) &&
                    voice.state.phase !== 'recording' &&
                    'text-accent bg-accent-tint',
                )}
              >
                {voice.uploadingFile ||
                voice.state.phase === 'preparing' ||
                voice.state.phase === 'transcribing' ||
                voice.state.phase === 'post-processing' ? (
                  <Spinner size="xs" />
                ) : (
                  <StudioMicIcon className="size-3.5" aria-hidden="true" />
                )}
              </Button>

              {isOrchestrating ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="icon"
                  disabled={stopping}
                  onClick={() => void onStop()}
                  aria-label="Stop generation"
                  title={stopping ? 'Stopping…' : 'Stop generation'}
                  className="size-9 sm:size-8 rounded-full shrink-0"
                >
                  <Square className="size-3.5 fill-current" aria-hidden="true" />
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  size="icon"
                  disabled={submitting || !draft.trim() || voiceBlocksSubmit}
                  aria-label={messages.length === 0 ? 'Start research' : 'Send message'}
                  title={messages.length === 0 ? 'Start research' : 'Send message'}
                  className="size-9 sm:size-8 rounded-full shrink-0"
                >
                  {submitting ? (
                    <Spinner size="xs" />
                  ) : (
                    <ArrowUp className="size-4" aria-hidden="true" />
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </form>
  );
});
