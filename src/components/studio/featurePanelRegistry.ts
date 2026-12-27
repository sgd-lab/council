import {
  createElement,
  lazy,
  useEffect,
  useSyncExternalStore,
  type ComponentType,
  type LazyExoticComponent,
} from 'react';
import type { CouncilSession, CouncilSummary } from '../../council/types';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import {
  BooksMethodIcon,
  ChecklistIcon,
  FeatherQuillIcon,
  FileDiffIcon,
  FingerprintLockIcon,
  GitMergeAiIcon,
  MathFunctionIcon,
  SealCheckIcon,
  TelescopeIcon,
  TopologyStarIcon,
} from '../icons';

export type StudioFeaturePlacement = 'drawer' | 'tab' | 'modal';

export interface StudioFeatureIconProps {
  className?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}

export interface StudioFeatureComponentProps {
  session: CouncilSession;
  draftMarkdown: string;
  summaries?: ReadonlyArray<CouncilSummary>;
  onClose: () => void;
  onSelectSession?: (councilId: string) => void;
  onSessionUpdated?: (session: CouncilSession) => void;
  onInsertMarkdown?: (markdown: string) => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onShowToast?: (message: string, durationMs?: number) => void;
  initialClaimText?: string;
}

export interface StudioFeatureRegistration {
  /** Stable feature identifier (e.g. 'project-chapters', 'novelty-grid'). */
  readonly id: string;
  /** Short button/tab label. */
  readonly label: string;
  /** Concise tooltip & command palette description. */
  readonly description: string;
  /** Where the feature renders inside Council Studio. */
  readonly placement: StudioFeaturePlacement;
  /** Semantic Council icon component. */
  readonly icon: ComponentType<StudioFeatureIconProps>;
  /** Sort order within its placement group (lower renders first). */
  readonly order?: number;
  /** Optional single-key or chord shortcut hint (e.g. 'Alt+N'). */
  readonly shortcut?: string;
  /** Optional part tag for grouping (e.g. 'Project', 'Discovery'). */
  readonly category?: string;
  /** Whether the feature requires an active session to be enabled. */
  readonly requiresSession?: boolean;
  /** Dynamic import loader returning a default-exported React component. */
  readonly loader: () => Promise<{ default: ComponentType<StudioFeatureComponentProps> }>;
}

export type StudioFeatureLazyComponent = LazyExoticComponent<
  ComponentType<StudioFeatureComponentProps>
>;

export const STUDIO_FEATURE_OPEN_EVENT = 'council:open-studio-feature';
export const PROJECTS_CHANGED_EVENT = 'council:projects-changed';

export interface OpenStudioFeatureDetail {
  featureId: string;
  projectId?: string;
  claimText?: string;
  toggle?: boolean;
}

let pendingStudioFeatureOpen: OpenStudioFeatureDetail | null = null;
let pendingStudioFeatureTimer: ReturnType<typeof setTimeout> | null = null;

export function requestOpenStudioFeature(
  featureId: string,
  projectId?: string,
  claimText?: string,
  options?: { toggle?: boolean },
): void {
  if (typeof window === 'undefined') return;
  const detail: OpenStudioFeatureDetail = {
    featureId,
    projectId,
    claimText,
    toggle: options?.toggle,
  };
  pendingStudioFeatureOpen = detail;
  if (pendingStudioFeatureTimer !== null) {
    clearTimeout(pendingStudioFeatureTimer);
  }
  pendingStudioFeatureTimer = setTimeout(() => {
    pendingStudioFeatureOpen = null;
    pendingStudioFeatureTimer = null;
  }, 5_000);

  window.dispatchEvent(
    new CustomEvent<OpenStudioFeatureDetail>(STUDIO_FEATURE_OPEN_EVENT, {
      detail,
    }),
  );
}

export function consumePendingStudioFeatureOpen(): OpenStudioFeatureDetail | null {
  const next = pendingStudioFeatureOpen;
  pendingStudioFeatureOpen = null;
  if (pendingStudioFeatureTimer !== null) {
    clearTimeout(pendingStudioFeatureTimer);
    pendingStudioFeatureTimer = null;
  }
  return next;
}

export function notifyProjectsChanged(projectId?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<{ projectId?: string }>(PROJECTS_CHANGED_EVENT, {
      detail: { projectId },
    }),
  );
}

export const OPEN_REVISION_HISTORY_EVENT = 'council:open-revision-history';

export interface OpenRevisionHistoryDetail {
  sessionId: string;
  revisionId?: string;
}

export function requestOpenRevisionHistory(sessionId: string, revisionId?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OpenRevisionHistoryDetail>(OPEN_REVISION_HISTORY_EVENT, {
      detail: { sessionId, revisionId },
    }),
  );
}

export function useStudioFeatureOpenRequests(
  handler: (detail: OpenStudioFeatureDetail) => void,
): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const pending = consumePendingStudioFeatureOpen();
    if (pending) {
      handler(pending);
    }
    const listener = (event: Event) => {
      const custom = event as CustomEvent<OpenStudioFeatureDetail>;
      if (custom.detail && typeof custom.detail.featureId === 'string') {
        consumePendingStudioFeatureOpen();
        handler(custom.detail);
      }
    };
    window.addEventListener(STUDIO_FEATURE_OPEN_EVENT, listener);
    return () => {
      window.removeEventListener(STUDIO_FEATURE_OPEN_EVENT, listener);
    };
  }, [handler]);
}

