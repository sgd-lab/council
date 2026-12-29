import type { CslStyleId } from './types';
import type { ExportFormatKind } from '../components/studio/studioTypes';

export type QuickExportKind = 'pdf' | ExportFormatKind;
export type AdvancedExportTab = 'academic' | 'citations' | 'share';

export interface ExportOptionItem {
  kind: ExportFormatKind;
  label: string;
  shortLabel: string;
  ext: string;
  description: string;
  filename: string;
  tab: 'primary' | AdvancedExportTab;
  supportsReferencesToggle?: boolean;
}

export interface PreferredExportChoice {
  kind: QuickExportKind;
  shortLabel: string;
}

const PREFERRED_EXPORT_STORAGE_KEY = 'council.studio.preferredExportFormat.v1';

const VALID_QUICK_EXPORT_KINDS = new Set<QuickExportKind>([
  'pdf',
  'docx',
  'md',
  'typst',
  'tex',
  'overleaf-zip',
  'bib',
  'ris',
  'csl-json',
  'share-html',
  'proof-html',
  'proof-json',
  'councilpack',
  'project-bundle',
  'csv',
]);

export const DEFAULT_PREFERRED_EXPORT: PreferredExportChoice = {
  kind: 'pdf',
  shortLabel: 'PDF',
};

export function sanitizeFilenameSegment(raw: string, fallback = 'report'): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || fallback;
}

export function buildExportCatalog(params: {
  sessionId: string;
  cslStyle: CslStyleId;
  cslLabel: string;
  includeReferences: boolean;
}): {
  primary: ExportOptionItem[];
  academic: ExportOptionItem[];
  citations: ExportOptionItem[];
  share: ExportOptionItem[];
  all: ExportOptionItem[];
} {
  const safeId = sanitizeFilenameSegment(params.sessionId, 'council-report');
  const safeStyle = sanitizeFilenameSegment(params.cslStyle, 'apa');
  const styleLabel = params.cslLabel || safeStyle.toUpperCase();

  const primary: ExportOptionItem[] = [
    {
      kind: 'docx',
      label: 'Word Document',
      shortLabel: 'Word',
      ext: '.docx',
      description: params.includeReferences
        ? `Editable manuscript with ${styleLabel} refs`
        : 'Editable manuscript without refs',
      filename: `${safeId}-${safeStyle}.docx`,
      tab: 'primary',
      supportsReferencesToggle: true,
    },
    {
      kind: 'md',
      label: 'Markdown',
      shortLabel: 'MD',
      ext: '.md',
      description: params.includeReferences
        ? `Plain text with ${styleLabel} citations`
        : 'Clean plain text manuscript',
      filename: `${safeId}-${safeStyle}.md`,
      tab: 'primary',
      supportsReferencesToggle: true,
    },
  ];

  const academic: ExportOptionItem[] = [
    {
      kind: 'tex',
      label: 'LaTeX Manuscript',
      shortLabel: 'LaTeX',
      ext: '.tex',
      description: params.includeReferences
        ? 'TeX source with figures & BibTeX link'
        : 'TeX source without bibliography',
      filename: `${safeId}-${safeStyle}.tex`,
      tab: 'academic',
      supportsReferencesToggle: true,
    },
    {
      kind: 'overleaf-zip',
      label: 'Overleaf Package',
      shortLabel: 'Overleaf',
      ext: '.zip',
      description: 'Ready-to-upload main.tex & references.bib',
      filename: `${safeId}-overleaf.zip`,
      tab: 'academic',
    },
    {
      kind: 'typst',
      label: 'Typst Source',
      shortLabel: 'Typst',
      ext: '.typ',
      description: params.includeReferences
        ? 'Typst document with SVG figures & refs'
        : 'Typst document without refs',
      filename: `${safeId}-${safeStyle}.typ`,
      tab: 'academic',
      supportsReferencesToggle: true,
    },
  ];

  const citations: ExportOptionItem[] = [
    {
      kind: 'bib',
      label: 'BibTeX',
      shortLabel: 'BibTeX',
      ext: '.bib',
      description: 'LaTeX & Overleaf bibliography file',
      filename: `${safeId}-references.bib`,
      tab: 'citations',
    },
    {
      kind: 'ris',
      label: 'RIS References',
      shortLabel: 'RIS',
      ext: '.ris',
      description: 'Zotero, EndNote & Mendeley import',
      filename: `${safeId}-references.ris`,
      tab: 'citations',
    },
    {
      kind: 'csl-json',
      label: 'CSL-JSON',
      shortLabel: 'CSL',
      ext: '.csl.json',
      description: 'Structured citation metadata v1.0',
      filename: `${safeId}-references.csl.json`,
      tab: 'citations',
    },
  ];

  const share: ExportOptionItem[] = [
    {
      kind: 'share-html',
      label: 'Read-Only Web Page',
      shortLabel: 'HTML',
      ext: '.html',
      description: 'Self-contained HTML report with sources',
      filename: `${safeId}-share.html`,
      tab: 'share',
    },
    {
      kind: 'proof-html',
      label: 'Audit Proof Bundle',
      shortLabel: 'Proof',
      ext: '.html',
      description: 'Offline claim-to-quote verification report',
      filename: `${safeId}-proof-bundle.html`,
      tab: 'share',
      supportsReferencesToggle: true,
    },
    {
      kind: 'proof-json',
      label: 'Audit Manifest',
      shortLabel: 'Audit',
      ext: '.json',
      description: 'SHA-256 verifiable claim ledger',
      filename: `${safeId}-audit.json`,
      tab: 'share',
    },
    {
      kind: 'csv',
      label: 'Evidence Matrix',
      shortLabel: 'CSV',
      ext: '.csv',
      description: 'Spreadsheet extraction table',
      filename: `${safeId}-matrix.csv`,
      tab: 'share',
    },
    {
      kind: 'project-bundle',
      label: 'Project Backup',
      shortLabel: 'Project',
      ext: '.zip',
      description: 'Re-importable project, chats & revisions',
      filename: `${safeId}.council-project.zip`,
      tab: 'share',
    },
    {
      kind: 'councilpack',
      label: 'Council Pack Archive',
      shortLabel: 'Pack',
      ext: '.json',
      description: 'Portable session & forensics snapshot',
      filename: `${safeId}.councilpack.json`,
      tab: 'share',
    },
  ];

  return {
    primary,
    academic,
    citations,
    share,
    all: [...primary, ...academic, ...citations, ...share],
  };
}

