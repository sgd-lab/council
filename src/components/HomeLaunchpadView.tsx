import {
  memo, useEffect, useMemo, useRef, useState,
  type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp, ArrowUpRight, BookOpen, ChevronLeft, ChevronRight, Clock, FileText, Folder,
  Image as ImageIcon, Link2, Loader2, Maximize2, Minimize2, Paperclip, Plus, Search,
  SlidersHorizontal, Sparkles, Upload, X,
} from 'lucide-react';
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
import { formatEffortLabel, resolveComposerReasoningState, type ReasoningSupport } from '../council/reasoningSupport';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import { COUNCIL_MOTION } from '../design/motion';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { ModelPicker } from './ui/ModelPicker';
import {
  detectSmartIdentifier, findActiveAtMention, formatDocBadge, InlineLibraryScopePopover,
  loadComposerDraft, matchesDocumentQuery, saveComposerDraft,
} from './InlineLibraryScopePopover';
import { validatePromptSize, validateUploadBatch } from './chat/longChatHelpers';
import { OnboardingChecklistCard } from './OnboardingChecklistCard';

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
}

const PROVIDER_SHORT_LABEL: Record<string, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', openrouter: 'OpenRouter',
  ollama: 'Ollama', lmstudio: 'LM Studio', custom: 'Custom', subq: 'SubQ', coarena: 'Coarena', crowllm: 'CrowLLM',
};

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

function formatReasoningTag(support?: ReasoningSupport): string | null {
  if (!support?.supported || support.mode === 'none') return null;
  if (support.mode === 'fixed') return 'Fixed thinking';
  if (support.mode === 'toggle') return 'Thinking toggle';
  if (support.mode === 'effort' && support.levels.length > 0) {
    return `Effort: ${support.levels.map(formatEffortLabel).join(' / ')}`;
  }
  return 'Reasoning';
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

const QUICK_PICKER_PAGE_SIZE = 5;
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
      className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-paper border border-accent/40 shadow-2xs text-[12px]"
    >
      <button
        type="button"
        disabled={busy}
        onClick={onAction}
        className="inline-flex items-center gap-2 text-left text-ink hover:text-accent transition-colors min-w-0 flex-1 disabled:opacity-60"
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" /> : icon}
        <span className="truncate">{label}</span>
      </button>
      <button type="button" onClick={onDismiss} aria-label={dismissLabel} className="p-0.5 rounded text-ink-muted hover:text-ink shrink-0">
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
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
          className={`absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-2xl p-1.5 ${className}`}
        >
          <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
            <span>{heading}</span>
            <span>{hint}</span>
          </div>
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
});

