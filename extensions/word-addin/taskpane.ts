import type { CslStyleId } from '../../src/council/types';
import type {
  WordAddinLibraryItem,
  WordAddinVerifySelectionResponse,
} from '../../server/routes/wordAddinRoutes';
import {
  CouncilWordBridge,
  DEFAULT_COUNCIL_BASE_URL,
  createOfficeWordHostAdapter,
  type WordHostAdapter,
} from './wordBridge';

export interface TaskpaneElements {
  searchInput: HTMLInputElement;
  searchButton: HTMLButtonElement;
  styleSelect: HTMLSelectElement;
  insertButton: HTMLButtonElement;
  refreshButton: HTMLButtonElement;
  auditButton: HTMLButtonElement;
  statusEl: HTMLElement;
  resultsEl: HTMLElement;
  auditOutputEl: HTMLElement;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAuditReport(report: WordAddinVerifySelectionResponse): string {
  const summaryBadges = [
    `<span class="badge badge-ok">Supported: ${report.summary.supported}</span>`,
    `<span class="badge badge-warn">Partial/Uncited: ${report.summary.partiallySupported + report.summary.uncited}</span>`,
    `<span class="badge badge-err">Flagged: ${report.summary.contradicted + report.summary.unsupported + report.summary.retracted}</span>`,
    `<span class="badge ${report.summary.forensicsErrors > 0 ? 'badge-err' : 'badge-ok'}">Forensics Errors: ${report.summary.forensicsErrors}</span>`,
  ].join(' ');

  const checkRows = report.checks
    .map(
      (check) =>
        `<div class="finding"><strong>[${escapeHtml(check.granularVerdict)}]</strong> ${escapeHtml(check.claimText)}<div class="item-meta">${escapeHtml(check.auditorNote)}</div></div>`,
    )
    .join('');

  const forensicsRows = report.forensics.findings
    .map(
      (finding) =>
        `<div class="finding"><strong>[${escapeHtml(finding.severity.toUpperCase())} · ${escapeHtml(finding.kind)}]</strong> ${escapeHtml(finding.message)}</div>`,
    )
    .join('');

  return `<div>${summaryBadges}</div>${checkRows || '<div class="item-meta">No factual claims extracted.</div>'}${forensicsRows}`;
}

export class WordTaskpaneController {
  private readonly bridge: CouncilWordBridge;
  private readonly elements: TaskpaneElements;
  private readonly selectedIds = new Set<string>();
  private lastItems: WordAddinLibraryItem[] = [];
  private searchSeq = 0;

  constructor(bridge: CouncilWordBridge, elements: TaskpaneElements) {
    this.bridge = bridge;
    this.elements = elements;
  }

