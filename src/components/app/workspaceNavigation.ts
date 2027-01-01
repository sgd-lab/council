import type { CouncilSession, CouncilSummary } from '../../council/types';
import type {
  SettingsSectionId,
  StudioPanelMode,
  WorkspaceTab,
} from '../WorkspaceTabBar';

import type { ToastTone } from '../../design/statusAndOptimisticHelpers';

export type StudioMode = 'studio' | 'library' | 'evidence' | 'subagents';

export interface ToastNotice {
  id: number;
  message: string;
  action?: { label: string; onClick: () => void };
  tone?: ToastTone;
}

export interface ParsedHashRoute {
  kind: 'home' | 'library' | 'settings' | 'session' | null;
  councilId: string | null;
  mode: StudioMode | null;
  settingsSection: SettingsSectionId | null;
}

export const VALID_MODES = new Set<StudioMode>(['studio', 'library', 'evidence', 'subagents']);

function normalizeStudioMode(raw: string | undefined): StudioMode | null {
  if (!raw) return null;
  const low = raw.toLowerCase();
  if (low === 'trace' || low === 'subagents') return 'subagents';
  return VALID_MODES.has(low as StudioMode) ? (low as StudioMode) : null;
}

export const VALID_SETTINGS_SECTIONS = new Set<SettingsSectionId>([
  'preferences',
  'skills',
  'usage',
  'providers',
  'speech',
  'connectors',
  'privacy',
  'backups',
  'diagnostics',
]);

export const TABS_STORAGE_KEY = 'council.workspaceTabs.v1';
export const TIER4_DEFAULT_KEY = 'council.blockTier4Default.v1';

export const HOME_TAB: WorkspaceTab = { id: 'home', kind: 'home', title: 'Home' };

export function makeSessionTab(councilId: string, title?: string): WorkspaceTab {
  return {
    id: `session:${councilId}`,
    kind: 'session',
    title: title || 'Research Session',
    councilId,
  };
}

export function makeDraftSessionTab(): WorkspaceTab {
  return {
    id: 'session:draft',
    kind: 'session',
    title: 'New Research',
  };
}

export function makeLibraryTab(): WorkspaceTab {
  return { id: 'library', kind: 'library', title: 'Library' };
}

export function makePdfTab(doc: { id: string; title?: string; filename?: string }): WorkspaceTab {
  return {
    id: `pdf:${doc.id}`,
    kind: 'pdf',
    title: doc.title || doc.filename || 'Document',
    docId: doc.id,
  };
}

export function makeSettingsTab(section: SettingsSectionId): WorkspaceTab {
  const titles: Record<SettingsSectionId, string> = {
    preferences: 'Settings',
    skills: 'Research Skills',
    usage: 'Usage & Budget',
    providers: 'Providers & Models',
    speech: 'Voice & Speech',
    connectors: 'Connectors & Search',
    backups: 'Backups & Export',
    diagnostics: 'Diagnostics',
    privacy: 'Privacy & Air-Gap',
  };
  return {
    id: `settings:${section}`,
    kind: 'settings',
    title: titles[section],
    settingsSection: section,
  };
}

export function parseHashRoute(hashOverride?: string): ParsedHashRoute {
  const rawHash =
    typeof hashOverride === 'string'
      ? hashOverride
      : typeof window !== 'undefined'
        ? window.location.hash
        : '';
  const raw = rawHash.replace(/^#\/?/, '').trim();
  if (!raw) return { kind: null, councilId: null, mode: null, settingsSection: null };
  const parts = raw.split('/').filter(Boolean);
  const first = parts[0]?.toLowerCase();
  if (first === 'home') {
    return { kind: 'home', councilId: null, mode: null, settingsSection: null };
  }
  if (first === 'library') {
    return { kind: 'library', councilId: null, mode: 'library', settingsSection: null };
  }
  if (first === 'settings') {
    const sec = (parts[1]?.toLowerCase() ?? 'preferences') as SettingsSectionId;
    return {
      kind: 'settings',
      councilId: null,
      mode: null,
      settingsSection: VALID_SETTINGS_SECTIONS.has(sec) ? sec : 'preferences',
    };
  }
  const safeDecode = (segment: string): string => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  };
  if (parts.length >= 2) {
    const cid = safeDecode(parts[0]);
    const mode = normalizeStudioMode(parts[1]);
    return {
      kind: mode === 'library' ? 'library' : 'session',
      councilId: cid || null,
      mode,
      settingsSection: null,
    };
  }
  if (parts.length === 1) {
    const single = normalizeStudioMode(parts[0]);
    if (single) {
      return {
        kind: single === 'library' ? 'library' : 'session',
        councilId: null,
        mode: single,
        settingsSection: null,
      };
    }
    return {
      kind: 'session',
      councilId: safeDecode(parts[0]),
      mode: null,
      settingsSection: null,
    };
  }
  return { kind: null, councilId: null, mode: null, settingsSection: null };
}

