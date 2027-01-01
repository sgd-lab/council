import type { CslStyleId } from '../../src/council/types';
import type { CslStyleMeta, FormattedBibliographyItem } from '../../src/council/cslFormatter';
import type {
  WordAddinAuditDocumentResponse,
  WordAddinCiteResponse,
  WordAddinLibraryItem,
  WordAddinVerifySelectionResponse,
} from '../../server/routes/wordAddinRoutes';

export const COUNCIL_CITE_TAG_PREFIX = 'council-cite:';
export const COUNCIL_BIBLIOGRAPHY_TAG = 'council-bibliography';
export const DEFAULT_COUNCIL_BASE_URL = 'http://127.0.0.1:3000';

export interface WordCitationControlRecord {
  tag: string;
  title: string;
  text: string;
  itemIds: string[];
}

export interface WordBibliographyBlock {
  tag: string;
  heading: string;
  entries: string[];
}

export interface WordHostAdapter {
  getSelectedText(): Promise<string>;
  getFullDocumentText?(): Promise<string>;
  insertCitationControl(tag: string, title: string, text: string): Promise<void>;
  listCitationControls(): Promise<WordCitationControlRecord[]>;
  updateCitationControl(tag: string, text: string): Promise<boolean>;
  upsertBibliographyControl(tag: string, heading: string, entries: string[]): Promise<void>;
  getBibliographyControl(tag: string): Promise<WordBibliographyBlock | null>;
}

export interface OfficeWordContentControl {
  tag: string;
  title: string;
  text: string;
  appearance?: string;
  insertText(text: string, location: string): void;
  insertParagraph?(text: string, location: string): void;
  clear?(): void;
  load(props: string | string[]): void;
}

export interface OfficeWordContentControlCollection {
  items: OfficeWordContentControl[];
  load(props: string | string[]): void;
  getByTag(tag: string): OfficeWordContentControlCollection;
}

export interface OfficeWordSelection {
  text: string;
  load(props: string | string[]): void;
  insertContentControl(): OfficeWordContentControl;
}

export interface OfficeWordParagraph {
  insertContentControl(): OfficeWordContentControl;
}

export interface OfficeWordDocument {
  contentControls: OfficeWordContentControlCollection;
  body: {
    text?: string;
    load?(props: string | string[]): void;
    insertParagraph(text: string, location: string): OfficeWordParagraph;
  };
  getSelection(): OfficeWordSelection;
}

export interface OfficeWordRequestContext {
  document: OfficeWordDocument;
  sync(): Promise<void>;
}

export interface OfficeWordGlobal {
  run<T>(callback: (context: OfficeWordRequestContext) => Promise<T>): Promise<T>;
}

export interface WordAddinSearchResponse {
  ok: true;
  query: string;
  total: number;
  styles: readonly CslStyleMeta[];
  items: WordAddinLibraryItem[];
}

export interface WordInsertCitationResult {
  tag: string;
  style: CslStyleId;
  inlineCitation: string;
  referenceNumbers: Record<string, number>;
  bibliography: FormattedBibliographyItem[];
  updatedControlCount: number;
}

export interface WordRefreshBibliographyResult {
  style: CslStyleId;
  heading: string;
  citedIds: string[];
  bibliography: FormattedBibliographyItem[];
  updatedControlCount: number;
}

export interface CouncilWordBridgeConfig {
  baseUrl?: string;
  token?: string;
  councilId?: string;
  style?: CslStyleId;
  fetchImpl?: typeof fetch;
  host: WordHostAdapter;
}