  bind(): void {
    this.elements.searchButton.addEventListener('click', () => {
      void this.handleSearch();
    });
    this.elements.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        void this.handleSearch();
      }
    });
    this.elements.styleSelect.addEventListener('change', () => {
      void this.handleStyleSwitch();
    });
    this.elements.insertButton.addEventListener('click', () => {
      void this.handleInsertCitation();
    });
    this.elements.refreshButton.addEventListener('click', () => {
      void this.handleRefreshBibliography();
    });
    this.elements.auditButton.addEventListener('click', () => {
      void this.handleAuditSelection();
    });
  }

  private setStatus(message: string): void {
    this.elements.statusEl.textContent = message;
  }

  private renderResults(): void {
    if (this.lastItems.length === 0) {
      this.elements.resultsEl.innerHTML =
        '<div class="item-meta">No matching sources found in local Council library.</div>';
      return;
    }

    this.elements.resultsEl.innerHTML = this.lastItems
      .map((item) => {
        const checked = this.selectedIds.has(item.id);
        const authors = item.authors.slice(0, 3).join(', ') || 'Unknown Author';
        const meta = [authors, item.year ? String(item.year) : '', item.venue ?? '']
          .filter(Boolean)
          .join(' · ');
        return `<label class="item ${checked ? 'selected' : ''}" data-item-id="${escapeHtml(item.id)}"><input type="checkbox" ${checked ? 'checked' : ''} value="${escapeHtml(item.id)}" /><div><div class="item-title">${escapeHtml(item.title)}</div><div class="item-meta">${escapeHtml(meta)}</div></div></label>`;
      })
      .join('');

    const inputs = this.elements.resultsEl.querySelectorAll('input[type="checkbox"]');
    inputs.forEach((input) => {
      input.addEventListener('change', (event) => {
        const target = event.target as HTMLInputElement;
        if (target.checked) {
          this.selectedIds.add(target.value);
        } else {
          this.selectedIds.delete(target.value);
        }
        this.renderResults();
      });
    });
  }

  async handleSearch(): Promise<void> {
    const seq = ++this.searchSeq;
    try {
      this.setStatus('Searching local Council library...');
      const result = await this.bridge.searchLibrary(this.elements.searchInput.value);
      if (seq !== this.searchSeq) return;
      this.lastItems = result.items;
      this.renderResults();
      this.setStatus(`Loaded ${result.items.length} source(s) from Council.`);
    } catch (err) {
      if (seq !== this.searchSeq) return;
      this.setStatus(err instanceof Error ? err.message : 'Search failed.');
    }
  }

  async handleStyleSwitch(): Promise<void> {
    try {
      const style = this.elements.styleSelect.value as CslStyleId;
      this.setStatus(`Switching citations to ${style.toUpperCase()}...`);
      const refreshed = await this.bridge.switchStyle(style);
      this.setStatus(
        `Applied ${style.toUpperCase()} (${refreshed.updatedControlCount} citations updated, ${refreshed.bibliography.length} references).`,
      );
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : 'Style switch failed.');
    }
  }

  async handleInsertCitation(): Promise<void> {
    const ids = Array.from(this.selectedIds);
    if (ids.length === 0) {
      this.setStatus('Select at least one library source to cite.');
      return;
    }
    try {
      const style = this.elements.styleSelect.value as CslStyleId;
      this.setStatus('Inserting CSL citation and synchronizing bibliography...');
      const inserted = await this.bridge.insertCitation(ids, style);
      this.selectedIds.clear();
      this.renderResults();
      this.setStatus(
        `Inserted ${inserted.inlineCitation} (${inserted.bibliography.length} references synced).`,
      );
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : 'Citation insert failed.');
    }
  }

  async handleRefreshBibliography(): Promise<void> {
    try {
      const style = this.elements.styleSelect.value as CslStyleId;
      this.setStatus('Refreshing document bibliography...');
      const refreshed = await this.bridge.refreshBibliography(style);
      this.setStatus(
        `Bibliography synchronized (${refreshed.bibliography.length} entries in ${refreshed.style.toUpperCase()}).`,
      );
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : 'Bibliography refresh failed.');
    }
  }

  async handleAuditSelection(): Promise<void> {
    try {
      this.setStatus('Auditing selected Word paragraph against NLI & statistical forensics...');
      const report = await this.bridge.auditSelection();
      this.elements.auditOutputEl.innerHTML = renderAuditReport(report);
      this.setStatus(
        `Audit complete: ${report.claimCount} claim(s), ${report.summary.forensicsErrors} forensics error(s).`,
      );
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : 'Selection audit failed.');
    }
  }
}

export function bootstrapTaskpane(hostOverride?: WordHostAdapter): WordTaskpaneController | null {
  if (typeof document === 'undefined') return null;
  const searchInput = document.getElementById('council-search-input') as HTMLInputElement | null;
  const searchButton = document.getElementById('council-search-btn') as HTMLButtonElement | null;
  const styleSelect = document.getElementById('council-style-select') as HTMLSelectElement | null;
  const insertButton = document.getElementById('council-insert-btn') as HTMLButtonElement | null;
  const refreshButton = document.getElementById('council-refresh-btn') as HTMLButtonElement | null;
  const auditButton = document.getElementById('council-audit-btn') as HTMLButtonElement | null;
  const statusEl = document.getElementById('council-status');
  const resultsEl = document.getElementById('council-results');
  const auditOutputEl = document.getElementById('council-audit-output');

  if (
    !searchInput ||
    !searchButton ||
    !styleSelect ||
    !insertButton ||
    !refreshButton ||
    !auditButton ||
    !statusEl ||
    !resultsEl ||
    !auditOutputEl
  ) {
    return null;
  }

  const host = hostOverride ?? createOfficeWordHostAdapter();
  const bridge = new CouncilWordBridge({
    baseUrl: DEFAULT_COUNCIL_BASE_URL,
    style: styleSelect.value as CslStyleId,
    host,
  });

  const controller = new WordTaskpaneController(bridge, {
    searchInput,
    searchButton,
    styleSelect,
    insertButton,
    refreshButton,
    auditButton,
    statusEl,
    resultsEl,
    auditOutputEl,
  });
  controller.bind();
  void controller.handleSearch();
  return controller;
}

const officeGlobal = (globalThis as { Office?: { onReady?: (cb: () => void) => void } }).Office;
if (officeGlobal && typeof officeGlobal.onReady === 'function') {
  officeGlobal.onReady(() => {
    bootstrapTaskpane();
  });
}
