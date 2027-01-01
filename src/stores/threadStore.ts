/**
 * Zustand store owning Council sessions, provider catalog, library scope,
 * research skills, and mid-thread model-switch timeline dividers.
 */

import { create } from 'zustand';
import type {
  AirGapStatus,
  CouncilSession,
  CouncilSummary,
  LlmProviderStatus,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderKeySummary,
  ResearchProviderStatus,
  SessionUsageSummary,
} from '../council/types';
import type {
  CouncilUsage,
  LibraryCollection,
  LibraryDocument,
  ProvidersSnapshotResponse,
} from '../council/client';
import { getAllResearchSkills, type ResearchSkill } from '../council/researchSkills';

export interface ModelSwitchDivider {
  readonly id: string;
  readonly councilId: string;
  readonly afterMessageId: string | null;
  readonly afterMessageCount: number;
  readonly fromModel: string;
  readonly toModel: string;
  readonly switchedAt: string;
}

type Updater<T> = T | ((prev: T) => T);

function resolveUpdater<T>(prev: T, next: Updater<T>): T {
  return typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
}

const TIER4_DEFAULT_KEY = 'council:block-tier4-default';

function readInitialBlockTier4(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(TIER4_DEFAULT_KEY) === 'true';
  } catch {
    return false;
  }
}

export interface ThreadStoreState {
  summaries: CouncilSummary[];
  activeId: string;
  isDraftNewChat: boolean;
  session: CouncilSession | null;
  sseStatus: 'connected' | 'reconnecting' | 'idle';
  sessionUsage: CouncilUsage | SessionUsageSummary | null;
  loadError: string | null;