export function assertLoopbackBaseUrl(rawBaseUrl: string): string {
  const parsed = new URL(rawBaseUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Council Word Add-in only allows http/https baseUrl, received "${rawBaseUrl}".`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    throw new Error(`Council Word Add-in only allows loopback baseUrl, received "${rawBaseUrl}".`);
  }
  return parsed.origin;
}

export function buildCitationControlTag(itemIds: string[], instanceSeq: number): string {
  const cleanIds = itemIds.map((id) => id.trim()).filter(Boolean);
  return `${COUNCIL_CITE_TAG_PREFIX}${cleanIds.join(',')}#${instanceSeq}`;
}

export function parseCitationControlTag(tag: string): string[] {
  if (!tag.startsWith(COUNCIL_CITE_TAG_PREFIX)) return [];
  const body = tag.slice(COUNCIL_CITE_TAG_PREFIX.length);
  const hashIndex = body.indexOf('#');
  const idPart = hashIndex >= 0 ? body.slice(0, hashIndex) : body;
  return idPart
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

export function formatBibliographyPlainText(heading: string, entries: string[]): string {
  if (entries.length === 0) return '';
  return `${heading}\n${entries.join('\n')}`;
}

export function parseBibliographyPlainText(
  tag: string,
  text: string,
): WordBibliographyBlock | null {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  return {
    tag,
    heading: lines[0],
    entries: lines.slice(1),
  };
}

export function createOfficeWordHostAdapter(wordApi?: OfficeWordGlobal): WordHostAdapter {
  const resolveWord = (): OfficeWordGlobal => {
    const candidate = wordApi ?? (globalThis as { Word?: OfficeWordGlobal }).Word;
    if (!candidate || typeof candidate.run !== 'function') {
      throw new Error('Office.js Word runtime is unavailable in this environment.');
    }
    return candidate;
  };

  return {
    async getSelectedText(): Promise<string> {
      const Word = resolveWord();
      return Word.run(async (context) => {
        const selection = context.document.getSelection();
        selection.load('text');
        await context.sync();
        return (selection.text ?? '').trim();
      });
    },

    async getFullDocumentText(): Promise<string> {
      const Word = resolveWord();
      return Word.run(async (context) => {
        const body = context.document.body;
        if (typeof body.load === 'function') {
          body.load('text');
          await context.sync();
          if (typeof body.text === 'string' && body.text.trim()) {
            return body.text.trim();
          }
        }
        const selection = context.document.getSelection();
        selection.load('text');
        await context.sync();
        return (selection.text ?? '').trim();
      });
    },

    async insertCitationControl(tag: string, title: string, text: string): Promise<void> {
      const Word = resolveWord();
      await Word.run(async (context) => {
        const selection = context.document.getSelection();
        const cc = selection.insertContentControl();
        cc.tag = tag;
        cc.title = title;
        cc.appearance = 'BoundingBox';
        cc.insertText(text, 'Replace');
        await context.sync();
      });
    },

    async listCitationControls(): Promise<WordCitationControlRecord[]> {
      const Word = resolveWord();
      return Word.run(async (context) => {
        const controls = context.document.contentControls;
        controls.load(['tag', 'title', 'text']);
        await context.sync();
        const records: WordCitationControlRecord[] = [];
        for (const item of controls.items) {
          if (!item.tag || !item.tag.startsWith(COUNCIL_CITE_TAG_PREFIX)) continue;
          records.push({
            tag: item.tag,
            title: item.title ?? '',
            text: item.text ?? '',
            itemIds: parseCitationControlTag(item.tag),
          });
        }
        return records;
      });
    },

    async updateCitationControl(tag: string, text: string): Promise<boolean> {
      const Word = resolveWord();
      return Word.run(async (context) => {
        const matches = context.document.contentControls.getByTag(tag);
        matches.load(['tag', 'text']);
        await context.sync();
        if (matches.items.length === 0) return false;
        for (const item of matches.items) {
          item.insertText(text, 'Replace');
        }
        await context.sync();
        return true;
      });
    },

    async upsertBibliographyControl(
      tag: string,
      heading: string,
      entries: string[],
    ): Promise<void> {
      const Word = resolveWord();
      const rendered = formatBibliographyPlainText(heading, entries);
      await Word.run(async (context) => {
        const matches = context.document.contentControls.getByTag(tag);
        matches.load(['tag', 'text']);
        await context.sync();
        if (matches.items.length > 0) {
          matches.items[0].insertText(rendered, 'Replace');
        } else {
          const para = context.document.body.insertParagraph('', 'End');
          const cc = para.insertContentControl();
          cc.tag = tag;
          cc.title = heading;
          cc.appearance = 'BoundingBox';
          cc.insertText(rendered, 'Replace');
        }
        await context.sync();
      });
    },

    async getBibliographyControl(tag: string): Promise<WordBibliographyBlock | null> {
      const Word = resolveWord();
      return Word.run(async (context) => {
        const matches = context.document.contentControls.getByTag(tag);
        matches.load(['tag', 'text']);
        await context.sync();
        if (matches.items.length === 0) return null;
        return parseBibliographyPlainText(tag, matches.items[0].text ?? '');
      });
    },
  };
}

function collectOrderedCitedIds(controls: WordCitationControlRecord[], extraIds: string[] = []): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const control of controls) {
    for (const id of control.itemIds) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }
  }
  for (const id of extraIds) {
    const clean = id.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    ordered.push(clean);
  }
  return ordered;
}