export function buildHashForTab(
  activeTab: WorkspaceTab,
  studioPanelMode: StudioPanelMode,
): string {
  if (activeTab.kind === 'library') {
    return '#/library';
  }
  if (activeTab.kind === 'pdf' && activeTab.docId) {
    return '#/library';
  }
  if (activeTab.kind === 'settings') {
    return `#/settings/${activeTab.settingsSection ?? 'preferences'}`;
  }
  if (activeTab.kind === 'session') {
    const mode: StudioMode =
      studioPanelMode === 'matrix'
        ? 'evidence'
        : studioPanelMode === 'subagents'
          ? 'subagents'
          : 'studio';
    return activeTab.councilId
      ? `#/${encodeURIComponent(activeTab.councilId)}/${mode}`
      : `#/${mode}`;
  }
  return '#/home';
}

export function loadSavedTabs(): { tabs: WorkspaceTab[]; activeTabId: string } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { tabs?: WorkspaceTab[]; activeTabId?: string };
    if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
    const valid = parsed.tabs.filter(
      (t): t is WorkspaceTab =>
        Boolean(t) &&
        typeof t.id === 'string' &&
        typeof t.kind === 'string' &&
        typeof t.title === 'string',
    );
    if (valid.length === 0) return null;
    const active =
      typeof parsed.activeTabId === 'string' && valid.some((t) => t.id === parsed.activeTabId)
        ? parsed.activeTabId
        : valid[0].id;
    return { tabs: valid, activeTabId: active };
  } catch {
    return null;
  }
}

export interface CitedPdfQuotePayload {
  docId: string;
  title: string;
  page: number;
  quote: string;
  note?: string;
  mode?: 'quote' | 'paraphrase';
  evidenceId?: string;
}

export function formatCitedQuoteAsManuscriptAction(payload: CitedPdfQuotePayload): {
  id: string;
  messageId: string;
  mode: 'insert';
  content: string;
  title: string;
} {
  const cleanQuote = payload.quote.replace(/\s+/g, ' ').trim();
  const cleanNote = payload.note?.trim();
  const safePage = Number.isFinite(payload.page) && payload.page >= 1 ? Math.floor(payload.page) : 1;
  const pageLabel = `p. ${safePage}`;
  const header = `${payload.title} (${pageLabel})`;
  const citeToken = payload.evidenceId?.trim() ? ` [${payload.evidenceId.trim()}]` : '';
  const insertMode = payload.mode ?? 'quote';

  let body: string;
  if (insertMode === 'paraphrase') {
    body = citeToken
      ? `(${pageLabel})${citeToken}`
      : `(${payload.title}, ${pageLabel})`;
  } else if (cleanQuote.length > 180) {
    body = citeToken
      ? `> “${cleanQuote}” (${pageLabel})${citeToken}`
      : `> “${cleanQuote}”\n>\n> — *${header}*`;
  } else {
    body = citeToken
      ? `“${cleanQuote}” (${pageLabel})${citeToken}`
      : `“${cleanQuote}” — *${header}*`;
  }

  const content = cleanNote ? `${body}\n\n${cleanNote}` : body;
  return {
    id: `pdf-quote-${payload.docId}-p${safePage}-${Date.now()}`,
    messageId: `pdf-${payload.docId}`,
    mode: 'insert',
    content,
    title: header,
  };
}

export function updateSummariesFromSession(
  prev: CouncilSummary[],
  updated: CouncilSession,
): CouncilSummary[] {
  return prev.map((item) =>
    item.id === updated.id
      ? {
          ...item,
          title: updated.title,
          status: updated.status,
          orchestrationStage: updated.orchestrationStage,
          updatedAt: updated.updatedAt,
          memberCount: updated.members.filter((m) => m.state !== 'killed').length,
          boardSeq: updated.boardSeq,
          wordCount: updated.report.wordCount,
          totalCostUsd: updated.usageSummary?.totalCostUsd ?? item.totalCostUsd,
          totalTokens: updated.usageSummary?.totalTokens ?? item.totalTokens,
          budgetCapUsd: updated.budgetCapUsd ?? item.budgetCapUsd,
        }
      : item,
  );
}