const RecentSummaryCard = memo(function RecentSummaryCard({
  item, onSelect,
}: { item: CouncilSummary; onSelect: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(item.id)}
      data-testid={`home-recent-${item.id}`}
      className="group p-4 rounded-xl bg-paper border border-hairline hover:border-hairline-strong shadow-[var(--shadow-paper)] text-left flex flex-col justify-between gap-3 transition-colors"
    >
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <span className="text-[13.5px] font-medium text-ink leading-snug line-clamp-2">{item.title}</span>
          <ArrowUpRight className="w-3.5 h-3.5 text-ink-faint group-hover:text-ink shrink-0 mt-0.5 transition-colors" aria-hidden="true" />
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-ink-muted">
        <span className="inline-flex items-center gap-1">
          <Clock className="w-3 h-3" aria-hidden="true" />
          {formatRelativeAgo(item.updatedAt)}
        </span>
        <span>{item.wordCount > 0 ? `${item.wordCount.toLocaleString()} words` : item.status}</span>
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
    onChatWithDocument, onChatWithFolder, onOpenDocument, onQuickImportIdentifier,
    hasProviderConfigured, onOpenAudit,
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
  const [pickerMode, setPickerMode] = useState<'file' | 'folder' | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerPage, setPickerPage] = useState(0);
  const [routingPreset, setRoutingPreset] = useState<RoutingPresetId>(() =>
    researchMode === 'fast' ? 'fast' : 'balanced',
  );
  const [costEstimate, setCostEstimate] = useState<CostEstimateResult | null>(null);
  const [costEstimateLoading, setCostEstimateLoading] = useState(false);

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
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);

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

  useEffect(() => { setPickerPage(0); }, [pickerQuery, pickerMode]);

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

  const modelOptions = useMemo<Array<SelectOption<string>>>(
    () =>
      models.map((m) => {
        const providerName = PROVIDER_SHORT_LABEL[m.provider ?? 'gemini'] ?? m.provider ?? 'Gemini';
        return {
          value: m.id,
          label: m.shortLabel,
          description: [formatReasoningTag(m.reasoningSupport), m.quotaNote].filter(Boolean).join(' · ') || undefined,
          meta: (m.isFree ? [providerName, 'Free'] : [providerName]).join(' · '),
        };
      }),
    [models],
  );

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

  const slashQuery = useMemo(() => (prompt.startsWith('/') && !prompt.includes('\n') ? prompt.slice(1) : null), [prompt]);
  const matchedSkills = useMemo(() => (slashQuery !== null ? filterResearchSkills(slashQuery, skills) : []), [slashQuery, skills]);
  const skillsPopoverOpen = slashQuery !== null && matchedSkills.length > 0;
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

  const mentionPopoverOpen = activeAtMention !== null && matchedMentions.length > 0;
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
    // C-33: enforce 128 KB raw prompt cap
    const sizeCheck = validatePromptSize(text);
    if (!sizeCheck.ok) {
      setPasteError(sizeCheck.error ?? 'Prompt exceeds maximum size limit.');
      return;
    }
    // C-31: preserve draft on failed launch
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
      setPastingUploadLabel(
        check.validFiles.length === 1
          ? `Uploading pasted file (${check.validFiles[0].name})…`
          : `Uploading ${check.validFiles.length} pasted files…`,
      );
      void onUploadFiles(check.validFiles)
        .catch((err) => setPasteError(err instanceof Error ? err.message : 'Unable to upload pasted file.'))
        .finally(() => setPastingUploadLabel(null));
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
          onEscape: () => setCursorPos(0),
        }
      : skillsPopoverOpen
        ? {
            len: matchedSkills.length,
            setIndex: setSkillActiveIndex,
            onSelect: () => { const c = matchedSkills[skillActiveIndex] ?? matchedSkills[0]; if (c) handleApplySkill(c); },
            onEscape: () => setPrompt(''),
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

  const pickerItems = useMemo(() => {
    if (pickerMode === 'file') {
      return documents
        .filter((doc) => matchesDocumentQuery(doc, pickerQuery, collectionNameById))
        .map((doc) => ({
          id: doc.id, label: doc.title || doc.filename, meta: formatDocBadge(doc), isDoc: true,
          onSelect: () => { setPickerMode(null); onChatWithDocument(doc); },
        }));
    }
    if (pickerMode === 'folder') {
      const q = pickerQuery.trim().toLowerCase();
      return (q ? collections.filter((c) => c.name.toLowerCase().includes(q)) : collections).map((col) => {
        const count = folderDocIdsById.get(col.id)?.length ?? 0;
        return {
          id: col.id, label: col.name, meta: `${count} doc${count === 1 ? '' : 's'}`, isDoc: false,
          onSelect: () => { setPickerMode(null); onChatWithFolder(col); },
        };
      });
    }
    return [];
  }, [pickerMode, documents, collections, pickerQuery, collectionNameById, folderDocIdsById, onChatWithDocument, onChatWithFolder]);

  const pickerTotalCount = pickerItems.length;
  const pickerTotalPages = Math.max(1, Math.ceil(pickerTotalCount / QUICK_PICKER_PAGE_SIZE));
  const safePickerPage = Math.min(pickerPage, pickerTotalPages - 1);
  const visiblePickerItems = useMemo(
    () => pickerItems.slice(safePickerPage * QUICK_PICKER_PAGE_SIZE, (safePickerPage + 1) * QUICK_PICKER_PAGE_SIZE),
    [pickerItems, safePickerPage],
  );

  const visibleScopedIds = scopedDocIds.slice(0, 3);
  const overflowScopedCount = Math.max(0, scopedDocIds.length - 3);
  const searchScope = resolveSearchScopeFromProvider(selectedProvider, localOnlyScope);
  const catalogTotal = totalModelCount ?? models.length;

  const plusMenuItems = [
    { key: 'upload', icon: Paperclip, title: 'Upload files', subtitle: 'PDF, DOCX, XLSX, CSV, MD', onClick: () => { setPlusMenuOpen(false); fileInputRef.current?.click(); } },
    { key: 'import', icon: Upload, title: 'Import DOI / Zotero / BibTeX', subtitle: 'Pull papers directly to Library', onClick: () => { setPlusMenuOpen(false); onOpenImportModal(); } },
    { key: 'scope', testId: 'home-scope-library-docs-btn', icon: BookOpen, title: 'Scope library docs', subtitle: documents.length > 0 ? `${documents.length} indexed in library` : 'Ground chat in your files', onClick: () => setPlusMenuView('scope') },
    {
      key: 'skill', dividerBefore: true, accent: true, icon: Sparkles, title: 'Use a Research Skill (/)', subtitle: 'Audit, Matrix, Peer Review…',
      onClick: () => { setPlusMenuOpen(false); setPrompt('/'); window.requestAnimationFrame(() => textareaRef.current?.focus()); },
    },
  ];

  const quickActions = [
    { testId: 'home-action-upload', icon: Upload, title: 'Upload', description: 'Add PDFs, Word docs, spreadsheets, or notes to your Global Library.', active: false, onClick: () => fileInputRef.current?.click() },
    { testId: 'home-action-new-research', icon: Sparkles, title: 'New Research', description: 'Open a fresh multi-agent council studio with split manuscript view.', active: false, onClick: onStartNewResearch },
    {
      testId: 'home-action-chat-file', icon: FileText, title: 'Chat with file', active: pickerMode === 'file',
      description: documents.length > 0 ? `Scope any of your ${documents.length} library documents with citations.` : 'Upload or import a paper to ask grounded questions.',
      onClick: () => { if (documents.length === 0) onOpenLibrary(); else { setPickerQuery(''); setPickerMode((m) => (m === 'file' ? null : 'file')); } },
    },
    {
      testId: 'home-action-chat-folder', icon: Folder, title: 'Chat with folder', active: pickerMode === 'folder',
      description: collections.length > 0 ? `Synthesize across ${collections.length} saved library folder${collections.length === 1 ? '' : 's'}.` : 'Create a folder in Library to scope multiple sources together.',
      onClick: () => { if (collections.length === 0) onOpenLibrary(); else { setPickerQuery(''); setPickerMode((m) => (m === 'folder' ? null : 'folder')); } },
    },
  ];

  return (
    <div
      data-testid="home-launchpad-view"
      onDragEnter={handleDrag('enter')}
      onDragOver={handleDrag('over')}
      onDragLeave={handleDrag('leave')}
      onDrop={handleDrag('drop')}
      className="flex-1 min-h-0 overflow-y-auto bg-desk relative"
    >
      <AnimatePresence>
        {isDraggingFiles && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}
            data-testid="home-drop-overlay"
            className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center bg-desk/80 backdrop-blur-[2px]"
          >
            <div className="rounded-2xl border-2 border-dashed border-accent bg-paper/95 px-8 py-6 shadow-[var(--shadow-popover)] text-center space-y-2 max-w-sm">
              <div className="w-11 h-11 rounded-full bg-accent-tint text-accent flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="text-[14px] font-semibold text-ink">Drop files to upload &amp; scope to this chat</div>
              <p className="text-[12px] text-ink-muted">PDF, DOCX, XLSX, CSV, or Markdown indexed to Library immediately</p>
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

      <motion.div {...COUNCIL_MOTION.viewTransition} className="max-w-3xl mx-auto px-5 sm:px-8 py-10 sm:py-14 space-y-10">
        <section className="space-y-5">
          <div className="text-center space-y-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-paper border border-hairline text-[11px] font-mono text-ink-muted">
              <Sparkles className="w-3 h-3 text-accent" aria-hidden="true" />
              <span>Evidence-Grounded Research Studio</span>
            </div>
            <h1 className="font-editorial text-[28px] sm:text-[34px] font-medium tracking-[-0.025em] text-ink leading-tight">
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
                  className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-paper border border-hairline shadow-2xs text-[12px] text-ink-secondary"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" />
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
                  icon={<Link2 className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />}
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
                    className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-center justify-between gap-2 ${
                      isActive ? 'bg-recessed text-ink' : 'hover:bg-desk text-ink-secondary'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {item.kind === 'folder' ? (
                        <Folder className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      )}
                      <span className="text-[12.5px] font-medium text-ink truncate">{item.label}</span>
                    </div>
                    <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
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
                    className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-start justify-between gap-3 ${
                      isActive ? 'bg-recessed text-ink' : 'hover:bg-desk text-ink-secondary'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11.5px] font-semibold text-accent">/{skill.slug}</span>
                        <span className="text-[12.5px] font-medium text-ink truncate">{skill.title}</span>
                      </div>
                      <p className="text-[11.5px] text-ink-muted line-clamp-1">{skill.description}</p>
                    </div>
                    {skill.badge && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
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
              className="pill-composer rounded-2xl bg-paper border border-hairline shadow-[var(--shadow-paper)] focus-within:border-accent/60 transition-colors"
            >
              {scopedDocIds.length > 0 && (
                <div data-testid="home-scoped-docs-strip" className="px-3.5 pt-2.5 pb-0.5 flex flex-wrap items-center gap-1.5">
                  {visibleScopedIds.map((docId) => {
                    const doc = docsById.get(docId);
                    const label = doc ? doc.title || doc.filename : 'Library doc';
                    return (
                      <span
                        key={docId}
                        data-testid={`home-scoped-chip-${docId}`}
                        className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-accent-tint border border-accent/30 text-[11.5px] font-medium text-accent max-w-[200px]"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (doc && onOpenDocument) onOpenDocument(doc);
                            else { setPlusMenuView('scope'); setPlusMenuOpen(true); }
                          }}
                          title={`Open ${label}`}
                          className="inline-flex items-center gap-1.5 min-w-0 hover:underline"
                        >
                          <ScopedDocBadgeIcon doc={doc} />
                          <span className="truncate">{label}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId))}
                          aria-label={`Remove ${label} from scope`}
                          className="p-0.5 rounded-full hover:bg-paper/60 transition-colors shrink-0"
                        >
                          <X className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </span>
                    );
                  })}

                  {overflowScopedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => { setPlusMenuView('scope'); setPlusMenuOpen(true); }}
                      className="px-2 py-0.5 rounded-full bg-desk border border-hairline text-[11px] font-mono text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors"
                    >
                      +{overflowScopedCount} more
                    </button>
                  )}

                  {scopedDocIds.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onScopedDocIdsChange([])}
                      className="text-[11px] text-ink-muted hover:text-signal-error transition-colors px-1"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-start gap-2.5 px-3 pt-3 pb-1.5">
                <div ref={plusMenuRef} className="relative pt-0.5 shrink-0">
                  <motion.button
                    type="button"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    onClick={() => setPlusMenuOpen((v) => { if (v) setPlusMenuView('menu'); return !v; })}
                    aria-expanded={plusMenuOpen}
                    aria-haspopup="menu"
                    aria-label="Add files, sources, or research skills"
                    data-testid="home-plus-menu-btn"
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
                      <motion.div {...COUNCIL_MOTION.popoverSpring} className="absolute left-0 top-10 z-40">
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
                                  {item.dividerBefore && <div className="my-1 border-t border-hairline" />}
                                  <button
                                    type="button" role="menuitem" data-testid={item.testId} onClick={item.onClick}
                                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                                  >
                                    <Icon className={`w-4 h-4 shrink-0 ${item.accent ? 'text-accent' : 'text-ink-muted'}`} aria-hidden="true" />
                                    <div className="min-w-0">
                                      <div className="font-medium leading-tight">{item.title}</div>
                                      <div className="text-[11px] text-ink-muted">{item.subtitle}</div>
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
                  placeholder="Ask a research question, type / for skills, or @ to scope a file…"
                  data-testid="home-prompt-input"
                  className={`flex-1 min-w-0 resize-none bg-transparent py-1 text-[14.5px] leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none transition-[max-height] duration-150 ${
                    composerExpanded ? 'max-h-[420px]' : 'max-h-[200px]'
                  }`}
                />
              </div>

              <div className="px-3 pb-2.5 pt-1.5 border-t border-hairline/70 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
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
                    <CustomSelect
                      id="home-thinking-select" ariaLabel="Thinking level" prefix="Think:"
                      value={reasoningState.effectiveValue as ThinkingLevelOption} options={thinkingOptions}
                      direction="down" minMenuWidth="w-56" onChange={onChangeThinking}
                    />
                  ) : reasoningState.mode === 'fixed' && reasoningState.badgeLabel ? (
                    <span
                      data-testid="home-fixed-thinking-badge"
                      title="This model uses fixed internal reasoning that cannot be overridden"
                      className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full border border-hairline bg-desk text-[11px] font-mono text-ink-muted whitespace-nowrap select-none"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-accent" aria-hidden="true" />
                      {reasoningState.badgeLabel}
                    </span>
                  ) : null}

                  <CustomSelect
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
                      className="font-mono text-[10.5px] tabular-nums text-ink-faint select-none px-1.5 py-0.5 rounded-full border border-hairline bg-desk hidden sm:inline"
                    >
                      Est. …
                    </span>
                  ) : costEstimate ? (
                    <span
                      data-testid="home-cost-estimate-pill"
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
                  {promptWordCount >= 20 && (
                    <span
                      data-testid="home-word-token-estimator"
                      title={`Estimated ${promptWordCount} words (~${promptTokenEst} tokens)`}
                      className="font-mono text-[10.5px] tabular-nums text-ink-faint select-none px-1 hidden sm:inline"
                    >
                      {promptWordCount}w · ~{promptTokenEst} tok
                    </span>
                  )}

                  {showExpandToggle && (
                    <button
                      type="button"
                      onClick={() => setComposerExpanded((v) => !v)}
                      aria-label={composerExpanded ? 'Collapse composer' : 'Expand composer'}
                      title={composerExpanded ? 'Collapse composer height' : 'Expand composer for long briefs'}
                      data-testid="home-composer-expand-btn"
                      className={`w-7 h-7 rounded-full border flex items-center justify-center transition-colors ${
                        composerExpanded ? 'border-ink text-ink bg-recessed' : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
                      }`}
                    >
                      {composerExpanded ? <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" /> : <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />}
                    </button>
                  )}

                  <motion.button
                    type="button" whileTap={COUNCIL_MOTION.tactileTap}
                    onClick={() => setShowSearchSettings((v) => !v)}
                    aria-expanded={showSearchSettings} aria-label="Search scope and model options"
                    title="Search scope & model customization" data-testid="home-search-settings-btn"
                    className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors ${
                      showSearchSettings || searchScope !== 'scholarly_web'
                        ? 'border-ink text-ink bg-recessed'
                        : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  </motion.button>

                  <motion.button
                    type="submit" whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={submitting || !prompt.trim()} data-testid="home-prompt-submit" aria-label="Start research"
                    className="w-8 h-8 rounded-full btn-ink inline-flex items-center justify-center disabled:opacity-40 transition-opacity"
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="w-4 h-4" aria-hidden="true" />}
                  </motion.button>
                </div>
              </div>

              <AnimatePresence initial={false}>
                {showSearchSettings && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }} transition={COUNCIL_MOTION.springSnappy} className="overflow-hidden"
                  >
                    <div className="px-3.5 py-2.5 border-t border-hairline bg-desk rounded-b-2xl flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-secondary">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-ink">Search Scope:</span>
                        <CustomSelect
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
                      <button
                        type="button" onClick={onOpenModelSettings}
                        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ink hover:text-accent transition-colors whitespace-nowrap"
                      >
                        <span>Customize models ({models.length}/{catalogTotal})</span>
                        <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </form>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {skills.slice(0, 6).map((skill) => (
              <button
                key={skill.id} type="button" onClick={() => handleApplySkill(skill)} title={skill.description}
                className="px-2.5 py-1 rounded-full bg-paper border border-hairline text-[11.5px] text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors inline-flex items-center gap-1.5"
              >
                <span className="font-mono text-[10.5px] text-accent">/{skill.slug}</span>
                <span>{skill.title}</span>
              </button>
            ))}
          </div>
        </section>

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

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[11.5px] font-mono uppercase tracking-[0.07em] text-ink-muted">Quick actions</h2>
            <button type="button" onClick={onOpenImportModal} className="text-[12px] text-ink-muted hover:text-ink transition-colors">
              Import DOI / Zotero / BibTeX →
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {quickActions.map((action) => {
              const Icon = action.icon;
              return (
                <button
                  key={action.testId} type="button" onClick={action.onClick} data-testid={action.testId}
                  className={`group p-4 rounded-xl bg-paper border text-left flex items-start gap-3 transition-colors shadow-[var(--shadow-paper)] ${
                    action.active ? 'border-accent' : 'border-hairline hover:border-hairline-strong'
                  }`}
                >
                  <div className="w-9 h-9 rounded-lg bg-desk border border-hairline flex items-center justify-center text-ink-secondary group-hover:text-accent shrink-0">
                    <Icon className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-ink">{action.title}</div>
                    <p className="text-[12px] text-ink-muted mt-0.5 leading-snug">{action.description}</p>
                  </div>
                </button>
              );
            })}
          </div>

          {pickerMode && (
            <div className="rounded-xl bg-paper border border-hairline p-3 space-y-2.5 shadow-[var(--shadow-paper)]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                  {pickerMode === 'file' ? 'Select a document to scope & chat' : 'Select a folder to scope & chat'}
                </span>
                <button type="button" onClick={() => setPickerMode(null)} className="text-[11.5px] text-ink-faint hover:text-ink">
                  Close
                </button>
              </div>

              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 pointer-events-none" aria-hidden="true" />
                <input
                  type="text" autoFocus value={pickerQuery} onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={pickerMode === 'file' ? 'Search files by name, tag, or author…' : 'Search folders…'}
                  className="w-full h-8 pl-8 pr-7 rounded-lg bg-desk border border-hairline text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                />
                {pickerQuery && (
                  <button type="button" onClick={() => setPickerQuery('')} aria-label="Clear search" className="absolute right-2 text-ink-faint hover:text-ink">
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>

              {visiblePickerItems.length === 0 ? (
                <div className="py-3 text-center text-[12px] text-ink-muted">
                  {pickerMode === 'file' ? 'No matching documents.' : 'No matching folders.'}
                </div>
              ) : (
                <div className="space-y-1">
                  {visiblePickerItems.map((item) => (
                    <button
                      key={item.id} type="button" onClick={item.onSelect}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-desk/70 hover:bg-desk border border-hairline text-left text-[12.5px] text-ink transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        {item.isDoc ? <FileText className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" /> : <Folder className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />}
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className={item.isDoc ? 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-paper border border-hairline text-ink-muted shrink-0' : 'font-mono text-[10.5px] text-ink-muted shrink-0'}>
                        {item.meta}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {pickerTotalCount > QUICK_PICKER_PAGE_SIZE && (
                <div className="pt-1 flex items-center justify-between text-[11px] font-mono text-ink-muted">
                  <span>
                    Showing {safePickerPage * QUICK_PICKER_PAGE_SIZE + 1}–{Math.min(pickerTotalCount, (safePickerPage + 1) * QUICK_PICKER_PAGE_SIZE)} of {pickerTotalCount}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button" disabled={safePickerPage === 0} onClick={() => setPickerPage((p) => Math.max(0, p - 1))}
                      aria-label="Previous 5" className="w-6 h-6 rounded inline-flex items-center justify-center hover:bg-desk disabled:opacity-35"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button" disabled={safePickerPage >= pickerTotalPages - 1} onClick={() => setPickerPage((p) => Math.min(pickerTotalPages - 1, p + 1))}
                      aria-label="Next 5" className="w-6 h-6 rounded inline-flex items-center justify-center hover:bg-desk disabled:opacity-35"
                    >
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {recentSummaries.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-[11.5px] font-mono uppercase tracking-[0.07em] text-ink-muted">Recent</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {recentSummaries.map((item) => (
                <RecentSummaryCard key={item.id} item={item} onSelect={onSelectSession} />
              ))}
            </div>
          </section>
        )}
      </motion.div>
    </div>
  );
});