export class CouncilWordBridge {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly councilId?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly host: WordHostAdapter;
  private style: CslStyleId;
  private citeSequence = 0;

  constructor(config: CouncilWordBridgeConfig) {
    this.baseUrl = assertLoopbackBaseUrl(config.baseUrl ?? DEFAULT_COUNCIL_BASE_URL);
    this.token = config.token?.trim() || undefined;
    this.councilId = config.councilId?.trim() || undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.host = config.host;
    this.style = config.style ?? 'apa';
  }

  getStyle(): CslStyleId {
    return this.style;
  }

  setStyle(style: CslStyleId): void {
    this.style = style;
  }

  private buildHeaders(includeJson = false): Record<string, string> {
    const headers: Record<string, string> = {};
    if (includeJson) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
      headers['X-Council-Token'] = this.token;
    }
    return headers;
  }

  private async requestJson<T>(pathWithQuery: string, init?: RequestInit): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${pathWithQuery}`, init);
    const body = (await response.json()) as T & { error?: string };
    if (!response.ok) {
      throw new Error(body.error || `Council request failed with HTTP ${response.status}`);
    }
    return body;
  }

  async searchLibrary(query: string, limit = 25): Promise<WordAddinSearchResponse> {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (this.councilId) params.set('councilId', this.councilId);
    params.set('limit', String(limit));
    return this.requestJson<WordAddinSearchResponse>(
      `/api/word-addin/search?${params.toString()}`,
      {
        method: 'GET',
        headers: this.buildHeaders(false),
      },
    );
  }

  private async formatCitationGroupRemote(
    itemIds: string[],
    allCitedIds: string[],
    style: CslStyleId,
  ): Promise<WordAddinCiteResponse> {
    return this.requestJson<WordAddinCiteResponse>('/api/word-addin/cite', {
      method: 'POST',
      headers: this.buildHeaders(true),
      body: JSON.stringify({
        itemIds,
        allCitedIds,
        style,
        councilId: this.councilId,
      }),
    });
  }

  async insertCitation(
    itemIds: string[],
    styleOverride?: CslStyleId,
  ): Promise<WordInsertCitationResult> {
    const cleanIds = itemIds.map((id) => id.trim()).filter(Boolean);
    if (cleanIds.length === 0) {
      throw new Error('At least one itemId is required to insert a citation.');
    }

    const activeStyle = styleOverride ?? this.style;
    this.style = activeStyle;

    const existingControls = await this.host.listCitationControls();
    const allCitedIds = collectOrderedCitedIds(existingControls, cleanIds);
    const citeResponse = await this.formatCitationGroupRemote(cleanIds, allCitedIds, activeStyle);

    this.citeSequence += 1;
    const tag = buildCitationControlTag(cleanIds, this.citeSequence);
    await this.host.insertCitationControl(
      tag,
      `Council Citation (${activeStyle.toUpperCase()})`,
      citeResponse.inlineCitation,
    );

    const updatedControlCount = await this.syncExistingControls(
      existingControls,
      allCitedIds,
      activeStyle,
      citeResponse.inlineByItemId,
    );

    await this.host.upsertBibliographyControl(
      COUNCIL_BIBLIOGRAPHY_TAG,
      citeResponse.heading,
      citeResponse.bibliography.map((item) => item.formatted),
    );

    return {
      tag,
      style: activeStyle,
      inlineCitation: citeResponse.inlineCitation,
      referenceNumbers: citeResponse.referenceNumbers,
      bibliography: citeResponse.bibliography,
      updatedControlCount,
    };
  }

  async refreshBibliography(styleOverride?: CslStyleId): Promise<WordRefreshBibliographyResult> {
    const activeStyle = styleOverride ?? this.style;
    this.style = activeStyle;

    const controls = await this.host.listCitationControls();
    const citedIds = collectOrderedCitedIds(controls);
    const heading = activeStyle === 'mla' ? 'Works Cited' : 'References';

    if (citedIds.length === 0) {
      await this.host.upsertBibliographyControl(COUNCIL_BIBLIOGRAPHY_TAG, heading, []);
      return {
        style: activeStyle,
        heading,
        citedIds: [],
        bibliography: [],
        updatedControlCount: 0,
      };
    }

    const citeResponse = await this.formatCitationGroupRemote(citedIds, citedIds, activeStyle);
    const updatedControlCount = await this.syncExistingControls(
      controls,
      citedIds,
      activeStyle,
      citeResponse.inlineByItemId,
    );

    await this.host.upsertBibliographyControl(
      COUNCIL_BIBLIOGRAPHY_TAG,
      citeResponse.heading,
      citeResponse.bibliography.map((item) => item.formatted),
    );

    return {
      style: activeStyle,
      heading: citeResponse.heading,
      citedIds,
      bibliography: citeResponse.bibliography,
      updatedControlCount,
    };
  }

  async switchStyle(style: CslStyleId): Promise<WordRefreshBibliographyResult> {
    this.style = style;
    return this.refreshBibliography(style);
  }

  async auditSelection(alpha?: number): Promise<WordAddinVerifySelectionResponse> {
    const text = await this.host.getSelectedText();
    if (!text.trim()) {
      throw new Error('Select one or more paragraphs in Word before running an audit.');
    }
    const controls = await this.host.listCitationControls();
    const citedIds = collectOrderedCitedIds(controls);

    return this.requestJson<WordAddinVerifySelectionResponse>('/api/word-addin/verify-selection', {
      method: 'POST',
      headers: this.buildHeaders(true),
      body: JSON.stringify({
        text,
        citedIds,
        councilId: this.councilId,
        alpha,
      }),
    });
  }

  async auditWholeDocument(options?: {
    filename?: string;
    offlineOnly?: boolean;
  }): Promise<WordAddinAuditDocumentResponse> {
    const text =
      typeof this.host.getFullDocumentText === 'function'
        ? await this.host.getFullDocumentText()
        : await this.host.getSelectedText();
    if (!text.trim()) {
      throw new Error('The Word document appears empty; add text before running a full-manuscript audit.');
    }

    return this.requestJson<WordAddinAuditDocumentResponse>('/api/word-addin/audit-document', {
      method: 'POST',
      headers: this.buildHeaders(true),
      body: JSON.stringify({
        text,
        filename: options?.filename || 'word-manuscript.docx',
        councilId: this.councilId,
        offlineOnly: options?.offlineOnly,
      }),
    });
  }

  private async syncExistingControls(
    controls: WordCitationControlRecord[],
    allCitedIds: string[],
    style: CslStyleId,
    inlineByItemId: Record<string, string>,
  ): Promise<number> {
    let updatedCount = 0;
    for (const control of controls) {
      if (control.itemIds.length === 0) continue;
      let expectedText: string | undefined;
      if (control.itemIds.length === 1) {
        expectedText = inlineByItemId[control.itemIds[0]];
      } else {
        const groupResponse = await this.formatCitationGroupRemote(
          control.itemIds,
          allCitedIds,
          style,
        );
        expectedText = groupResponse.inlineCitation;
      }
      if (expectedText && expectedText !== control.text) {
        const changed = await this.host.updateCitationControl(control.tag, expectedText);
        if (changed) updatedCount += 1;
      }
    }
    return updatedCount;
  }
}
