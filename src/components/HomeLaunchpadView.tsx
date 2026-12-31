import {
  memo, useEffect, useMemo, useRef, useState,
  type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  ArrowUpRight,
  FileText,
  Folder,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Paperclip,
  Plus,
  RotateCw,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { BooksMethodIcon, BrainResearchIcon, BridgeIcon, StudioMicIcon, TelescopeIcon } from './icons';
import { VoiceInputPill } from './chat/VoiceInputPill';
import { useVoiceInputSession, voiceInputBlocksSubmission } from '../speech';
import type {
  CostEstimateResult,
  CouncilSummary,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ResearchMode,
  RoutingPresetId,
  ThinkingLevelOption,
} from '../council/types';
import { councilClient, type LibraryCollection, type LibraryDocument } from '../council/client';
import { filterResearchSkills, type ResearchSkill } from '../council/researchSkills';
import { resolveComposerReasoningState } from '../council/reasoningSupport';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import { COUNCIL_MOTION } from '../design/motion';
import { formatUsd } from '../lib/utils';
import {
  Button,
  CursorGlowSurface,
  EdgeFadeRow,
  OptionSelect,
  ScrollReveal,
  Spinner,
  StaggerGroup,
  StaggerItem,
  type SelectOption,
} from './ui';
import { ModelPicker } from './ui/ModelPicker';
import {
  detectSmartIdentifier, findActiveAtMention, formatDocBadge, InlineLibraryScopePopover,
  loadComposerDraft, matchesDocumentQuery, saveComposerDraft,
} from './InlineLibraryScopePopover';
import { validatePromptSize, validateUploadBatch } from './chat/longChatHelpers';
import { requestPastePreview } from './pastePreviewEvents';
import { OnboardingChecklistCard } from './OnboardingChecklistCard';
import { generatePersonalizedComposerPrompts } from '../council/personalizedSuggestions';
import {
  getNextSessionSuggestionSeed,
  ResearchTopicPrefsPopover,
  useUserResearchPreferences,
} from './chat/ResearchTopicPrefsPopover';

export interface HomeLaunchpadViewProps {
  summaries: CouncilSummary[];
  documents: LibraryDocument[];
  collections: LibraryCollection[];
  skills: ResearchSkill[];
  models: ModelCatalogEntry[];
  totalModelCount?: number;
  selectedModel: string;
  selectedThinking: ThinkingLevelOption;
  selectedProvider: ProviderRoutingMode;
  researchMode: ResearchMode;
  onChangeModel: (model: string) => void;
  onChangeThinking: (level: ThinkingLevelOption) => void;
  onChangeProvider: (provider: ProviderRoutingMode) => void;
  onChangeResearchMode: (mode: ResearchMode) => void;
  onOpenModelSettings: () => void;
  scopedDocIds: string[];
  onScopedDocIdsChange: (ids: string[]) => void;
  vaultUploading?: boolean;
  submitting: boolean;
  onLaunchPrompt: (prompt: string, opts?: { scopedDocIds?: string[] }) => Promise<void>;
  onSelectSession: (councilId: string) => void;
  onUploadFiles: (files: File[]) => Promise<void>;
  onOpenLibrary: () => void;
  onOpenImportModal: () => void;
  onStartNewResearch: () => void;
  onChatWithDocument: (doc: LibraryDocument) => void;
  onChatWithFolder: (collection: LibraryCollection) => void;
  onOpenDocument?: (doc: LibraryDocument) => void;
  onQuickImportIdentifier?: (identifier: string) => Promise<void>;
  hasProviderConfigured?: boolean;
  onOpenAudit?: () => void;
  onOpenNoveltyCheck?: () => void;
  onCreateBlankDocument?: () => void;
  onOpenImportManuscript?: () => void;
}

export type SearchScopeMode = 'local_library' | 'scholarly' | 'scholarly_web';

const SCHOLARLY_PROVIDER_MODES = new Set<ProviderRoutingMode>(['openalex', 'arxiv', 'pubmed', 'crossref']);

export const SEARCH_SCOPE_OPTIONS: Array<SelectOption<SearchScopeMode>> = [
  { value: 'local_library', label: 'Local Library Only', description: 'Ground answers strictly in your uploaded library documents' },
  { value: 'scholarly', label: 'Scholarly Databases', description: 'Search peer-reviewed literature across OpenAlex, PubMed, arXiv & Crossref' },
  { value: 'scholarly_web', label: 'Scholarly + Web', description: 'Combine scholarly databases with live web search engines' },
];

export function resolveSearchScopeFromProvider(provider: ProviderRoutingMode, localOnlyActive: boolean): SearchScopeMode {
  if (localOnlyActive) return 'local_library';
  return SCHOLARLY_PROVIDER_MODES.has(provider) ? 'scholarly' : 'scholarly_web';
}

export function mapSearchScopeToProvider(scope: SearchScopeMode): ProviderRoutingMode {
  return scope === 'scholarly' ? 'openalex' : 'auto';
}

function formatRelativeAgo(iso?: string): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return 'Recently';
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 60) return 'Just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return day < 30 ? `${day}d ago` : `${Math.floor(day / 30)}mo ago`;
}

type MentionItem =
  | { kind: 'folder'; id: string; label: string; docIds: string[]; count: number }
  | { kind: 'doc'; id: string; label: string; badge: string; doc: LibraryDocument };

const LARGE_PASTE_THRESHOLD = 2500;
const CHIP_MOTION = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 4 },
  transition: COUNCIL_MOTION.springSnappy,
};

