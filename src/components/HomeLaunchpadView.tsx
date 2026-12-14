import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Folder,
  Image as ImageIcon,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Paperclip,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type {
  CouncilSummary,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ResearchMode,
  ThinkingLevelOption,
} from '../council/types';
import { councilClient, type LibraryCollection, type LibraryDocument } from '../council/client';
import { filterResearchSkills, type ResearchSkill } from '../council/researchSkills';
import {
  formatEffortLabel,
  resolveComposerReasoningState,
  type ReasoningSupport,
} from '../council/reasoningSupport';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import { COUNCIL_MOTION } from '../design/motion';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { ResearchModeToggle } from './ResearchModeToggle';
import {
  detectSmartIdentifier,
  findActiveAtMention,
  formatDocBadge,
  InlineLibraryScopePopover,
  loadComposerDraft,
  matchesDocumentQuery,
  saveComposerDraft,
} from './InlineLibraryScopePopover';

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
}

const PROVIDER_SHORT_LABEL: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  custom: 'Custom',
  subq: 'SubQ',
  coarena: 'Coarena',
  crowllm: 'CrowLLM',
};

export type SearchScopeMode = 'local_library' | 'scholarly' | 'scholarly_web';

const SCHOLARLY_PROVIDER_MODES = new Set<ProviderRoutingMode>([
  'openalex',
  'arxiv',
  'pubmed',
  'crossref',
]);

export const SEARCH_SCOPE_OPTIONS: Array<SelectOption<SearchScopeMode>> = [
  {
    value: 'local_library',
    label: 'Local Library Only',
    description: 'Ground answers strictly in your uploaded library documents',
  },
  {
    value: 'scholarly',
    label: 'Scholarly Databases',
    description: 'Search peer-reviewed literature across OpenAlex, PubMed, arXiv & Crossref',
  },
  {
    value: 'scholarly_web',
    label: 'Scholarly + Web',
    description: 'Combine scholarly databases with live web search engines',
  },
];

export function resolveSearchScopeFromProvider(
  provider: ProviderRoutingMode,
  localOnlyActive: boolean,
): SearchScopeMode {
  if (localOnlyActive) return 'local_library';
  if (SCHOLARLY_PROVIDER_MODES.has(provider)) return 'scholarly';
  return 'scholarly_web';
}

export function mapSearchScopeToProvider(scope: SearchScopeMode): ProviderRoutingMode {
  if (scope === 'scholarly') return 'openalex';
  return 'auto';
}

function formatReasoningTag(support?: ReasoningSupport): string | null {
  if (!support || !support.supported || support.mode === 'none') return null;
  if (support.mode === 'fixed') return 'Fixed thinking';
  if (support.mode === 'toggle') return 'Thinking toggle';
  if (support.mode === 'effort' && support.levels.length > 0) {
    return `Effort: ${support.levels.map(formatEffortLabel).join(' / ')}`;
  }
  return 'Reasoning';
}

function formatRelativeAgo(iso?: string): string {
  if (!iso) return 'Recently';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return `${Math.floor(diffDay / 30)}mo ago`;
}

type MentionItem =
  | { kind: 'folder'; id: string; label: string; docIds: string[]; count: number }
  | { kind: 'doc'; id: string; label: string; badge: string; doc: LibraryDocument };

const QUICK_PICKER_PAGE_SIZE = 5;
const LARGE_PASTE_THRESHOLD = 2500;