export function loadPreferredExportChoice(
  storage?: Pick<Storage, 'getItem'> | null,
): PreferredExportChoice {
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) return DEFAULT_PREFERRED_EXPORT;
  try {
    const raw = target.getItem(PREFERRED_EXPORT_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERRED_EXPORT;
    const parsed = JSON.parse(raw) as Partial<PreferredExportChoice>;
    if (
      parsed &&
      typeof parsed.kind === 'string' &&
      VALID_QUICK_EXPORT_KINDS.has(parsed.kind as QuickExportKind) &&
      typeof parsed.shortLabel === 'string' &&
      parsed.shortLabel.trim().length > 0 &&
      parsed.shortLabel.trim().length <= 16
    ) {
      return {
        kind: parsed.kind as QuickExportKind,
        shortLabel: parsed.shortLabel.trim(),
      };
    }
  } catch {
    // ignore corrupted storage
  }
  return DEFAULT_PREFERRED_EXPORT;
}

export function savePreferredExportChoice(
  choice: PreferredExportChoice,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  if (!VALID_QUICK_EXPORT_KINDS.has(choice.kind)) return;
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) return;
  try {
    target.setItem(
      PREFERRED_EXPORT_STORAGE_KEY,
      JSON.stringify({
        kind: choice.kind,
        shortLabel: choice.shortLabel.trim().slice(0, 16) || 'PDF',
      }),
    );
  } catch {
    // ignore quota / privacy mode errors
  }
}