const formatCompactTimestamp = (date = new Date()) =>
  [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');

function getImageExtension(mimeType: string): string {
  const t = mimeType.toLowerCase();
  if (t.includes('jpeg') || t.includes('jpg')) return '.jpg';
  if (t.includes('webp')) return '.webp';
  if (t.includes('gif')) return '.gif';
  if (t.includes('svg')) return '.svg';
  return '.png';
}

function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const rawFiles: File[] = [];
  if (clipboardData.items?.length) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) rawFiles.push(f);
      }
    }
  }
  if (!rawFiles.length && clipboardData.files?.length) rawFiles.push(...Array.from(clipboardData.files));
  if (!rawFiles.length) return [];

  const stamp = formatCompactTimestamp();
  return rawFiles.map((file, idx) => {
    const trimmed = (file.name || '').trim();
    const isGenericImage =
      file.type.startsWith('image/') &&
      (!trimmed || /^image\.(png|jpe?g|webp|gif|svg)$/i.test(trimmed) || /^blob$/i.test(trimmed));
    if (!isGenericImage) return file;
    const suffix = rawFiles.length > 1 ? `-${idx + 1}` : '';
    return new File([file], `pasted-image-${stamp}${suffix}${getImageExtension(file.type)}`, {
      type: file.type || 'image/png',
      lastModified: Date.now(),
    });
  });
}

const isImageDocument = (doc?: LibraryDocument | null) =>
  Boolean(
    doc &&
      (doc.kind === 'image' ||
        doc.mimeType?.toLowerCase().startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|svg)$/i.test(doc.filename || '')),
  );

const ScopedDocBadgeIcon = memo(function ScopedDocBadgeIcon({ doc }: { doc?: LibraryDocument }) {
  const [imgFailed, setImgFailed] = useState(false);
  if (doc && isImageDocument(doc)) {
    return !imgFailed ? (
      <img
        src={councilClient.getLibraryFileUrl(doc.id)}
        alt=""
        onError={() => setImgFailed(true)}
        className="w-4 h-4 rounded object-cover shrink-0 border border-accent/20"
      />
    ) : (
      <ImageIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
    );
  }
  return <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />;
});

const ActionBannerChip = memo(function ActionBannerChip({
  testId, busy, icon, label, dismissLabel, onAction, onDismiss,
}: {
  testId: string; busy: boolean; icon: ReactNode; label: ReactNode; dismissLabel: string;
  onAction: () => void; onDismiss: () => void;
}) {
  return (
    <motion.div
      {...CHIP_MOTION}
      data-testid={testId}
      className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-surface-raised border border-accent/40 text-[12px]"
    >
      <button
        type="button"
        disabled={busy}
        onClick={onAction}
        className="inline-flex items-center gap-2 text-left text-foreground hover:text-accent transition-colors min-w-0 flex-1 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent rounded"
      >
        {busy ? <Spinner size="xs" /> : icon}
        <span className="truncate">{label}</span>
      </button>
      <Button
        variant="ghost"
        size="icon-micro"
        onClick={onDismiss}
        aria-label={dismissLabel}
        className="shrink-0 text-muted-foreground hover:text-foreground"
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </Button>
    </motion.div>
  );
});