  providers: ResearchProviderStatus[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta | null;
  catalogRefreshing: boolean;
  airGapStatus: AirGapStatus | null;

  libraryDocuments: LibraryDocument[];
  libraryCollections: LibraryCollection[];
  scopedDocIds: string[];
  libraryDocCount: number;
  researchSkills: ResearchSkill[];
  blockTier4Default: boolean;

  selectedChannel: string;
  highlightedSeq: number | null;
  inspectedPieceName: string | null;
  activeSubAgentName: string | null;

  modelSwitchDividers: ModelSwitchDivider[];

  setSummaries: (next: Updater<CouncilSummary[]>) => void;
  setActiveId: (next: Updater<string>) => void;
  setIsDraftNewChat: (next: Updater<boolean>) => void;
  setSession: (next: Updater<CouncilSession | null>) => void;
  setSseStatus: (next: Updater<'connected' | 'reconnecting' | 'idle'>) => void;
  setSessionUsage: (next: Updater<CouncilUsage | SessionUsageSummary | null>) => void;
  setLoadError: (next: Updater<string | null>) => void;

  setProviders: (next: Updater<ResearchProviderStatus[]>) => void;
  setLlmProviders: (next: Updater<LlmProviderStatus[]>) => void;
  setApiKeys: (next: Updater<ProviderKeySummary[]>) => void;
  setModels: (next: Updater<ModelCatalogEntry[]>) => void;
  setCatalogMeta: (next: Updater<ModelCatalogMeta | null>) => void;
  setCatalogRefreshing: (next: Updater<boolean>) => void;
  setAirGapStatus: (next: Updater<AirGapStatus | null>) => void;
  applyProvidersSnapshot: (snapshot: Partial<ProvidersSnapshotResponse>) => void;

  setLibraryDocuments: (next: Updater<LibraryDocument[]>) => void;
  setLibraryCollections: (next: Updater<LibraryCollection[]>) => void;
  setScopedDocIds: (next: Updater<string[]>) => void;
  setLibraryDocCount: (next: Updater<number>) => void;
  setResearchSkills: (next: Updater<ResearchSkill[]>) => void;
  setBlockTier4Default: (next: Updater<boolean>) => void;

  setSelectedChannel: (next: Updater<string>) => void;
  setHighlightedSeq: (next: Updater<number | null>) => void;
  setInspectedPieceName: (next: Updater<string | null>) => void;
  setActiveSubAgentName: (next: Updater<string | null>) => void;

  recordModelSwitchDivider: (entry: {
    councilId: string;
    fromModel: string;
    toModel: string;
    afterMessageId: string | null;
    afterMessageCount: number;
  }) => void;
  clearModelSwitchDividers: (councilId?: string) => void;
}

export const useThreadStore = create<ThreadStoreState>((set) => ({
  summaries: [],
  activeId: '',
  isDraftNewChat: false,
  session: null,
  sseStatus: 'idle',
  sessionUsage: null,
  loadError: null,

  providers: [],
  llmProviders: [],
  apiKeys: [],
  models: [],
  catalogMeta: null,
  catalogRefreshing: false,
  airGapStatus: null,

  libraryDocuments: [],
  libraryCollections: [],
  scopedDocIds: [],
  libraryDocCount: 0,
  researchSkills: getAllResearchSkills(),
  blockTier4Default: readInitialBlockTier4(),

  selectedChannel: '*',
  highlightedSeq: null,
  inspectedPieceName: null,
  activeSubAgentName: null,

  modelSwitchDividers: [],

  setSummaries: (next) => set((s) => ({ summaries: resolveUpdater(s.summaries, next) })),
  setActiveId: (next) => set((s) => ({ activeId: resolveUpdater(s.activeId, next) })),
  setIsDraftNewChat: (next) => set((s) => ({ isDraftNewChat: resolveUpdater(s.isDraftNewChat, next) })),
  setSession: (next) => set((s) => ({ session: resolveUpdater(s.session, next) })),
  setSseStatus: (next) => set((s) => ({ sseStatus: resolveUpdater(s.sseStatus, next) })),
  setSessionUsage: (next) => set((s) => ({ sessionUsage: resolveUpdater(s.sessionUsage, next) })),
  setLoadError: (next) => set((s) => ({ loadError: resolveUpdater(s.loadError, next) })),

  setProviders: (next) => set((s) => ({ providers: resolveUpdater(s.providers, next) })),
  setLlmProviders: (next) => set((s) => ({ llmProviders: resolveUpdater(s.llmProviders, next) })),
  setApiKeys: (next) => set((s) => ({ apiKeys: resolveUpdater(s.apiKeys, next) })),
  setModels: (next) => set((s) => ({ models: resolveUpdater(s.models, next) })),
  setCatalogMeta: (next) => set((s) => ({ catalogMeta: resolveUpdater(s.catalogMeta, next) })),
  setCatalogRefreshing: (next) =>
    set((s) => ({ catalogRefreshing: resolveUpdater(s.catalogRefreshing, next) })),
  setAirGapStatus: (next) => set((s) => ({ airGapStatus: resolveUpdater(s.airGapStatus, next) })),

  applyProvidersSnapshot: (snapshot) =>
    set((s) => ({
      providers: Array.isArray(snapshot.providers) ? snapshot.providers : s.providers,
      llmProviders: Array.isArray(snapshot.llmProviders) ? snapshot.llmProviders : s.llmProviders,
      apiKeys: Array.isArray(snapshot.apiKeys) ? snapshot.apiKeys : s.apiKeys,
      models: Array.isArray(snapshot.models) ? snapshot.models : s.models,
      catalogMeta: snapshot.catalogMeta ?? s.catalogMeta,
    })),

  setLibraryDocuments: (next) =>
    set((s) => ({ libraryDocuments: resolveUpdater(s.libraryDocuments, next) })),
  setLibraryCollections: (next) =>
    set((s) => ({ libraryCollections: resolveUpdater(s.libraryCollections, next) })),
  setScopedDocIds: (next) => set((s) => ({ scopedDocIds: resolveUpdater(s.scopedDocIds, next) })),
  setLibraryDocCount: (next) =>
    set((s) => ({ libraryDocCount: resolveUpdater(s.libraryDocCount, next) })),
  setResearchSkills: (next) =>
    set((s) => ({ researchSkills: resolveUpdater(s.researchSkills, next) })),
  setBlockTier4Default: (next) =>
    set((s) => {
      const resolved = resolveUpdater(s.blockTier4Default, next);
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(TIER4_DEFAULT_KEY, String(resolved));
        } catch {
          // ignore localStorage quota/privacy errors
        }
      }
      return { blockTier4Default: resolved };
    }),

  setSelectedChannel: (next) =>
    set((s) => ({ selectedChannel: resolveUpdater(s.selectedChannel, next) })),
  setHighlightedSeq: (next) =>
    set((s) => ({ highlightedSeq: resolveUpdater(s.highlightedSeq, next) })),
  setInspectedPieceName: (next) =>
    set((s) => ({ inspectedPieceName: resolveUpdater(s.inspectedPieceName, next) })),
  setActiveSubAgentName: (next) =>
    set((s) => ({ activeSubAgentName: resolveUpdater(s.activeSubAgentName, next) })),

  recordModelSwitchDivider: ({ councilId, fromModel, toModel, afterMessageId, afterMessageCount }) => {
    if (!fromModel || !toModel || fromModel === toModel) return;
    set((s) => ({
      modelSwitchDividers: [
        ...s.modelSwitchDividers,
        {
          id: `mdiv-${Date.now()}-${s.modelSwitchDividers.length + 1}`,
          councilId,
          afterMessageId,
          afterMessageCount,
          fromModel,
          toModel,
          switchedAt: new Date().toISOString(),
        },
      ],
    }));
  },

  clearModelSwitchDividers: (councilId) =>
    set((s) => ({
      modelSwitchDividers: councilId
        ? s.modelSwitchDividers.filter((d) => d.councilId !== councilId)
        : [],
    })),
}));
