export interface WhatsNewItem {
  category: 'Performance' | 'Accessibility' | 'Reliability' | 'Trust' | 'Feature';
  title: string;
  detail: string;
}

export interface WhatsNewRelease {
  version: string;
  date: string;
  headline: string;
  items: WhatsNewItem[];
}

export const LAST_SEEN_VERSION_KEY = 'council.lastSeenVersion.v1';

export const WHATS_NEW_RELEASES: ReadonlyArray<WhatsNewRelease> = [
  {
    version: '0.5.0',
    date: '2026-12-25',
    headline: 'Scholarly Research Studio Suite, Meta-Analysis & Hardened Cache',
    items: [
      {
        category: 'Feature',
        title: 'Click-Through Meta-Analysis & Evidence Verification Drawers',
        detail:
          'Compute deterministic fixed-effect & DerSimonian-Laird random-effects Forest Plots (Alt+M) with mandatory human-value confirmation, plus Novelty Grid (Alt+N), Disagreement Analyzer (Alt+D), Term Drift Guard (Alt+T), and Full-Manuscript Draft Citation Audit (Alt+A).',
      },
      {
        category: 'Trust',
        title: 'Zero-LLM Quote Guard, Coherence Engine, Round Trip & Writing Record',
        detail:
          'Detect altered quotes and unquoted borrowed wording in < 250ms with 0 LLM tokens (Alt+Q), audit multi-chapter thesis coherence (Alt+C), round-trip Word tracked changes and response letters (Alt+W), and export local authorship & AI-use disclosures (Alt+H).',
      },
      {
        category: 'Performance',
        title: 'Rolldown Vendor Splitting & Live Feature Cache Telemetry',
        detail:
          'Isolated ECharts, React Flow, PDF.js, TipTap, XLSX, and DOCX into cacheable lazy chunks, with live L1 RAM / L2 SQLite hit-rate monitoring and 1-click Prune Feature Cache in System Diagnostics.',
      },
      {
        category: 'Reliability',
        title: 'Embargo-Safe Backups & Portable Project Bundles',
        detail:
          'Full backups and portable .council-project.zip bundles now preserve all projects.db scholarly tables while automatically excluding raw interview audio and blocking off-record quote leaks unless an encrypted local archive is explicitly requested.',
      },
    ],
  },
  {
    version: '0.4.0',
    date: '2026-12-21',
    headline: '10k-Doc Performance, Accessibility & Long-Lived Research',
    items: [
      {
        category: 'Performance',
        title: 'Int8 Quantized Vector Cache & Paginated Library SQL',
        detail:
          'Added library.db v3 with 4× smaller Int8 scalar quantization, exact Float32 rescoring, composite pagination indexes, and virtualized Library & Rail lists.',
      },
      {
        category: 'Accessibility',
        title: 'WCAG 2.1 AA Contrast Across Light, Sepia & Dark',
        detail:
          'Calibrated muted, faint, and warning tokens for >= 4.5:1 AA contrast, added keyboard focus traps, skip-to-content navigation, and polite live-region announcements.',
      },
      {
        category: 'Reliability',
        title: 'Actionable Errors, Onboarding & Full Backups',
        detail:
          'Mapped provider, air-gap, PII, budget, context, stall, and circuit errors to direct one-click fixes alongside encrypted VACUUM INTO full backups and project bundles.',
      },
      {
        category: 'Trust',
        title: '500+ Turn Durable SQLite Engine & Verification',
        detail:
          'Rollbackable migrations across chats.db (v8) and library.db (v3), crash-resumable research pipelines, claim provenance reviews, and reproducible research protocols.',
      },
    ],
  },
  {
    version: '0.3.0',
    date: '2026-12-07',
    headline: 'Universal 10-Provider Router, Global Library & Scholarly Studio',
    items: [
      {
        category: 'Feature',
        title: 'Global SQLite Library & Universal Reader',
        detail:
          'Local FTS5 + vector search, PDF bounding-box highlighting, DOCX/XLSX/Markdown ingestion, Zotero sync, and DOI/arXiv/PMID/BibTeX importers.',
      },
      {
        category: 'Trust',
        title: 'Epistemic Rigor & Full-Manuscript NLI Auditor',
        detail:
          'Tier 1–4 source classification, retraction detection, citation stance tracking, and surgical remediation audits.',
      },
      {
        category: 'Feature',
        title: 'Scholarly Exports & Tabbed Studio UX',
        detail:
          'PRISMA 2020 screening, STORM peer-review roundtables, immutable revisions.db snapshots, and DOCX/LaTeX/Typst/Proof Bundle exports.',
      },
    ],
  },
  {
    version: '0.2.0',
    date: '2026-12-05',
    headline: '3-Theme Swiss Design System & Command Palette',
    items: [
      {
        category: 'Feature',
        title: 'Light, Sepia & Dark Editorial Themes',
        detail:
          'Semantic CSS token architecture with Fraunces editorial typography, Plus Jakarta Sans chrome, and JetBrains Mono tabular telemetry.',
      },
    ],
  },
  {
    version: '0.1.0',
    date: '2026-12-04',
    headline: 'Initial Multi-Agent Research Workspace',
    items: [
      {
        category: 'Feature',
        title: 'Express + React 19 + Tiptap v3 Studio',
        detail:
          'Initial multi-agent research orchestration with lazy-loaded 7-engine visualization support.',
      },
    ],
  },
];

export const LATEST_RELEASE_VERSION = WHATS_NEW_RELEASES[0].version;

function getStorage(storage?: Pick<Storage, 'getItem' | 'setItem'>): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function getLastSeenVersion(storage?: Pick<Storage, 'getItem' | 'setItem'>): string | null {
  const s = getStorage(storage);
  if (!s) return null;
  try {
    return s.getItem(LAST_SEEN_VERSION_KEY);
  } catch {
    return null;
  }
}

export function hasUnreadWhatsNew(storage?: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  return getLastSeenVersion(storage) !== LATEST_RELEASE_VERSION;
}

export function markWhatsNewSeen(
  version = LATEST_RELEASE_VERSION,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  const s = getStorage(storage);
  if (!s) return;
  try {
    s.setItem(LAST_SEEN_VERSION_KEY, version);
  } catch {
    void 0;
  }
}