const ComposerPopover = memo(function ComposerPopover({
  open, testId, ariaLabel, heading, hint, className = '', children,
}: {
  open: boolean; testId: string; ariaLabel: string; heading: string; hint: string; className?: string; children: ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          {...COUNCIL_MOTION.popoverSpring}
          data-testid={testId}
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-xl p-1.5 ${className}`}
        >
          <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
            <span>{heading}</span>
            <span>{hint}</span>
          </div>
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
});

const RecentSessionRow = memo(function RecentSessionRow({
  item, onSelect,
}: { item: CouncilSummary; onSelect: (id: string) => void }) {
  const wordsLabel =
    item.wordCount > 0 ? `${item.wordCount.toLocaleString()} words` : null;
  const relativeLabel = formatRelativeAgo(item.updatedAt);

  return (
    <button
      type="button"
      onClick={() => onSelect(item.id)}
      data-testid={`home-recent-${item.id}`}
      className="group w-full px-1 py-2.5 text-left flex items-center justify-between gap-4 hover:bg-recessed/50 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent transition-colors"
    >
      <span className="text-[13.5px] font-medium text-foreground group-hover:text-accent transition-colors truncate min-w-0 flex-1">
        {item.title}
      </span>
      <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
        {wordsLabel && (
          <>
            <span className="hidden sm:inline">{wordsLabel}</span>
            <span className="hidden sm:inline opacity-45" aria-hidden="true">·</span>
          </>
        )}
        <span>{relativeLabel}</span>
        <ArrowUpRight
          className="w-3.5 h-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
          aria-hidden="true"
        />
      </div>
    </button>
  );
});

export const HomeLaunchpadView = memo(function HomeLaunchpadView(props: HomeLaunchpadViewProps) {
  const {
    summaries, documents, collections, skills, models, totalModelCount, selectedModel, selectedThinking,
    selectedProvider, researchMode, onChangeModel, onChangeThinking, onChangeProvider, onChangeResearchMode,
    onOpenModelSettings, scopedDocIds, onScopedDocIdsChange, vaultUploading = false, submitting,
    onLaunchPrompt, onSelectSession, onUploadFiles, onOpenLibrary, onOpenImportModal, onStartNewResearch,
    onOpenDocument, onQuickImportIdentifier, hasProviderConfigured, onOpenAudit, onOpenNoveltyCheck,
    onCreateBlankDocument, onOpenImportManuscript,
  } = props;

  const [prompt, setPrompt] = useState<string>(() => loadComposerDraft('home'));
  const [cursorPos, setCursorPos] = useState(0);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuView, setPlusMenuView] = useState<'menu' | 'scope'>('menu');
  const [showSearchSettings, setShowSearchSettings] = useState(false);
  const [localOnlyScope, setLocalOnlyScope] = useState(false);
  const [skillActiveIndex, setSkillActiveIndex] = useState(0);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [dismissedIdentifier, setDismissedIdentifier] = useState<string | null>(null);
  const [importingIdentifier, setImportingIdentifier] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [pastingUploadLabel, setPastingUploadLabel] = useState<string | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [largePaste, setLargePaste] = useState<{ text: string; charCount: number } | null>(null);
  const [savingLargePaste, setSavingLargePaste] = useState(false);
  const [routingPreset, setRoutingPreset] = useState<RoutingPresetId>(() =>
    researchMode === 'fast' ? 'fast' : 'balanced',
  );
  const [costEstimate, setCostEstimate] = useState<CostEstimateResult | null>(null);
  const [costEstimateLoading, setCostEstimateLoading] = useState(false);
  const { preferences: topicPrefs, updatePreferences: updateTopicPrefs } =
    useUserResearchPreferences();
  const [promptSuggestionSeed, setPromptSuggestionSeed] = useState<number>(() =>
    getNextSessionSuggestionSeed(),
  );
  const [showInspiration, setShowInspiration] = useState(false);
  const personalizedComposer = useMemo(
    () =>
      generatePersonalizedComposerPrompts({
        preferences: topicPrefs,
        summaries,
        documents,
        seed: promptSuggestionSeed,
        count: 3,
      }),
    [topicPrefs, summaries, documents, promptSuggestionSeed],
  );

  const handleRoutingPresetChange = (next: RoutingPresetId) => {
    setRoutingPreset(next);
    onChangeResearchMode(next === 'fast' ? 'fast' : 'deep');
  };

  useEffect(() => {
    if (researchMode === 'fast' && routingPreset !== 'fast') {
      setRoutingPreset('fast');
    } else if (researchMode === 'deep' && routingPreset === 'fast') {
      setRoutingPreset('balanced');
    }
  }, [researchMode, routingPreset]);

  useEffect(() => {
    const trimmed = prompt.trim();
    if (trimmed.length < 8) {
      setCostEstimate(null);
      setCostEstimateLoading(false);
      return;
    }
    let cancelled = false;
    setCostEstimateLoading(true);
    const timer = window.setTimeout(() => {
      councilClient
        .estimateRunCost({
          prompt: trimmed,
          preset: routingPreset,
          researchMode,
          model: selectedModel,
          corpusDocCount: scopedDocIds.length,
        })
        .then((est) => {
          if (!cancelled) setCostEstimate(est);
        })
        .catch(() => {
          if (!cancelled) setCostEstimate(null);
        })
        .finally(() => {
          if (!cancelled) setCostEstimateLoading(false);
        });
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [prompt, routingPreset, researchMode, selectedModel, scopedDocIds.length]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioUploadRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;

  const voice = useVoiceInputSession({
    ownerKey: 'home-launchpad',
    getText: () => promptRef.current,
    setDraftText: (nextText) => {
      setPrompt(nextText);
      setCursorPos(nextText.length);
    },
    onDraftCommitted: () => {
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    },
  });
  const voiceBlocksSubmit = voiceInputBlocksSubmission(voice.state);

  useEffect(() => { saveComposerDraft('home', prompt); }, [prompt]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(composerExpanded ? 420 : 200, Math.max(composerExpanded ? 180 : 72, el.scrollHeight))}px`;
  }, [prompt, composerExpanded]);

  const promptWordCount = useMemo(() => {
    const trimmed = prompt.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [prompt]);
  const promptTokenEst = Math.round(promptWordCount * 1.3);
  const showExpandToggle = composerExpanded || prompt.length >= 120 || prompt.split('\n').length > 2;

  useEffect(() => {
    if (!plusMenuOpen) return;
    const close = () => { setPlusMenuOpen(false); setPlusMenuView('menu'); };
    const onDocClick = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [plusMenuOpen]);

  const docsById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);
  const collectionNameById = useMemo(() => new Map(collections.map((c) => [c.id, c.name])), [collections]);
  const folderDocIdsById = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const d of documents) {
      for (const cid of d.collectionIds ?? []) {
        const list = map.get(cid);
        if (list) list.push(d.id);
        else map.set(cid, [d.id]);
      }
    }
    return map;
  }, [documents]);

  const modelsById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const activeModelObj = modelsById.get(selectedModel);
  const reasoningState = useMemo(
    () => resolveComposerReasoningState(activeModelObj?.reasoningSupport, selectedThinking),
    [activeModelObj?.reasoningSupport, selectedThinking],
  );

  useEffect(() => {
    if (activeModelObj?.reasoningSupport && reasoningState.resetNeeded) onChangeThinking('AUTO');
  }, [activeModelObj?.id, activeModelObj?.reasoningSupport, reasoningState.resetNeeded, onChangeThinking]);

  const thinkingOptions = useMemo<Array<SelectOption<ThinkingLevelOption>>>(
    () =>
      reasoningState.options.map((opt) => ({
        value: opt.value as ThinkingLevelOption,
        label: opt.label,
        description:
          opt.value === 'AUTO'
            ? 'Use provider native default'
            : reasoningState.mode === 'toggle'
              ? opt.value === 'on' ? 'Enable extended thinking' : 'Disable extended thinking'
              : undefined,
      })),
    [reasoningState.options, reasoningState.mode],
  );

  const [dismissedPopoverKey, setDismissedPopoverKey] = useState<string | null>(null);
  const slashQuery = useMemo(() => (prompt.startsWith('/') && !prompt.includes('\n') ? prompt.slice(1) : null), [prompt]);
  const matchedSkills = useMemo(() => (slashQuery !== null ? filterResearchSkills(slashQuery, skills) : []), [slashQuery, skills]);
  const skillsDismissKey = slashQuery !== null ? `slash:${slashQuery}` : null;
  const skillsPopoverOpen = slashQuery !== null && matchedSkills.length > 0 && dismissedPopoverKey !== skillsDismissKey;
  useEffect(() => { setSkillActiveIndex(0); }, [slashQuery]);

  const activeAtMention = useMemo(() => (skillsPopoverOpen ? null : findActiveAtMention(prompt, cursorPos)), [prompt, cursorPos, skillsPopoverOpen]);
  const matchedMentions = useMemo<MentionItem[]>(() => {
    if (!activeAtMention) return [];
    const q = activeAtMention.query.trim().toLowerCase();
    const items: MentionItem[] = [];
    for (const col of collections) {
      if (!q || col.name.toLowerCase().includes(q)) {
        const docIds = folderDocIdsById.get(col.id) ?? [];
        if (docIds.length > 0) items.push({ kind: 'folder', id: col.id, label: col.name, docIds, count: docIds.length });
      }
      if (items.length >= 2) break;
    }
    for (const doc of documents) {
      if (matchesDocumentQuery(doc, q, collectionNameById)) {
        items.push({ kind: 'doc', id: doc.id, label: doc.title || doc.filename, badge: formatDocBadge(doc), doc });
      }
      if (items.length >= 5) break;
    }
    return items.slice(0, 5);
  }, [activeAtMention, collections, documents, collectionNameById, folderDocIdsById]);

  const mentionDismissKey = activeAtMention !== null ? `mention:${activeAtMention.start}:${activeAtMention.query}` : null;
  const mentionPopoverOpen = activeAtMention !== null && matchedMentions.length > 0 && dismissedPopoverKey !== mentionDismissKey;
  useEffect(() => { setMentionActiveIndex(0); }, [activeAtMention?.query]);

  const detectedIdentifier = useMemo(() => {
    const found = detectSmartIdentifier(prompt);
    return found && found.raw !== dismissedIdentifier ? found : null;
  }, [prompt, dismissedIdentifier]);

  const handleSelectMention = (item: MentionItem) => {
    if (!activeAtMention) return;
    onScopedDocIdsChange(Array.from(new Set([...scopedDocIds, ...(item.kind === 'folder' ? item.docIds : [item.id])])));
    const before = prompt.slice(0, activeAtMention.start);
    const after = prompt.slice(activeAtMention.end);
    setPrompt(before.endsWith(' ') && after.startsWith(' ') ? `${before}${after.slice(1)}` : `${before}${after}`);
    setCursorPos(before.length);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(before.length, before.length);
    });
  };

  const handleApplySkill = (skill: ResearchSkill) => {
    if (skill.recommendedMode && skill.recommendedMode !== researchMode) onChangeResearchMode(skill.recommendedMode);
    setPrompt(skill.promptTemplate);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = prompt.trim();
    if (!text || submitting) return;
    const sizeCheck = validatePromptSize(text);
    if (!sizeCheck.ok) {
      setPasteError(sizeCheck.error ?? 'Prompt exceeds maximum size limit.');
      return;
    }
    const snapshot = text;
    setPrompt('');
    setLargePaste(null);
    setPasteError(null);
    saveComposerDraft('home', '');
    try {
      await onLaunchPrompt(text, { scopedDocIds: scopedDocIds.length > 0 ? scopedDocIds : undefined });
    } catch (err) {
      saveComposerDraft('home', snapshot);
      setPrompt(snapshot);
      setPasteError(err instanceof Error ? err.message : 'Unable to start research session.');
    }
  };

  const handleComposerPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length > 0) {
      e.preventDefault();
      const check = validateUploadBatch(files);
      if (check.errors.length > 0 && check.validFiles.length === 0) {
        setPasteError(check.errors.join(' · '));
        return;
      }
      setPasteError(check.errors.length > 0 ? check.errors.join(' · ') : null);
      requestPastePreview(check.validFiles, 'Home Launchpad');
      return;
    }
    const pastedText = e.clipboardData?.getData('text/plain') ?? '';
    if (pastedText.length >= LARGE_PASTE_THRESHOLD) setLargePaste({ text: pastedText, charCount: pastedText.length });
  };

  const handleSaveLargePasteAsMd = async () => {
    if (!largePaste || savingLargePaste) return;
    setSavingLargePaste(true);
    setPasteError(null);
    const file = new File([largePaste.text], `pasted-notes-${formatCompactTimestamp()}.md`, { type: 'text/markdown' });
    const textToRemove = largePaste.text;
    try {
      await onUploadFiles([file]);
      setPrompt((prev) => prev.replace(textToRemove, '').replace(/\n{3,}/g, '\n\n').trim());
      setLargePaste(null);
    } catch (err) {
      setPasteError(err instanceof Error ? err.message : 'Unable to save pasted notes to library.');
    } finally {
      setSavingLargePaste(false);
    }
  };

  const handleTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const activePopover = mentionPopoverOpen
      ? {
          len: matchedMentions.length,
          setIndex: setMentionActiveIndex,
          onSelect: () => { const c = matchedMentions[mentionActiveIndex] ?? matchedMentions[0]; if (c) handleSelectMention(c); },
          onEscape: () => setDismissedPopoverKey(mentionDismissKey),
        }
      : skillsPopoverOpen
        ? {
            len: matchedSkills.length,
            setIndex: setSkillActiveIndex,
            onSelect: () => { const c = matchedSkills[skillActiveIndex] ?? matchedSkills[0]; if (c) handleApplySkill(c); },
            onEscape: () => setDismissedPopoverKey(skillsDismissKey),
          }
        : null;

    if (activePopover) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        activePopover.setIndex((prev) => (prev + (e.key === 'ArrowDown' ? 1 : -1) + activePopover.len) % activePopover.len);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); activePopover.onSelect(); return; }
      if (e.key === 'Escape') { e.preventDefault(); activePopover.onEscape(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleSubmit(); }
  };

  const handleDrag = (kind: 'enter' | 'over' | 'leave' | 'drop') => (e: DragEvent<HTMLDivElement>) => {
    if (kind !== 'drop' && !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    if (kind === 'enter') { dragDepthRef.current += 1; setIsDraggingFiles(true); }
    else if (kind === 'over') { e.dataTransfer.dropEffect = 'copy'; }
    else if (kind === 'leave') {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsDraggingFiles(false);
    } else {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
      if (files.length > 0) void onUploadFiles(files);
    }
  };

  const recentSummaries = useMemo(
    () => [...summaries].sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || '')).slice(0, 6),
    [summaries],
  );

  const visibleScopedIds = scopedDocIds.slice(0, 3);
  const overflowScopedCount = Math.max(0, scopedDocIds.length - 3);
  const searchScope = resolveSearchScopeFromProvider(selectedProvider, localOnlyScope);
  const catalogTotal = totalModelCount ?? models.length;

  const plusMenuItems = [
    { key: 'upload', icon: Paperclip, title: 'Upload files', subtitle: 'PDF, DOCX, XLSX, CSV, MD', onClick: () => { setPlusMenuOpen(false); fileInputRef.current?.click(); } },
    { key: 'import', icon: Upload, title: 'Import DOI / Zotero / BibTeX', subtitle: 'Pull papers directly to Library', onClick: () => { setPlusMenuOpen(false); onOpenImportModal(); } },
    { key: 'scope', testId: 'home-scope-library-docs-btn', icon: BooksMethodIcon, title: 'Scope library docs', subtitle: documents.length > 0 ? `${documents.length} indexed in library` : 'Ground chat in your files', onClick: () => setPlusMenuView('scope') },
    {
      key: 'skill', dividerBefore: true, accent: true, icon: BrainResearchIcon, title: 'Use a Research Skill (/)', subtitle: 'Audit, Matrix, Peer Review…',
      onClick: () => { setPlusMenuOpen(false); setPrompt('/'); window.requestAnimationFrame(() => textareaRef.current?.focus()); },
    },
    ...(onOpenNoveltyCheck
      ? [{
          key: 'novelty', accent: true, icon: TelescopeIcon, title: 'Has my idea already been done?', subtitle: '5-facet novelty & verbatim overlap grid',
          onClick: () => { setPlusMenuOpen(false); onOpenNoveltyCheck(); },
        }]
      : []),
  ];

  return (
    <div
      data-testid="home-launchpad-view"
      onDragEnter={handleDrag('enter')}
      onDragOver={handleDrag('over')}
      onDragLeave={handleDrag('leave')}
      onDrop={handleDrag('drop')}
      className="flex-1 min-h-0 overflow-y-auto bg-background relative"
    >
      <CursorGlowSurface
        variant="smoke"
        grain
        dotGrid
        cursorGlow
        glowRadiusPx={580}
        className="min-h-full w-full"
      >
        <AnimatePresence>
          {isDraggingFiles && (
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}
              data-testid="home-drop-overlay"
              className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center surface-scrim"
            >
              <div className="rounded-2xl border-2 border-dashed border-accent surface-glass-strong px-8 py-6 text-center space-y-2 max-w-sm">
                <div className="w-10 h-10 rounded-full bg-accent-tint text-accent flex items-center justify-center mx-auto">
                  <Upload className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="text-[14px] font-semibold text-foreground">Drop files to upload &amp; scope to this chat</div>
                <p className="text-[12px] text-muted-foreground">PDF, DOCX, XLSX, CSV, or Markdown indexed to Library immediately</p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <input
          ref={fileInputRef} type="file" multiple accept={VAULT_ACCEPT_ATTRIBUTE} className="hidden"
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (files.length > 0) void onUploadFiles(files);
          }}
        />

        <div className="max-w-3xl mx-auto w-full px-4 sm:px-8 py-10 sm:py-14 space-y-8">
          <section className="space-y-4">
            <div className="text-center space-y-1.5">
              <h1 className="font-editorial text-[26px] sm:text-[34px] font-medium tracking-[-0.028em] text-foreground leading-tight">
                What are we investigating?
              </h1>
            </div>

          <div className="relative space-y-2">
            {pasteError && <div role="alert" className="text-[12px] text-signal-error px-1">{pasteError}</div>}

            <AnimatePresence>
              {pastingUploadLabel && (
                <motion.div
                  {...CHIP_MOTION}
                  data-testid="home-paste-uploading-chip"
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface-raised border border-border text-[12px] text-muted-foreground"
                >
                  <Spinner size="xs" />
                  <span className="truncate">{pastingUploadLabel}</span>
                </motion.div>
              )}
            </AnimatePresence>

            <AnimatePresence>
              {largePaste && (
                <ActionBannerChip
                  testId="home-large-paste-chip"
                  busy={savingLargePaste}
                  icon={<FileText className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />}
                  label={`Large paste (${largePaste.charCount.toLocaleString()} chars) — Save as .md & scope`}
                  dismissLabel="Dismiss large paste suggestion"
                  onAction={() => void handleSaveLargePasteAsMd()}
                  onDismiss={() => setLargePaste(null)}
                />
              )}
            </AnimatePresence>

            <AnimatePresence>
              {detectedIdentifier && onQuickImportIdentifier && (
                <ActionBannerChip
                  testId="home-smart-identifier-chip"
                  busy={importingIdentifier}
                  icon={<BridgeIcon className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />}
                  label={
                    <>
                      Detected {detectedIdentifier.kind}{' '}
                      <strong className="font-mono font-semibold">{detectedIdentifier.label}</strong> — Import to Library &amp; Scope
                    </>
                  }
                  dismissLabel="Dismiss detected identifier"
                  onAction={() => {
                    setImportingIdentifier(true);
                    void onQuickImportIdentifier(detectedIdentifier.raw)
                      .then(() => setDismissedIdentifier(detectedIdentifier.raw))
                      .finally(() => setImportingIdentifier(false));
                  }}
                  onDismiss={() => setDismissedIdentifier(detectedIdentifier.raw)}
                />
              )}
            </AnimatePresence>

            <ComposerPopover
              open={mentionPopoverOpen}
              testId="home-at-mention-popover"
              ariaLabel="Scope library file or folder"
              heading="Scope Library File or Folder"
              hint="↑↓ Navigate · Enter to scope"
            >
              {matchedMentions.map((item, idx) => {
                const isActive = idx === mentionActiveIndex;
                return (
                  <button
                    key={`${item.kind}-${item.id}`} type="button" role="option" aria-selected={isActive}
                    onMouseEnter={() => setMentionActiveIndex(idx)}
                    onClick={() => handleSelectMention(item)}
                    className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                      isActive ? 'bg-recessed text-foreground' : 'hover:bg-surface-raised text-muted-foreground'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {item.kind === 'folder' ? (
                        <Folder className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                      )}
                      <span className="text-[12.5px] font-medium text-foreground truncate">{item.label}</span>
                    </div>
                    <span className="shrink-0 px-1.5 py-0.5 rounded bg-surface border border-border font-mono text-[10px] text-muted-foreground">
                      {item.kind === 'folder' ? `Folder · ${item.count}` : item.badge}
                    </span>
                  </button>
                );
              })}
            </ComposerPopover>

            <ComposerPopover
              open={skillsPopoverOpen}
              testId="home-skills-popover"
              ariaLabel="Research skills"
              heading="Research Skills"
              hint="↑↓ Navigate · Enter to use"
              className="max-h-72 overflow-y-auto"
            >
              {matchedSkills.map((skill, idx) => {
                const isActive = idx === skillActiveIndex;
                return (
                  <button
                    key={skill.id} type="button" role="option" aria-selected={isActive}
                    onMouseEnter={() => setSkillActiveIndex(idx)}
                    onClick={() => handleApplySkill(skill)}
                    className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors flex items-start justify-between gap-3 ${
                      isActive ? 'bg-recessed text-foreground' : 'hover:bg-surface-raised text-muted-foreground'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11.5px] font-semibold text-accent">/{skill.slug}</span>
                        <span className="text-[12.5px] font-medium text-foreground truncate">{skill.title}</span>
                      </div>
                      <p className="text-[11.5px] text-muted-foreground line-clamp-1">{skill.description}</p>
                    </div>
                    {skill.badge && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-surface border border-border font-mono text-[10px] text-muted-foreground">
                        {skill.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </ComposerPopover>

            <form
              onSubmit={handleSubmit}
              onPaste={handleComposerPaste}
              className="rounded-2xl surface-glass focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25 focus-within:ring-offset-2 focus-within:ring-offset-background transition-[border-color,box-shadow]"
            >
              {scopedDocIds.length > 0 && (
                <EdgeFadeRow
                  data-testid="home-scoped-docs-strip"
                  className="px-3 pt-2.5 pb-0.5 flex items-center gap-1.5"
                >
                  {visibleScopedIds.map((docId) => {
                    const doc = docsById.get(docId);
                    const label = doc ? doc.title || doc.filename : 'Library doc';
                    return (
                      <span
                        key={docId}
                        data-testid={`home-scoped-chip-${docId}`}
                        className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md bg-accent-tint border border-accent/30 text-[11.5px] font-medium text-accent max-w-[200px]"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (doc && onOpenDocument) onOpenDocument(doc);
                            else { setPlusMenuView('scope'); setPlusMenuOpen(true); }
                          }}
                          title={`Open ${label}`}
                          className="inline-flex items-center gap-1.5 min-w-0 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                        >
                          <ScopedDocBadgeIcon doc={doc} />
                          <span className="truncate">{label}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId))}
                          aria-label={`Remove ${label} from scope`}
                          className="p-0.5 rounded hover:bg-surface/60 transition-colors shrink-0"
                        >
                          <X className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </span>
                    );
                  })}

                  {overflowScopedCount > 0 && (
                    <Button
                      variant="outline"
                      size="micro"
                      onClick={() => { setPlusMenuView('scope'); setPlusMenuOpen(true); }}
                      className="font-mono"
                    >
                      +{overflowScopedCount} more
                    </Button>
                  )}

                  {scopedDocIds.length > 1 && (
                    <Button
                      variant="ghost"
                      size="micro"
                      onClick={() => onScopedDocIdsChange([])}
                      className="text-muted-foreground hover:text-signal-error shrink-0"
                    >
                      Clear
                    </Button>
                  )}
                </EdgeFadeRow>
              )}

              <div className="flex items-start gap-2 px-3 pt-3 pb-1.5">
                <div ref={plusMenuRef} className="relative pt-0.5 shrink-0">
                  <Button
                    variant={plusMenuOpen ? 'default' : 'outline'}
                    size="icon-sm"
                    onClick={() => setPlusMenuOpen((v) => { if (v) setPlusMenuView('menu'); return !v; })}
                    aria-expanded={plusMenuOpen}
                    aria-haspopup="menu"
                    aria-label="Add files, sources, or research skills"
                    data-testid="home-plus-menu-btn"
                    title="Upload files, import DOI/Zotero, scope docs, or run a skill"
                    className="relative"
                  >
                    {vaultUploading ? (
                      <Spinner size="xs" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {scopedDocIds.length > 0 && !vaultUploading && (
                      <span
                        title={`${scopedDocIds.length} scoped doc${scopedDocIds.length === 1 ? '' : 's'}`}
                        className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-accent text-[9px] font-mono font-semibold text-primary-foreground flex items-center justify-center tabular-nums"
                      >
                        {scopedDocIds.length}
                      </span>
                    )}
                  </Button>

                  <AnimatePresence>
                    {plusMenuOpen && (
                      <motion.div {...COUNCIL_MOTION.popoverSpring} className="absolute left-0 top-9 z-40">
                        {plusMenuView === 'scope' ? (
                          <InlineLibraryScopePopover
                            documents={documents}
                            collections={collections}
                            scopedDocIds={scopedDocIds}
                            onScopedDocIdsChange={onScopedDocIdsChange}
                            onBack={() => setPlusMenuView('menu')}
                            onClose={() => { setPlusMenuOpen(false); setPlusMenuView('menu'); }}
                            onOpenFullLibrary={onOpenLibrary}
                            onOpenDocument={onOpenDocument}
                          />
                        ) : (
                          <div role="menu" data-testid="home-plus-popover" className="w-64 popover-surface rounded-xl p-1.5 space-y-0.5">
                            {plusMenuItems.map((item) => {
                              const Icon = item.icon;
                              return (
                                <div key={item.key}>
                                  {item.dividerBefore && <div className="my-1 border-t border-border" />}
                                  <button
                                    type="button" role="menuitem" data-testid={item.testId} onClick={item.onClick}
                                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-foreground hover:bg-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent transition-colors text-left"
                                  >
                                    <Icon className={`w-4 h-4 shrink-0 ${item.accent ? 'text-accent' : 'text-muted-foreground'}`} aria-hidden="true" />
                                    <div className="min-w-0">
                                      <div className="font-medium leading-tight">{item.title}</div>
                                      <div className="text-[11px] text-muted-foreground">{item.subtitle}</div>
                                    </div>
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <textarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={(e) => { setPrompt(e.target.value); setCursorPos(e.target.selectionStart ?? e.target.value.length); }}
                  onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? prompt.length)}
                  onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? prompt.length)}
                  onKeyDown={handleTextareaKeyDown}
                  rows={3}
                  placeholder={personalizedComposer.placeholder}
                  data-testid="home-prompt-input"
                  className={`prompt-input flex-1 min-w-0 resize-none bg-transparent py-1 leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none transition-[max-height] duration-150 ${
                    composerExpanded ? 'max-h-[420px]' : 'max-h-[200px]'
                  }`}
                />
              </div>

              {voice.state.phase !== 'idle' && (
                <div className="px-3.5 pb-2">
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
                ref={audioUploadRef}
                type="file"
                accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.flac"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void voice.transcribeFile(file);
                }}
                className="hidden"
                data-testid="home-audio-upload-input"
              />

              <div className="px-3.5 pb-3 pt-2 border-t border-border/70 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
                  <ModelPicker
                    id="home-model-select"
                    ariaLabel="Research model"
                    value={selectedModel}
                    models={models}
                    totalCatalogCount={catalogTotal}
                    direction="down"
                    onChange={onChangeModel}
                    onManageModels={onOpenModelSettings}
                  />

                  {reasoningState.visible && reasoningState.interactive ? (
                    <OptionSelect
                      id="home-thinking-select" ariaLabel="Thinking level" prefix="Think:"
                      value={reasoningState.effectiveValue as ThinkingLevelOption} options={thinkingOptions}
                      direction="down" minMenuWidth="w-56" onChange={onChangeThinking}
                    />
                  ) : reasoningState.mode === 'fixed' && reasoningState.badgeLabel ? (
                    <span
                      data-testid="home-fixed-thinking-badge"
                      title="This model uses fixed internal reasoning that cannot be overridden"
                      className="font-mono text-[11px] text-muted-foreground px-1 select-none"
                    >
                      {reasoningState.badgeLabel}
                    </span>
                  ) : null}

                  <OptionSelect
                    id="home-routing-preset-select"
                    ariaLabel="Cost and quality routing preset"
                    value={routingPreset}
                    options={[
                      { value: 'fast', label: 'Fast', description: 'Budget/mini models across stages' },
                      { value: 'balanced', label: 'Balanced', description: 'Cheap scouts, strong synthesis & audit' },
                      { value: 'max_rigor', label: 'Max rigor', description: 'Strongest reasoning across authoring & audit' },
                    ]}
                    direction="down"
                    minMenuWidth="w-60"
                    onChange={handleRoutingPresetChange}
                  />
                </div>

                <div className="flex items-center gap-1.5 ml-auto shrink-0">
                  {costEstimateLoading ? (
                    <span
                      data-testid="home-cost-estimate-loading"
                      className="font-mono text-[10.5px] tabular-nums text-muted-foreground hidden sm:inline select-none px-1"
                    >
                      Est. …
                    </span>
                  ) : costEstimate ? (
                    <span
                      data-testid="home-cost-estimate-pill"
                      title={`Estimated ${costEstimate.estimatedInputTokens.toLocaleString()} in / ${costEstimate.estimatedOutputTokens.toLocaleString()} out tokens · ~${costEstimate.estimatedDurationSec.low}–${costEstimate.estimatedDurationSec.high}s · ${costEstimate.disclaimer}`}
                      className={`font-mono text-[10.5px] tabular-nums hidden sm:inline select-none px-1 ${
                        costEstimate.exceedsCap ? 'text-signal-error font-medium' : 'text-muted-foreground'
                      }`}
                    >
                      ~{formatUsd(costEstimate.lowUsd)}–{formatUsd(costEstimate.highUsd)}
                    </span>
                  ) : null}

                  {promptWordCount >= 20 && (
                    <span
                      data-testid="home-word-token-estimator"
                      title={`Estimated ${promptWordCount} words (~${promptTokenEst} tokens)`}
                      className="font-mono text-[10.5px] tabular-nums text-muted-foreground select-none px-1 hidden sm:inline"
                    >
                      {promptWordCount}w · ~{promptTokenEst} tok
                    </span>
                  )}

                  {showExpandToggle && (
                    <Button
                      variant={composerExpanded ? 'outline' : 'ghost'}
                      size="icon-xs"
                      onClick={() => setComposerExpanded((v) => !v)}
                      aria-label={composerExpanded ? 'Collapse composer' : 'Expand composer'}
                      title={composerExpanded ? 'Collapse composer height' : 'Expand composer for long briefs'}
                      data-testid="home-composer-expand-btn"
                    >
                      {composerExpanded ? <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" /> : <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />}
                    </Button>
                  )}

                  <Button
                    variant={showSearchSettings || searchScope !== 'scholarly_web' ? 'outline' : 'ghost'}
                    size="icon-sm"
                    onClick={() => setShowSearchSettings((v) => !v)}
                    aria-expanded={showSearchSettings}
                    aria-label="Search scope and model options"
                    title="Search scope & model customization"
                    data-testid="home-search-settings-btn"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>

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
                        : !voice.anyConfigured
                          ? 'Set up speech-to-text'
                          : 'Dictate prompt'
                    }
                    title={
                      voice.state.phase === 'recording'
                        ? 'Stop & insert into draft'
                        : !voice.anyConfigured
                          ? 'Set up Speech-to-Text (Local TinyASR 34 MB or Cloud API)'
                          : 'Voice dictation (draft only)'
                    }
                    data-testid="home-voice-dictate-btn"
                  >
                    {voice.uploadingFile ||
                    voice.state.phase === 'preparing' ||
                    voice.state.phase === 'transcribing' ||
                    voice.state.phase === 'post-processing' ? (
                      <Spinner size="xs" />
                    ) : (
                      <StudioMicIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </Button>

                  <Button
                    type="submit"
                    size="icon-sm"
                    guidedFocus={Boolean(prompt.trim() && !submitting && !voiceBlocksSubmit)}
                    disabled={submitting || !prompt.trim() || voiceBlocksSubmit}
                    data-testid="home-prompt-submit"
                    aria-label="Start research"
                  >
                    {submitting ? <Spinner size="xs" /> : <ArrowUp className="w-4 h-4" aria-hidden="true" />}
                  </Button>
                </div>
              </div>

              <AnimatePresence initial={false}>
                {showSearchSettings && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }} transition={COUNCIL_MOTION.springSnappy} className="overflow-hidden"
                  >
                    <div className="px-3.5 py-2 border-t border-border bg-surface rounded-b-xl flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">Search Scope:</span>
                        <OptionSelect
                          id="home-provider-select" ariaLabel="Search scope" value={searchScope}
                          options={SEARCH_SCOPE_OPTIONS} direction="down" minMenuWidth="w-64"
                          onChange={(nextScope) => {
                            if (nextScope === 'local_library') {
                              setLocalOnlyScope(true);
                              if (scopedDocIds.length === 0 && documents.length > 0) onScopedDocIdsChange(documents.map((d) => d.id));
                            } else {
                              setLocalOnlyScope(false);
                            }
                            onChangeProvider(mapSearchScopeToProvider(nextScope));
                          }}
                        />
                      </div>
                      <Button variant="ghost" size="xs" onClick={onOpenModelSettings}>
                        <span>Customize models ({models.length}/{catalogTotal})</span>
                        <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                      </Button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </form>
          </div>

            {(onCreateBlankDocument || onOpenImportManuscript || onOpenNoveltyCheck) && (
              <div
                data-testid="home-direct-authoring-bar"
                className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 pt-1 text-[12px] text-muted-foreground"
              >
                {onCreateBlankDocument && (
                  <button
                    type="button"
                    data-testid="home-new-document-btn"
                    onClick={onCreateBlankDocument}
                    className="inline-flex items-center gap-1.5 py-1 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                  >
                    <FileText className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
                    <span>Blank Document</span>
                  </button>
                )}
                {onOpenImportManuscript && (
                  <button
                    type="button"
                    data-testid="home-import-manuscript-btn"
                    onClick={onOpenImportManuscript}
                    className="inline-flex items-center gap-1.5 py-1 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                  >
                    <Upload className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
                    <span>Import Manuscript</span>
                  </button>
                )}
                {onOpenNoveltyCheck && (
                  <button
                    type="button"
                    data-testid="home-open-novelty-btn"
                    onClick={onOpenNoveltyCheck}
                    title="Check 5-facet overlap against your local Library and scholarly citation graphs"
                    className="inline-flex items-center gap-1.5 py-1 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                  >
                    <TelescopeIcon className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
                    <span>Check Idea Novelty</span>
                  </button>
                )}
                {summaries.length > 0 && (
                  <button
                    type="button"
                    data-testid="home-toggle-inspiration-btn"
                    aria-expanded={showInspiration}
                    onClick={() => setShowInspiration((v) => !v)}
                    className="inline-flex items-center gap-1 py-1 text-muted-foreground/80 hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                  >
                    <span>{showInspiration ? 'Hide prompts' : 'Prompts'}</span>
                  </button>
                )}
              </div>
            )}

            {(summaries.length === 0 || showInspiration) && (
              <div className="space-y-2 pt-0.5" data-testid="home-personalized-prompts">
                <EdgeFadeRow className="flex items-center sm:flex-wrap sm:justify-center gap-1.5 py-0.5">
                  {personalizedComposer.suggestions.map((item) => (
                    <Button
                      key={item.id}
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="home-prompt-suggestion-chip"
                      onClick={() => {
                        setPrompt(item.prompt);
                        window.requestAnimationFrame(() => textareaRef.current?.focus());
                      }}
                      title={item.prompt}
                      className="font-normal text-muted-foreground hover:text-foreground border border-border/70 bg-transparent max-w-[260px] shrink-0"
                    >
                      <span className="truncate">{item.label}</span>
                    </Button>
                  ))}
                  <ResearchTopicPrefsPopover
                    preferences={topicPrefs}
                    onUpdatePreferences={updateTopicPrefs}
                    testIdPrefix="home-topic-prefs"
                    align="right"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-micro"
                    onClick={() => setPromptSuggestionSeed((s) => s + 1)}
                    aria-label="Refresh prompt suggestions"
                    title="Refresh prompt suggestions"
                    data-testid="home-refresh-prompts-btn"
                    className="text-muted-foreground hover:text-foreground shrink-0"
                  >
                    <RotateCw className="size-3" aria-hidden="true" />
                  </Button>
                </EdgeFadeRow>
              </div>
            )}
          </section>

          {recentSummaries.length > 0 && (
            <ScrollReveal delaySec={0.04}>
              <section className="space-y-2 pt-2" data-testid="home-recent-work-section">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-[11px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                    Recent work
                  </h2>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {recentSummaries.length} of {summaries.length}
                  </span>
                </div>
                <StaggerGroup className="divide-y divide-border/60 border-t border-border/60">
                  {recentSummaries.map((item, idx) => (
                    <StaggerItem key={item.id} index={idx}>
                      <RecentSessionRow item={item} onSelect={onSelectSession} />
                    </StaggerItem>
                  ))}
                </StaggerGroup>
              </section>
            </ScrollReveal>
          )}

          <ScrollReveal delaySec={0.06}>
            <OnboardingChecklistCard
              hasProvider={Boolean(hasProviderConfigured)}
              docCount={documents.length}
              sessionCount={summaries.length}
              hasAuditedClaim={summaries.some((s) => (s.verifiedCitations ?? 0) > 0 || (s.totalCitations ?? 0) > 0)}
              onOpenProviders={onOpenModelSettings}
              onOpenImport={onOpenImportModal}
              onStartResearch={onStartNewResearch}
              onOpenAudit={onOpenAudit ?? onStartNewResearch}
            />
          </ScrollReveal>
        </div>
      </CursorGlowSurface>
    </div>
  );
});
