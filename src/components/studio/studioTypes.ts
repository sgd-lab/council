import type {
  CouncilSession,
  CouncilSummary,
  CslStyleId,
  EvidenceRecord,
  ModelCatalogEntry,
} from '../../council/types';
import { buildFallbackExtractionMatrix } from '../../council/scholarlyExport';
import { downloadFromUrl } from '../../council/downloadHelper';
import type { CouncilTheme } from '../../design/theme';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import type { ReportExcerptPayload } from '../RichReportEditor';
import type { InlineDiffProposal } from '../InlineDiffBanner';
import type { ChatManuscriptActionPayload } from '../../council/manuscriptPatch';
import type { LibraryDocument } from '../../council/client';
import type { RightPanelTabId } from '../../stores/uiLayoutStore';

export type ReportSurfaceMode = 'document' | 'matrix' | 'review' | 'source';
export type ReportFontStyle = 'serif' | 'sans';
export type ReportTextScale = 'compact' | 'standard' | 'large';
export type ReportWidthMeasure = 'focused' | 'wide' | 'full';
export type RightPaneLayoutSize = 'split' | 'wide' | 'full';

export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'restored';

export type PendingChatPatch = InlineDiffProposal & { sectionHeading?: string };

export interface PendingRemoteUpdate {
  markdown: string;
  revision: number;
}

export type ExportFormatKind =
  | 'docx'
  | 'typst'
  | 'tex'
  | 'overleaf-zip'
  | 'md'
  | 'bib'
  | 'ris'
  | 'csl-json'
  | 'proof-html'
  | 'proof-json'
  | 'share-html'
  | 'councilpack'
  | 'project-bundle'
  | 'csv';

export interface ReportStudioViewProps {
  session: CouncilSession;
  models?: ModelCatalogEntry[];
  scopedDocIds?: string[];
  layoutSize: RightPaneLayoutSize;
  onChangeLayoutSize: (size: RightPaneLayoutSize) => void;
  onSaveReport: (markdown: string, title?: string) => Promise<void>;
  onSessionUpdated?: (session: CouncilSession) => void;
  surfaceMode?: ReportSurfaceMode;
  onChangeSurfaceMode?: (mode: ReportSurfaceMode) => void;
  activeRightPanelTab?: RightPanelTabId;
  onSelectRightPanelTab?: (tab: RightPanelTabId) => void;
  hasPdfDoc?: boolean;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  readingMode?: boolean;
  onChangeReadingMode?: (reading: boolean) => void;
  onRunCitationAudit?: () => Promise<void>;
  auditBusy?: boolean;
  onOpenOverview?: () => void;
  onOpenProtocol?: () => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onAskChatWithExcerpt?: (payload: ReportExcerptPayload) => void;
  pendingChatAction?: ChatManuscriptActionPayload | null;
  onConsumePendingChatAction?: () => void;
  openExportMenuSignal?: number;
  summaries?: ReadonlyArray<CouncilSummary>;
  onSelectSession?: (councilId: string) => void;
  libraryDocuments?: LibraryDocument[];
  onOpenImportManuscript?: () => void;
  onOpenWholeThesisExport?: (projectId?: string) => void;
  onOpenPdfBesideDraft?: (doc: LibraryDocument, page?: number) => void;
  besideDraftOpen?: boolean;
  onClosePdfBesideDraft?: () => void;
}

export const CSL_STYLE_OPTIONS: Array<{ id: CslStyleId; label: string }> = [
  { id: 'apa', label: 'APA 7' },
  { id: 'ieee', label: 'IEEE' },
  { id: 'nature', label: 'Nature' },
  { id: 'chicago', label: 'Chicago' },
  { id: 'mla', label: 'MLA 9' },
  { id: 'vancouver', label: 'Vancouver' },
  { id: 'harvard', label: 'Harvard' },
];

export function getWidthMeasureClass(widthMeasure: ReportWidthMeasure): string {
  if (widthMeasure === 'focused') return 'max-w-[740px]';
  if (widthMeasure === 'wide') return 'max-w-[960px]';
  return 'max-w-none';
}

export function buildCitedEvidenceList(
  draftMarkdown: string,
  evidenceMap: Map<string, EvidenceRecord>,
  allEvidence: EvidenceRecord[],
): EvidenceRecord[] {
  const ids = Array.from(new Set(draftMarkdown.match(/ev-\d+/g) ?? []));
  const seen = new Set<string>();
  const ordered: EvidenceRecord[] = [];
  for (const id of ids) {
    const rec = evidenceMap.get(id);
    if (rec && !seen.has(rec.id)) {
      seen.add(rec.id);
      ordered.push(rec);
    }
  }
  for (const ev of allEvidence) {
    if (!seen.has(ev.id)) {
      seen.add(ev.id);
      ordered.push(ev);
    }
  }
  return ordered;
}

export function buildMatrixMarkdownForSlash(
  session: CouncilSession,
  evidenceMap: Map<string, EvidenceRecord>,
): string | null {
  const matrix =
    session.extractionMatrix &&
    session.extractionMatrix.columns.length > 0 &&
    session.extractionMatrix.rows.length > 0
      ? session.extractionMatrix
      : buildFallbackExtractionMatrix(session.evidence);
  if (!matrix || matrix.columns.length === 0) return null;
  const headers = ['Source', ...matrix.columns.map((c) => c.label.replace(/\|/g, '\\|'))];
  const divider = headers.map(() => '---');
  const lines = [`| ${headers.join(' | ')} |`, `| ${divider.join(' | ')} |`];
  for (const row of matrix.rows.slice(0, 12)) {
    const ev = evidenceMap.get(row.evidenceId);
    const sourceLabel = `${(ev?.title ?? row.evidenceId).replace(/\|/g, '\\|')} [${row.evidenceId}]`;
    const cells = matrix.columns.map((col) =>
      (row.cells[col.id]?.value ?? 'Not reported').replace(/\|/g, '\\|').replace(/\r?\n/g, ' '),
    );
    lines.push(`| ${[sourceLabel, ...cells].join(' | ')} |`);
  }
  return `\n${lines.join('\n')}\n`;
}

export async function triggerDownloadUrl(
  url: string,
  filename: string,
): Promise<{ filename: string; bytes: number }> {
  return downloadFromUrl(url, filename);
}

export function formatUpdatedDateLabel(
  reportUpdatedAt?: string,
  sessionUpdatedAt?: string,
): string | null {
  const raw = reportUpdatedAt || sessionUpdatedAt;
  if (!raw) return null;
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function isOrchestrationRunning(stage: CouncilSession['orchestrationStage']): boolean {
  return (
    stage === 'planning' ||
    stage === 'researching' ||
    stage === 'synthesizing' ||
    stage === 'auditing'
  );
}

export function getOrchestrationPhaseLabel(stage: CouncilSession['orchestrationStage']): string {
  if (stage === 'planning') return 'Phase 1 of 4 · Designing research plan';
  if (stage === 'researching') return 'Phase 2 of 4 · Scouts gathering & synthesizing sources';
  if (stage === 'synthesizing') return 'Phase 3 of 4 · Synthesizing publication & visuals';
  return 'Phase 4 of 4 · Adversarially auditing inline citations';
}