export class StudioFeatureRegistry {
  private readonly entries = new Map<string, StudioFeatureRegistration>();
  private readonly lazyCache = new Map<string, StudioFeatureLazyComponent>();
  private readonly listeners = new Set<() => void>();
  private snapshot: ReadonlyArray<StudioFeatureRegistration> = [];

  private rebuildSnapshot(): void {
    this.snapshot = Array.from(this.entries.values()).sort((a, b) => {
      const orderDiff = (a.order ?? 100) - (b.order ?? 100);
      if (orderDiff !== 0) return orderDiff;
      return a.label.localeCompare(b.label);
    });
  }

  private emit(): void {
    this.rebuildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  register(registration: StudioFeatureRegistration): () => void {
    if (!registration.id.trim()) {
      throw new Error('Studio feature registration requires a non-empty id.');
    }
    this.entries.set(registration.id, registration);
    this.lazyCache.delete(registration.id);
    this.emit();
    return () => {
      this.unregister(registration.id);
    };
  }

  unregister(id: string): boolean {
    const removed = this.entries.delete(id);
    this.lazyCache.delete(id);
    if (removed) this.emit();
    return removed;
  }

  get(id: string): StudioFeatureRegistration | undefined {
    return this.entries.get(id);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  getSnapshot(): ReadonlyArray<StudioFeatureRegistration> {
    return this.snapshot;
  }

  list(placement?: StudioFeaturePlacement): ReadonlyArray<StudioFeatureRegistration> {
    if (!placement) return this.snapshot;
    return this.snapshot.filter((item) => item.placement === placement);
  }

  getLazyComponent(id: string): StudioFeatureLazyComponent | null {
    const reg = this.entries.get(id);
    if (!reg) return null;
    const cached = this.lazyCache.get(id);
    if (cached) return cached;
    const lazyComp = lazy(reg.loader);
    this.lazyCache.set(id, lazyComp);
    return lazyComp;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export const studioFeatureRegistry = new StudioFeatureRegistry();

// Built-in Part 0 lazy drawer: Multi-Chapter Project & Chapters manager
studioFeatureRegistry.register({
  id: 'project-chapters',
  label: 'Chapters',
  description: 'Organize multi-chapter projects, reorder chapters, and switch manuscripts',
  placement: 'drawer',
  icon: BooksMethodIcon,
  order: 10,
  category: 'Project',
  requiresSession: false,
  loader: () => import('./ProjectChaptersDrawer'),
});

// Built-in Part 1 lazy drawer: "Has My Idea Already Been Done?" Novelty & Overlap Grid
studioFeatureRegistry.register({
  id: 'novelty-grid',
  label: 'Novelty',
  description: 'Has my idea already been done? Passage-grounded 5-facet novelty & overlap matrix',
  placement: 'drawer',
  icon: TelescopeIcon,
  order: 20,
  shortcut: 'Alt+N',
  category: 'Discovery',
  requiresSession: true,
  loader: () => import('../novelty/NoveltyGridPanel'),
});

// Built-in Part 2 lazy drawer: "Why Do These Studies Disagree?" Conflict Moderator Analyzer
studioFeatureRegistry.register({
  id: 'disagreement-analyzer',
  label: 'Disagreements',
  description: 'Why do these studies disagree? Deterministic moderator splitter & testable hypotheses',
  placement: 'drawer',
  icon: FileDiffIcon,
  order: 30,
  shortcut: 'Alt+D',
  category: 'Evidence',
  requiresSession: true,
  loader: () => import('../matrix/DisagreementPanel'),
});

// Built-in Part 3 lazy drawer: "Same Word, Different Meaning" Construct & Definition Consistency Guard
studioFeatureRegistry.register({
  id: 'term-drift',
  label: 'Terms',
  description: 'Same word, different meaning — construct & definition consistency guard',
  placement: 'drawer',
  icon: FeatherQuillIcon,
  order: 40,
  shortcut: 'Alt+T',
  category: 'Evidence',
  requiresSession: true,
  loader: () => import('./TermDriftPanel'),
});

// Built-in Part 4 lazy drawer: "Audit My Own Draft" Full-Manuscript Citation Fact-Checker
studioFeatureRegistry.register({
  id: 'draft-audit',
  label: 'Audit Draft',
  description: 'Audit my own draft — full-manuscript citation fact-checker with side-by-side passage comparison',
  placement: 'drawer',
  icon: ChecklistIcon,
  order: 50,
  shortcut: 'Alt+A',
  category: 'Evidence',
  requiresSession: true,
  loader: () => import('../audit/DraftAuditPanel'),
});

// Built-in Part 5 lazy drawer: "Quote & Borrowed-Wording Guard" Zero-LLM Text Matcher
studioFeatureRegistry.register({
  id: 'quote-guard',
  label: 'Quote Guard',
  description: 'Zero-LLM direct quote accuracy diff, borrowed-wording detector & provenance notes',
  placement: 'drawer',
  icon: SealCheckIcon,
  order: 60,
  shortcut: 'Alt+Q',
  category: 'Evidence',
  requiresSession: true,
  loader: () => import('./QuoteGuardPanel'),
});

// Built-in Part 6 lazy drawer: "Does My Argument Hold Together?" Multi-Chapter Argument Coherence Engine
studioFeatureRegistry.register({
  id: 'argument-coherence',
  label: 'Coherence',
  description: 'Does my argument hold together? Multi-chapter traceability matrix, flow graph & drift checks',
  placement: 'drawer',
  icon: TopologyStarIcon,
  order: 70,
  shortcut: 'Alt+C',
  category: 'Project',
  requiresSession: true,
  loader: () => import('../coherence/ArgumentCoherencePanel'),
});

// Built-in Part 7 lazy drawer: "Supervisor Round Trip" (Word Tracked Changes, Comments & Response Letter)
studioFeatureRegistry.register({
  id: 'supervisor-roundtrip',
  label: 'Round Trip',
  description: 'Word tracked changes, comments, preserved citation links & point-by-point response letter',
  placement: 'drawer',
  icon: GitMergeAiIcon,
  order: 80,
  shortcut: 'Alt+W',
  category: 'Review',
  requiresSession: true,
  loader: () => import('./SupervisorRoundTripPanel'),
});

// Built-in Part 8 lazy drawer: "My Writing Record" (Local Authorship Telemetry & AI-Use Disclosure)
studioFeatureRegistry.register({
  id: 'writing-record',
  label: 'Writing Record',
  description: 'Local authorship telemetry, daily activity timeline & AI-use disclosure statements',
  placement: 'drawer',
  icon: FingerprintLockIcon,
  order: 90,
  shortcut: 'Alt+H',
  category: 'Review',
  requiresSession: true,
  loader: () => import('./WritingRecordPanel'),
});

// Built-in Part 12 lazy drawer: "Meta-Analysis You Can Click Through" (Interactive Forest Plot -> PDF Cells)
studioFeatureRegistry.register({
  id: 'meta-analysis',
  label: 'Meta-Analysis',
  description: 'Interactive Fixed-Effect & DerSimonian-Laird Forest Plot with human-confirmed values & PDF cell click-through',
  placement: 'drawer',
  icon: MathFunctionIcon,
  order: 95,
  shortcut: 'Alt+M',
  category: 'Evidence',
  requiresSession: true,
  loader: () => import('../meta/MetaAnalysisPanel'),
});

// Built-in lazy drawer: Deterministic Statistical Forensics (GRIM, Statcheck, % checks)
studioFeatureRegistry.register({
  id: 'statistical-forensics',
  label: 'Forensics',
  description: 'Deterministic GRIM, Statcheck (t/F/χ²/r/z), and percentage/denominator verification',
  placement: 'drawer',
  icon: MathFunctionIcon,
  order: 98,
  shortcut: 'Alt+F',
  category: 'Evidence',
  requiresSession: true,
  loader: async () => {
    const { StatisticalForensicsPanel } = await import('./StatisticalForensicsPanel');
    return {
      default: ({ session, onClose }: StudioFeatureComponentProps) =>
        createElement(
          'aside',
          {
            'data-testid': 'studio-feature-drawer-statistical-forensics',
            className:
              'w-[440px] max-w-[94vw] shrink-0 h-full border-l border-hairline bg-surface flex flex-col z-30',
          },
          createElement(
            'div',
            {
              className:
                'h-10 px-3 border-b border-hairline flex items-center justify-between bg-desk shrink-0',
            },
            createElement(
              'span',
              { className: 'text-xs font-medium text-ink' },
              'Statistical Forensics',
            ),
            createElement(
              'button',
              {
                type: 'button',
                onClick: onClose,
                'aria-label': 'Close Statistical Forensics',
                className:
                  'px-1.5 py-0.5 rounded text-xs text-ink-muted hover:text-ink hover:bg-recessed transition-colors',
              },
              '×',
            ),
          ),
          createElement(
            'div',
            { className: 'flex-1 overflow-y-auto p-3' },
            createElement(StatisticalForensicsPanel, { councilId: session.id }),
          ),
        ),
    };
  },
});

export function useStudioFeatures(
  placement?: StudioFeaturePlacement,
): ReadonlyArray<StudioFeatureRegistration> {
  const all = useSyncExternalStore(
    studioFeatureRegistry.subscribe,
    () => studioFeatureRegistry.getSnapshot(),
    () => studioFeatureRegistry.getSnapshot(),
  );
  if (!placement) return all;
  return all.filter((item) => item.placement === placement);
}

export function useStudioFeature(id: string | null): StudioFeatureRegistration | null {
  const all = useSyncExternalStore(
    studioFeatureRegistry.subscribe,
    () => studioFeatureRegistry.getSnapshot(),
    () => studioFeatureRegistry.getSnapshot(),
  );
  if (!id) return null;
  return all.find((item) => item.id === id) ?? null;
}