function formatCompactTimestamp(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}${mm}${ss}`;
}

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
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) rawFiles.push(f);
      }
    }
  }
  if (rawFiles.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    rawFiles.push(...Array.from(clipboardData.files));
  }
  if (rawFiles.length === 0) return [];

  const stamp = formatCompactTimestamp();
  return rawFiles.map((file, idx) => {
    const trimmedName = (file.name || '').trim();
    const isGenericImage =
      file.type.startsWith('image/') &&
      (!trimmedName ||
        /^image\.(png|jpe?g|webp|gif|svg)$/i.test(trimmedName) ||
        /^blob$/i.test(trimmedName));
    if (isGenericImage) {
      const ext = getImageExtension(file.type);
      const suffix = rawFiles.length > 1 ? `-${idx + 1}` : '';
      return new File([file], `pasted-image-${stamp}${suffix}${ext}`, {
        type: file.type || 'image/png',
        lastModified: Date.now(),
      });
    }
    return file;
  });
}

function isImageDocument(doc?: LibraryDocument | null): boolean {
  if (!doc) return false;
  if (doc.kind === 'image') return true;
  if (doc.mimeType?.toLowerCase().startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|svg)$/i.test(doc.filename || '');
}

function ScopedDocBadgeIcon({ doc }: { doc?: LibraryDocument }) {
  const [imgFailed, setImgFailed] = useState(false);
  if (doc && isImageDocument(doc)) {
    if (!imgFailed) {
      return (
        <img
          src={councilClient.getLibraryFileUrl(doc.id)}
          alt=""
          onError={() => setImgFailed(true)}
          className="w-4 h-4 rounded object-cover shrink-0 border border-accent/20"
        />
      );
    }
    return <ImageIcon className="w-3 h-3 shrink-0" aria-hidden="true" />;
  }
  return <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />;
}

export const HomeLaunchpadView = memo(function HomeLaunchpadView({
  summaries,
  documents,
  collections,
  skills,
  models,
  totalModelCount,
  selectedModel,
  selectedThinking,
  selectedProvider,
  researchMode,
  onChangeModel,
  onChangeThinking,
  onChangeProvider,
  onChangeResearchMode,
  onOpenModelSettings,
  scopedDocIds,
  onScopedDocIdsChange,
  vaultUploading = false,
  submitting,
  onLaunchPrompt,
  onSelectSession,
  onUploadFiles,
  onOpenLibrary,
  onOpenImportModal,
  onStartNewResearch,
  onChatWithDocument,
  onChatWithFolder,
  onOpenDocument,
  onQuickImportIdentifier,
}: HomeLaunchpadViewProps) {
  const [prompt, setPrompt] = useState<string>(() => loadComposerDraft('home'));
  const [cursorPos, setCursorPos] = useState<number>(0);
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

  // Quick action searchable 5-item picker state
  const [pickerMode, setPickerMode] = useState<'file' | 'folder' | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerPage, setPickerPage] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);

  // Persist Home draft in localStorage
  useEffect(() => {
    saveComposerDraft('home', prompt);
  }, [prompt]);

  // Smooth auto-resize for Home textarea (200px default, 420px when expanded)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const cap = composerExpanded ? 420 : 200;
    const minH = composerExpanded ? 180 : 72;
    el.style.height = 'auto';
    el.style.height = `${Math.min(cap, Math.max(minH, el.scrollHeight))}px`;
  }, [prompt, composerExpanded]);

  const promptWordCount = useMemo(() => {
    const trimmed = prompt.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [prompt]);
  const promptTokenEst = Math.round(promptWordCount * 1.3);
  const showExpandToggle =
    composerExpanded || prompt.length >= 120 || prompt.split('\n').length > 2;

  // Close + popover on outside click / Escape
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
  }, [plusMenuOpen]);

  // Reset quick-picker page when query or mode changes
  useEffect(() => {
    setPickerPage(0);
  }, [pickerQuery, pickerMode]);

  const docsById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);
  const collectionNameById = useMemo(
    () => new Map(collections.map((c) => [c.id, c.name])),
    [collections],
  );

  // Model & Thinking selects
  const modelsById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const activeModelObj = modelsById.get(selectedModel);
  const reasoningState = useMemo(
    () => resolveComposerReasoningState(activeModelObj?.reasoningSupport, selectedThinking),
    [activeModelObj?.reasoningSupport, selectedThinking],
  );

  useEffect(() => {
    if (activeModelObj?.reasoningSupport && reasoningState.resetNeeded) {
      onChangeThinking('AUTO');
    }
  }, [activeModelObj?.id, activeModelObj?.reasoningSupport, reasoningState.resetNeeded, onChangeThinking]);

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    return models.map((m) => {
      const providerName = PROVIDER_SHORT_LABEL[m.provider ?? 'gemini'] ?? m.provider ?? 'Gemini';
      const metaParts = [providerName];
      if (m.isFree) metaParts.push('Free');
      const reasoningTag = formatReasoningTag(m.reasoningSupport);
      const descParts = [reasoningTag, m.quotaNote].filter(Boolean);
      return {
        value: m.id,
        label: m.shortLabel,
        description: descParts.join(' · ') || undefined,
        meta: metaParts.join(' · '),
      };
    });
  }, [models]);

  const thinkingOptions = useMemo<Array<SelectOption<ThinkingLevelOption>>>(
    () =>
      reasoningState.options.map((opt) => ({
        value: opt.value as ThinkingLevelOption,
        label: opt.label,
        description:
          opt.value === 'AUTO'
            ? 'Use provider native default'
            : reasoningState.mode === 'toggle'
              ? opt.value === 'on'
                ? 'Enable extended thinking'
                : 'Disable extended thinking'
              : undefined,
      })),
    [reasoningState.options, reasoningState.mode],
  );

  // Live / Research Skills autocomplete
  const slashQuery = useMemo(() => {
    if (!prompt.startsWith('/')) return null;
    if (prompt.includes('\n')) return null;
    return prompt.slice(1);
  }, [prompt]);

  const matchedSkills = useMemo(
    () => (slashQuery !== null ? filterResearchSkills(slashQuery, skills) : []),
    [slashQuery, skills],
  );
  const skillsPopoverOpen = slashQuery !== null && matchedSkills.length > 0;

  useEffect(() => {
    setSkillActiveIndex(0);
  }, [slashQuery]);

  // Live @ File & Folder mention autocomplete (up to 5 items)
  const activeAtMention = useMemo(() => {
    if (skillsPopoverOpen) return null;
    return findActiveAtMention(prompt, cursorPos);
  }, [prompt, cursorPos, skillsPopoverOpen]);

  const matchedMentions = useMemo<MentionItem[]>(() => {
    if (!activeAtMention) return [];
    const q = activeAtMention.query.trim().toLowerCase();
    const items: MentionItem[] = [];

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

  // Smart DOI / arXiv paste detector
  const detectedIdentifier = useMemo(() => {
    const found = detectSmartIdentifier(prompt);
    if (!found || found.raw === dismissedIdentifier) return null;
    return found;
  }, [prompt, dismissedIdentifier]);

  const handleSelectMention = (item: MentionItem) => {
    if (!activeAtMention) return;
    const idsToAdd = item.kind === 'folder' ? item.docIds : [item.id];
    onScopedDocIdsChange(Array.from(new Set([...scopedDocIds, ...idsToAdd])));

    // Cleanly remove the @query token
    const before = prompt.slice(0, activeAtMention.start);
    const after = prompt.slice(activeAtMention.end);
    const nextText =
      before.endsWith(' ') && after.startsWith(' ')
        ? `${before}${after.slice(1)}`
        : `${before}${after}`;
    setPrompt(nextText);
    const nextCursor = before.length;
    setCursorPos(nextCursor);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const handleApplySkill = (skill: ResearchSkill) => {
    if (skill.recommendedMode && skill.recommendedMode !== researchMode) {
      onChangeResearchMode(skill.recommendedMode);
    }
    setPrompt(skill.promptTemplate);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = prompt.trim();
    if (!text || submitting) return;
    setPrompt('');
    setLargePaste(null);
    setPasteError(null);
    saveComposerDraft('home', '');
    await onLaunchPrompt(text, {
      scopedDocIds: scopedDocIds.length > 0 ? scopedDocIds : undefined,
    });
  };

  const handleComposerPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length > 0) {
      e.preventDefault();
      setPasteError(null);
      setPastingUploadLabel(
        files.length === 1
          ? `Uploading pasted file (${files[0].name})…`
          : `Uploading ${files.length} pasted files…`,
      );
      void onUploadFiles(files)
        .catch((err) => {
          setPasteError(
            err instanceof Error ? err.message : 'Unable to upload pasted file.',
          );
        })
        .finally(() => {
          setPastingUploadLabel(null);
        });
      return;
    }

    const pastedText = e.clipboardData?.getData('text/plain') ?? '';
    if (pastedText.length >= LARGE_PASTE_THRESHOLD) {
      setLargePaste({ text: pastedText, charCount: pastedText.length });
    }
  };

  const handleSaveLargePasteAsMd = async () => {
    if (!largePaste || savingLargePaste) return;
    setSavingLargePaste(true);
    setPasteError(null);
    const filename = `pasted-notes-${formatCompactTimestamp()}.md`;
    const file = new File([largePaste.text], filename, { type: 'text/markdown' });
    const textToRemove = largePaste.text;
    try {
      await onUploadFiles([file]);
      setPrompt((prev) =>
        prev.replace(textToRemove, '').replace(/\n{3,}/g, '\n\n').trim(),
      );
      setLargePaste(null);
    } catch (err) {
      setPasteError(
        err instanceof Error ? err.message : 'Unable to save pasted notes to library.',
      );
    } finally {
      setSavingLargePaste(false);
    }
  };

  const handleTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionPopoverOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionActiveIndex((prev) => (prev + 1) % matchedMentions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionActiveIndex((prev) => (prev - 1 + matchedMentions.length) % matchedMentions.length);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const chosen = matchedMentions[mentionActiveIndex] ?? matchedMentions[0];
        if (chosen) handleSelectMention(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setCursorPos(0);
        return;
      }
    }

    if (skillsPopoverOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSkillActiveIndex((prev) => (prev + 1) % matchedSkills.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSkillActiveIndex((prev) => (prev - 1 + matchedSkills.length) % matchedSkills.length);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const chosen = matchedSkills[skillActiveIndex] ?? matchedSkills[0];
        if (chosen) handleApplySkill(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setPrompt('');
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  // Drag-and-drop file handlers
  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      void onUploadFiles(files);
    }
  };

  const recentSummaries = useMemo(() => {
    return [...summaries]
      .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
      .slice(0, 6);
  }, [summaries]);

  // Quick-Action searchable 5-item picker lists
  const filteredPickerDocs = useMemo(() => {
    if (pickerMode !== 'file') return [];
    return documents.filter((doc) => matchesDocumentQuery(doc, pickerQuery, collectionNameById));
  }, [pickerMode, documents, pickerQuery, collectionNameById]);

  const filteredPickerFolders = useMemo(() => {
    if (pickerMode !== 'folder') return [];
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return collections;
    return collections.filter((c) => c.name.toLowerCase().includes(q));
  }, [pickerMode, collections, pickerQuery]);

  const pickerTotalCount =
    pickerMode === 'file' ? filteredPickerDocs.length : filteredPickerFolders.length;
  const pickerTotalPages = Math.max(1, Math.ceil(pickerTotalCount / QUICK_PICKER_PAGE_SIZE));
  const safePickerPage = Math.min(pickerPage, pickerTotalPages - 1);
  const visiblePickerDocs = filteredPickerDocs.slice(
    safePickerPage * QUICK_PICKER_PAGE_SIZE,
    (safePickerPage + 1) * QUICK_PICKER_PAGE_SIZE,
  );
  const visiblePickerFolders = filteredPickerFolders.slice(
    safePickerPage * QUICK_PICKER_PAGE_SIZE,
    (safePickerPage + 1) * QUICK_PICKER_PAGE_SIZE,
  );

  // Scoped docs pills (up to 3 + "+N more")
  const visibleScopedIds = scopedDocIds.slice(0, 3);
  const overflowScopedCount = Math.max(0, scopedDocIds.length - 3);
  const shownCount = models.length;
  const catalogTotal = totalModelCount ?? models.length;

  return (
    <div
      data-testid="home-launchpad-view"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="flex-1 min-h-0 overflow-y-auto bg-desk relative"
    >
      {/* Calm Glowing Drag-and-Drop Overlay */}
      <AnimatePresence>
        {isDraggingFiles && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            data-testid="home-drop-overlay"
            className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center bg-desk/80 backdrop-blur-[2px]"
          >
            <div className="rounded-2xl border-2 border-dashed border-accent bg-paper/95 px-8 py-6 shadow-[var(--shadow-popover)] text-center space-y-2 max-w-sm">
              <div className="w-11 h-11 rounded-full bg-accent-tint text-accent flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="text-[14px] font-semibold text-ink">
                Drop files to upload &amp; scope to this chat
              </div>
              <p className="text-[12px] text-ink-muted">
                PDF, DOCX, XLSX, CSV, or Markdown indexed to Library immediately
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={VAULT_ACCEPT_ATTRIBUTE}
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) void onUploadFiles(files);
        }}
      />

      <motion.div
        {...COUNCIL_MOTION.viewTransition}
        className="max-w-3xl mx-auto px-5 sm:px-8 py-10 sm:py-14 space-y-10"
      >
        {/* Calm Centered Header + Full-Parity Composer */}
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
            {pasteError && (
              <div role="alert" className="text-[12px] text-signal-error px-1">
                {pasteError}
              </div>
            )}

            {/* Pasted file upload progress indicator */}
            <AnimatePresence>
              {pastingUploadLabel && (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  data-testid="home-paste-uploading-chip"
                  className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-paper border border-hairline shadow-2xs text-[12px] text-ink-secondary"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" />
                  <span className="truncate">{pastingUploadLabel}</span>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Large Paste Smart Action Chip (>= 2,500 chars) */}
            <AnimatePresence>
              {largePaste && (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  data-testid="home-large-paste-chip"
                  className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-paper border border-accent/40 shadow-2xs text-[12px]"
                >
                  <button
                    type="button"
                    disabled={savingLargePaste}
                    onClick={() => void handleSaveLargePasteAsMd()}
                    className="inline-flex items-center gap-2 text-left text-ink hover:text-accent transition-colors min-w-0 flex-1 disabled:opacity-60"
                  >
                    {savingLargePaste ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">
                      Large paste ({largePaste.charCount.toLocaleString()} chars) — Save as .md &amp; scope
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLargePaste(null)}
                    aria-label="Dismiss large paste suggestion"
                    className="p-0.5 rounded text-ink-muted hover:text-ink shrink-0"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Smart DOI / arXiv Paste Detector Chip */}
            <AnimatePresence>
              {detectedIdentifier && onQuickImportIdentifier && (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  data-testid="home-smart-identifier-chip"
                  className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-paper border border-accent/40 shadow-2xs text-[12px]"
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

            {/* Live @ File & Folder Mention Autocomplete Popover */}
            <AnimatePresence>
              {mentionPopoverOpen && (
                <motion.div
                  initial={COUNCIL_MOTION.popoverSpring.initial}
                  animate={COUNCIL_MOTION.popoverSpring.animate}
                  exit={COUNCIL_MOTION.popoverSpring.exit}
                  transition={COUNCIL_MOTION.popoverSpring.transition}
                  data-testid="home-at-mention-popover"
                  role="listbox"
                  aria-label="Scope library file or folder"
                  className="absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-2xl p-1.5"
                >
                  <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                    <span>Scope Library File or Folder</span>
                    <span>↑↓ Navigate · Enter to scope</span>
                  </div>
                  {matchedMentions.map((item, idx) => {
                    const isActive = idx === mentionActiveIndex;
                    return (
                      <button
                        key={`${item.kind}-${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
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
                          <span className="text-[12.5px] font-medium text-ink truncate">
                            {item.label}
                          </span>
                        </div>
                        <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
                          {item.kind === 'folder' ? `Folder · ${item.count}` : item.badge}
                        </span>
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Live / Research Skills Autocomplete Popover */}
            <AnimatePresence>
              {skillsPopoverOpen && (
                <motion.div
                  initial={COUNCIL_MOTION.popoverSpring.initial}
                  animate={COUNCIL_MOTION.popoverSpring.animate}
                  exit={COUNCIL_MOTION.popoverSpring.exit}
                  transition={COUNCIL_MOTION.popoverSpring.transition}
                  data-testid="home-skills-popover"
                  role="listbox"
                  aria-label="Research skills"
                  className="absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-2xl p-1.5 max-h-72 overflow-y-auto"
                >
                  <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                    <span>Research Skills</span>
                    <span>↑↓ Navigate · Enter to use</span>
                  </div>
                  {matchedSkills.map((skill, idx) => {
                    const isActive = idx === skillActiveIndex;
                    return (
                      <button
                        key={skill.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        onMouseEnter={() => setSkillActiveIndex(idx)}
                        onClick={() => handleApplySkill(skill)}
                        className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-start justify-between gap-3 ${
                          isActive ? 'bg-recessed text-ink' : 'hover:bg-desk text-ink-secondary'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11.5px] font-semibold text-accent">
                              /{skill.slug}
                            </span>
                            <span className="text-[12.5px] font-medium text-ink truncate">
                              {skill.title}
                            </span>
                          </div>
                          <p className="text-[11.5px] text-ink-muted line-clamp-1">
                            {skill.description}
                          </p>
                        </div>
                        {skill.badge && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
                            {skill.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Full-Parity Pill Composer */}
            <form
              onSubmit={handleSubmit}
              onPaste={handleComposerPaste}
              className="pill-composer rounded-2xl bg-paper border border-hairline shadow-[var(--shadow-paper)] focus-within:border-accent/60 transition-colors"
            >
              {/* Individual Removable Scoped File Pills */}
              {scopedDocIds.length > 0 && (
                <div
                  data-testid="home-scoped-docs-strip"
                  className="px-3.5 pt-2.5 pb-0.5 flex flex-wrap items-center gap-1.5"
                >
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
                            else {
                              setPlusMenuView('scope');
                              setPlusMenuOpen(true);
                            }
                          }}
                          title={`Open ${label}`}
                          className="inline-flex items-center gap-1.5 min-w-0 hover:underline"
                        >
                          <ScopedDocBadgeIcon doc={doc} />
                          <span className="truncate">{label}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId))
                          }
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
                      onClick={() => {
                        setPlusMenuView('scope');
                        setPlusMenuOpen(true);
                      }}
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

              {/* Main input row: Circular + menu + Textarea */}
              <div className="flex items-start gap-2.5 px-3 pt-3 pb-1.5">
                <div ref={plusMenuRef} className="relative pt-0.5 shrink-0">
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
                      <motion.div
                        initial={COUNCIL_MOTION.popoverSpring.initial}
                        animate={COUNCIL_MOTION.popoverSpring.animate}
                        exit={COUNCIL_MOTION.popoverSpring.exit}
                        transition={COUNCIL_MOTION.popoverSpring.transition}
                        className="absolute left-0 top-10 z-40"
                      >
                        {plusMenuView === 'scope' ? (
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
                            onOpenFullLibrary={onOpenLibrary}
                            onOpenDocument={onOpenDocument}
                          />
                        ) : (
                          <div
                            role="menu"
                            data-testid="home-plus-popover"
                            className="w-64 popover-surface rounded-xl p-1.5 space-y-0.5"
                          >
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPlusMenuOpen(false);
                                fileInputRef.current?.click();
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                            >
                              <Paperclip className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">Upload files</div>
                                <div className="text-[11px] text-ink-muted">
                                  PDF, DOCX, XLSX, CSV, MD
                                </div>
                              </div>
                            </button>

                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPlusMenuOpen(false);
                                onOpenImportModal();
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                            >
                              <Upload className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">
                                  Import DOI / Zotero / BibTeX
                                </div>
                                <div className="text-[11px] text-ink-muted">
                                  Pull papers directly to Library
                                </div>
                              </div>
                            </button>

                            <button
                              type="button"
                              role="menuitem"
                              data-testid="home-scope-library-docs-btn"
                              onClick={() => setPlusMenuView('scope')}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                            >
                              <BookOpen className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">Scope library docs</div>
                                <div className="text-[11px] text-ink-muted">
                                  {documents.length > 0
                                    ? `${documents.length} indexed in library`
                                    : 'Ground chat in your files'}
                                </div>
                              </div>
                            </button>

                            <div className="my-1 border-t border-hairline" />

                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPlusMenuOpen(false);
                                setPrompt('/');
                                window.requestAnimationFrame(() => textareaRef.current?.focus());
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                            >
                              <Sparkles className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">
                                  Use a Research Skill (/)
                                </div>
                                <div className="text-[11px] text-ink-muted">
                                  Audit, Matrix, Peer Review…
                                </div>
                              </div>
                            </button>
                          </div>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <textarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={(e) => {
                    setPrompt(e.target.value);
                    setCursorPos(e.target.selectionStart ?? e.target.value.length);
                  }}
                  onClick={(e) => {
                    setCursorPos(e.currentTarget.selectionStart ?? prompt.length);
                  }}
                  onKeyUp={(e) => {
                    setCursorPos(e.currentTarget.selectionStart ?? prompt.length);
                  }}
                  onKeyDown={handleTextareaKeyDown}
                  rows={3}
                  placeholder="Ask a research question, type / for skills, or @ to scope a file…"
                  data-testid="home-prompt-input"
                  className={`flex-1 min-w-0 resize-none bg-transparent py-1 text-[14.5px] leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none transition-[max-height] duration-150 ${
                    composerExpanded ? 'max-h-[420px]' : 'max-h-[200px]'
                  }`}
                />
              </div>

              {/* Bottom Full-Parity Control Row */}
              <div className="px-3 pb-2.5 pt-1.5 border-t border-hairline/70 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <CustomSelect
                    id="home-model-select"
                    ariaLabel="Research model"
                    value={selectedModel}
                    options={modelOptions}
                    direction="down"
                    minMenuWidth="w-72"
                    onChange={onChangeModel}
                  />

                  {reasoningState.visible && reasoningState.interactive ? (
                    <CustomSelect
                      id="home-thinking-select"
                      ariaLabel="Thinking level"
                      prefix="Think:"
                      value={reasoningState.effectiveValue as ThinkingLevelOption}
                      options={thinkingOptions}
                      direction="down"
                      minMenuWidth="w-56"
                      onChange={onChangeThinking}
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

                  {/* Zero-lag Fast | Deep Mode Pill */}
                  <ResearchModeToggle
                    value={researchMode}
                    onChange={onChangeResearchMode}
                    testId="home-research-mode-toggle"
                    fastTestId="home-research-mode-fast"
                    deepTestId="home-research-mode-deep"
                  />
                </div>

                <div className="flex items-center gap-1.5 ml-auto shrink-0">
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
                    onClick={() => setShowSearchSettings((v) => !v)}
                    aria-expanded={showSearchSettings}
                    aria-label="Search scope and model options"
                    title="Search scope & model customization"
                    data-testid="home-search-settings-btn"
                    className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors ${
                      showSearchSettings ||
                      resolveSearchScopeFromProvider(selectedProvider, localOnlyScope) !== 'scholarly_web'
                        ? 'border-ink text-ink bg-recessed'
                        : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  </motion.button>

                  <motion.button
                    type="submit"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={submitting || !prompt.trim()}
                    data-testid="home-prompt-submit"
                    aria-label="Start research"
                    className="w-8 h-8 rounded-full btn-ink inline-flex items-center justify-center disabled:opacity-40 transition-opacity"
                  >
                    {submitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <ArrowUp className="w-4 h-4" aria-hidden="true" />
                    )}
                  </motion.button>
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
                        <span className="font-medium text-ink">Search Scope:</span>
                        <CustomSelect
                          id="home-provider-select"
                          ariaLabel="Search scope"
                          value={resolveSearchScopeFromProvider(selectedProvider, localOnlyScope)}
                          options={SEARCH_SCOPE_OPTIONS}
                          direction="down"
                          minMenuWidth="w-64"
                          onChange={(nextScope) => {
                            if (nextScope === 'local_library') {
                              setLocalOnlyScope(true);
                              if (scopedDocIds.length === 0 && documents.length > 0) {
                                onScopedDocIdsChange(documents.map((d) => d.id));
                              }
                            } else {
                              setLocalOnlyScope(false);
                            }
                            onChangeProvider(mapSearchScopeToProvider(nextScope));
                          }}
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
            </form>
          </div>

          {/* Quick-launch Research Skills Pills */}
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {skills.slice(0, 6).map((skill) => (
              <button
                key={skill.id}
                type="button"
                onClick={() => handleApplySkill(skill)}
                title={skill.description}
                className="px-2.5 py-1 rounded-full bg-paper border border-hairline text-[11.5px] text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors inline-flex items-center gap-1.5"
              >
                <span className="font-mono text-[10.5px] text-accent">/{skill.slug}</span>
                <span>{skill.title}</span>
              </button>
            ))}
          </div>
        </section>

        {/* 2x2 Quick Actions Grid */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[11.5px] font-mono uppercase tracking-[0.07em] text-ink-muted">
              Quick actions
            </h2>
            <button
              type="button"
              onClick={onOpenImportModal}
              className="text-[12px] text-ink-muted hover:text-ink transition-colors"
            >
              Import DOI / Zotero / BibTeX →
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              data-testid="home-action-upload"
              className="group p-4 rounded-xl bg-paper border border-hairline hover:border-hairline-strong shadow-[var(--shadow-paper)] text-left flex items-start gap-3 transition-colors"
            >
              <div className="w-9 h-9 rounded-lg bg-desk border border-hairline flex items-center justify-center text-ink-secondary group-hover:text-accent shrink-0">
                <Upload className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-ink">Upload</div>
                <p className="text-[12px] text-ink-muted mt-0.5 leading-snug">
                  Add PDFs, Word docs, spreadsheets, or notes to your Global Library.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={onStartNewResearch}
              data-testid="home-action-new-research"
              className="group p-4 rounded-xl bg-paper border border-hairline hover:border-hairline-strong shadow-[var(--shadow-paper)] text-left flex items-start gap-3 transition-colors"
            >
              <div className="w-9 h-9 rounded-lg bg-desk border border-hairline flex items-center justify-center text-ink-secondary group-hover:text-accent shrink-0">
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-ink">New Research</div>
                <p className="text-[12px] text-ink-muted mt-0.5 leading-snug">
                  Open a fresh multi-agent council studio with split manuscript view.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                if (documents.length === 0) onOpenLibrary();
                else {
                  setPickerQuery('');
                  setPickerMode((m) => (m === 'file' ? null : 'file'));
                }
              }}
              data-testid="home-action-chat-file"
              className={`group p-4 rounded-xl bg-paper border text-left flex items-start gap-3 transition-colors shadow-[var(--shadow-paper)] ${
                pickerMode === 'file'
                  ? 'border-accent'
                  : 'border-hairline hover:border-hairline-strong'
              }`}
            >
              <div className="w-9 h-9 rounded-lg bg-desk border border-hairline flex items-center justify-center text-ink-secondary group-hover:text-accent shrink-0">
                <FileText className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-ink">Chat with file</div>
                <p className="text-[12px] text-ink-muted mt-0.5 leading-snug">
                  {documents.length > 0
                    ? `Scope any of your ${documents.length} library documents with citations.`
                    : 'Upload or import a paper to ask grounded questions.'}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                if (collections.length === 0) onOpenLibrary();
                else {
                  setPickerQuery('');
                  setPickerMode((m) => (m === 'folder' ? null : 'folder'));
                }
              }}
              data-testid="home-action-chat-folder"
              className={`group p-4 rounded-xl bg-paper border text-left flex items-start gap-3 transition-colors shadow-[var(--shadow-paper)] ${
                pickerMode === 'folder'
                  ? 'border-accent'
                  : 'border-hairline hover:border-hairline-strong'
              }`}
            >
              <div className="w-9 h-9 rounded-lg bg-desk border border-hairline flex items-center justify-center text-ink-secondary group-hover:text-accent shrink-0">
                <Folder className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-ink">Chat with folder</div>
                <p className="text-[12px] text-ink-muted mt-0.5 leading-snug">
                  {collections.length > 0
                    ? `Synthesize across ${collections.length} saved library folder${collections.length === 1 ? '' : 's'}.`
                    : 'Create a folder in Library to scope multiple sources together.'}
                </p>
              </div>
            </button>
          </div>

          {/* Tidy Searchable 5-Item Inline File / Folder Picker */}
          {pickerMode && (
            <div className="rounded-xl bg-paper border border-hairline p-3 space-y-2.5 shadow-[var(--shadow-paper)]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                  {pickerMode === 'file'
                    ? 'Select a document to scope & chat'
                    : 'Select a folder to scope & chat'}
                </span>
                <button
                  type="button"
                  onClick={() => setPickerMode(null)}
                  className="text-[11.5px] text-ink-faint hover:text-ink"
                >
                  Close
                </button>
              </div>

              <div className="relative flex items-center">
                <Search
                  className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  autoFocus
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={
                    pickerMode === 'file'
                      ? 'Search files by name, tag, or author…'
                      : 'Search folders…'
                  }
                  className="w-full h-8 pl-8 pr-7 rounded-lg bg-desk border border-hairline text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                />
                {pickerQuery && (
                  <button
                    type="button"
                    onClick={() => setPickerQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2 text-ink-faint hover:text-ink"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>

              {pickerMode === 'file' ? (
                visiblePickerDocs.length === 0 ? (
                  <div className="py-3 text-center text-[12px] text-ink-muted">
                    No matching documents.
                  </div>
                ) : (
                  <div className="space-y-1">
                    {visiblePickerDocs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => {
                          setPickerMode(null);
                          onChatWithDocument(doc);
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-desk/70 hover:bg-desk border border-hairline text-left text-[12.5px] text-ink transition-colors"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <FileText className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                          <span className="truncate">{doc.title || doc.filename}</span>
                        </span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-paper border border-hairline text-ink-muted shrink-0">
                          {formatDocBadge(doc)}
                        </span>
                      </button>
                    ))}
                  </div>
                )
              ) : visiblePickerFolders.length === 0 ? (
                <div className="py-3 text-center text-[12px] text-ink-muted">
                  No matching folders.
                </div>
              ) : (
                <div className="space-y-1">
                  {visiblePickerFolders.map((col) => {
                    const count = documents.filter((d) =>
                      d.collectionIds?.includes(col.id),
                    ).length;
                    return (
                      <button
                        key={col.id}
                        type="button"
                        onClick={() => {
                          setPickerMode(null);
                          onChatWithFolder(col);
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-desk/70 hover:bg-desk border border-hairline text-left text-[12.5px] text-ink transition-colors"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <Folder className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                          <span className="truncate">{col.name}</span>
                        </span>
                        <span className="font-mono text-[10.5px] text-ink-muted shrink-0">
                          {count} doc{count === 1 ? '' : 's'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {pickerTotalCount > QUICK_PICKER_PAGE_SIZE && (
                <div className="pt-1 flex items-center justify-between text-[11px] font-mono text-ink-muted">
                  <span>
                    Showing {safePickerPage * QUICK_PICKER_PAGE_SIZE + 1}–
                    {Math.min(pickerTotalCount, (safePickerPage + 1) * QUICK_PICKER_PAGE_SIZE)} of{' '}
                    {pickerTotalCount}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={safePickerPage === 0}
                      onClick={() => setPickerPage((p) => Math.max(0, p - 1))}
                      aria-label="Previous 5"
                      className="w-6 h-6 rounded inline-flex items-center justify-center hover:bg-desk disabled:opacity-35"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={safePickerPage >= pickerTotalPages - 1}
                      onClick={() => setPickerPage((p) => Math.min(pickerTotalPages - 1, p + 1))}
                      aria-label="Next 5"
                      className="w-6 h-6 rounded inline-flex items-center justify-center hover:bg-desk disabled:opacity-35"
                    >
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Recent Reports & Chats */}
        {recentSummaries.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-[11.5px] font-mono uppercase tracking-[0.07em] text-ink-muted">
              Recent
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {recentSummaries.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectSession(item.id)}
                  data-testid={`home-recent-${item.id}`}
                  className="group p-4 rounded-xl bg-paper border border-hairline hover:border-hairline-strong shadow-[var(--shadow-paper)] text-left flex flex-col justify-between gap-3 transition-colors"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[13.5px] font-medium text-ink leading-snug line-clamp-2">
                        {item.title}
                      </span>
                      <ArrowUpRight
                        className="w-3.5 h-3.5 text-ink-faint group-hover:text-ink shrink-0 mt-0.5 transition-colors"
                        aria-hidden="true"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-ink-muted">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" aria-hidden="true" />
                      {formatRelativeAgo(item.updatedAt)}
                    </span>
                    <span>
                      {item.wordCount > 0 ? `${item.wordCount.toLocaleString()} words` : item.status}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </motion.div>
    </div>
  );
});
