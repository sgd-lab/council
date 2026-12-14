import crypto from 'node:crypto';

export type CanonicalKeyKind = 'doi' | 'pmid' | 'arxiv' | 'zotero' | 'title_year';

export interface CanonicalKeyInput {
  canonicalKey?: string | null;
  doi?: string | null;
  pmid?: string | null;
  arxivId?: string | null;
  zoteroKey?: string | null;
  title?: string | null;
  year?: number | string | null;
  sourceUrl?: string | null;
}

export interface CanonicalResolutionResult {
  canonicalKey: string;
  kind: CanonicalKeyKind;
  aliases: string[];
  mergedFromKeys: string[];
  existed: boolean;
}

export interface CanonicalRegistrySnapshot {
  canonicalToAliases: Record<string, string[]>;
  canonicalToRecordId: Record<string, string>;
}

const PRIORITY_ORDER: Record<CanonicalKeyKind, number> = {
  doi: 1,
  pmid: 2,
  arxiv: 3,
  zotero: 4,
  title_year: 5,
};

export function normalizeDoi(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;:\s]+$/g, '')
    .toLowerCase();
  if (!trimmed || !/^10\.\d{4,9}\/\S+$/.test(trimmed)) return null;
  return trimmed;
}

export function normalizePmid(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const stripped = raw
    .trim()
    .replace(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i, '')
    .replace(/^pmid:\s*/i, '')
    .replace(/\/+$/g, '');
  const match = stripped.match(/^(\d{4,12})$/);
  return match ? match[1] : null;
}

export function normalizeArxivId(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//i, '')
    .replace(/^arxiv:\s*/i, '')
    .replace(/\.pdf$/i, '')
    .replace(/v\d+$/i, '')
    .toLowerCase();
  if (!cleaned) return null;
  if (/^\d{4}\.\d{4,5}$/.test(cleaned) || /^[a-z-]+\/\d{7}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export function normalizeZoteroKey(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^zotero:\s*/i, '').toUpperCase();
  if (!cleaned || !/^[A-Z0-9_-]{4,64}$/.test(cleaned)) return null;
  return cleaned;
}

export function normalizeYear(raw?: number | string | null): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1400 && raw <= 2150) {
    return raw;
  }
  if (typeof raw === 'string') {
    const match = raw.match(/\b(1[4-9]\d{2}|20\d{2}|21\d{2})\b/);
    if (match) return Number(match[1]);
  }
  return null;
}

export function normalizeTitleForKey(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function classifyCanonicalKey(key: string): CanonicalKeyKind {
  if (key.startsWith('doi:')) return 'doi';
  if (key.startsWith('pmid:')) return 'pmid';
  if (key.startsWith('arxiv:')) return 'arxiv';
  if (key.startsWith('zotero:')) return 'zotero';
  return 'title_year';
}

export function normalizeExistingCanonicalKey(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase().startsWith('doi:')) {
    const doi = normalizeDoi(trimmed);
    return doi ? `doi:${doi}` : null;
  }
  if (trimmed.toLowerCase().startsWith('pmid:')) {
    const pmid = normalizePmid(trimmed);
    return pmid ? `pmid:${pmid}` : null;
  }
  if (trimmed.toLowerCase().startsWith('arxiv:')) {
    const arxiv = normalizeArxivId(trimmed);
    return arxiv ? `arxiv:${arxiv}` : null;
  }
  if (trimmed.toLowerCase().startsWith('zotero:')) {
    const zotero = normalizeZoteroKey(trimmed);
    return zotero ? `zotero:${zotero}` : null;
  }
  if (trimmed.toLowerCase().startsWith('title:')) {
    const rest = trimmed.slice('title:'.length);
    const pipeIndex = rest.lastIndexOf('|');
    if (pipeIndex > 0) {
      const normalizedTitle = normalizeTitleForKey(rest.slice(0, pipeIndex));
      const yearPart = rest.slice(pipeIndex + 1).trim().toLowerCase();
      const parsedYear = normalizeYear(yearPart);
      if (normalizedTitle) {
        return `title:${normalizedTitle}|${parsedYear ?? 'unknown'}`;
      }
    }
  }
  return null;
}

export function extractAllIdentityAliases(input: CanonicalKeyInput): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>();

  const add = (key: string | null) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    aliases.push(key);
  };

  const explicit = normalizeExistingCanonicalKey(input.canonicalKey);
  const doi = normalizeDoi(input.doi) ?? normalizeDoi(input.sourceUrl);
  const pmid = normalizePmid(input.pmid) ?? normalizePmid(input.sourceUrl);
  const arxiv = normalizeArxivId(input.arxivId) ?? normalizeArxivId(input.sourceUrl);
  const zotero = normalizeZoteroKey(input.zoteroKey);
  const title = normalizeTitleForKey(input.title);
  const year = normalizeYear(input.year);

  if (doi) add(`doi:${doi}`);
  if (pmid) add(`pmid:${pmid}`);
  if (arxiv) add(`arxiv:${arxiv}`);
  if (zotero) add(`zotero:${zotero}`);
  if (title) add(`title:${title}|${year ?? 'unknown'}`);
  if (explicit) add(explicit);

  aliases.sort((a, b) => {
    const pa = PRIORITY_ORDER[classifyCanonicalKey(a)];
    const pb = PRIORITY_ORDER[classifyCanonicalKey(b)];
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });

  return aliases;
}

export function computeCanonicalKey(input: CanonicalKeyInput): string {
  const aliases = extractAllIdentityAliases(input);
  if (aliases.length > 0) {
    return aliases[0];
  }
  const fallbackHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(input))
    .digest('hex')
    .slice(0, 16);
  return `title:untitled-${fallbackHash}|unknown`;
}

export function chooseHigherPriorityKey(a: string, b: string): string {
  const pa = PRIORITY_ORDER[classifyCanonicalKey(a)];
  const pb = PRIORITY_ORDER[classifyCanonicalKey(b)];
  if (pa !== pb) return pa < pb ? a : b;
  return a.localeCompare(b) <= 0 ? a : b;
}

export function generateCitekey(input: {
  authors?: string[];
  year?: number | string | null;
  title?: string | null;
  canonicalKey?: string | null;
}): string {
  const firstAuthor = (input.authors?.[0] ?? '').trim();
  let surname = 'anon';
  if (firstAuthor) {
    if (firstAuthor.includes(',')) {
      surname = firstAuthor.split(',')[0].trim();
    } else {
      const parts = firstAuthor.split(/\s+/).filter(Boolean);
      surname = parts[parts.length - 1] ?? 'anon';
    }
  }
  const cleanSurname = surname
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 18) || 'anon';

  const year = normalizeYear(input.year);
  const yearPart = year ? String(year) : 'nd';

  const stopWords = new Set(['the', 'a', 'an', 'of', 'on', 'in', 'for', 'and', 'to', 'with', 'by', 'from']);
  const titleWords = normalizeTitleForKey(input.title)
    .split(' ')
    .filter((w) => w.length >= 2 && !stopWords.has(w));
  const keyword = (titleWords[0] ?? 'work').slice(0, 16);

  const hashSuffix = crypto
    .createHash('sha256')
    .update(input.canonicalKey || `${cleanSurname}|${yearPart}|${normalizeTitleForKey(input.title)}`)
    .digest('hex')
    .slice(0, 4);

  return `${cleanSurname}${yearPart}${keyword}_${hashSuffix}`;
}

export class CanonicalIdentityRegistry {
  private readonly aliasToCanonical = new Map<string, string>();
  private readonly canonicalToAliases = new Map<string, Set<string>>();
  private readonly canonicalToRecordId = new Map<string, string>();

  public register(input: CanonicalKeyInput, recordId?: string): CanonicalResolutionResult {
    const extracted = extractAllIdentityAliases(input);
    const aliases = extracted.length > 0 ? extracted : [computeCanonicalKey(input)];

    const matchedCanonicals = new Set<string>();
    for (const alias of aliases) {
      const existing = this.aliasToCanonical.get(alias);
      if (existing) {
        matchedCanonicals.add(existing);
      }
    }

    const candidates = [...aliases, ...matchedCanonicals];
    let primary = candidates[0];
    for (let i = 1; i < candidates.length; i += 1) {
      primary = chooseHigherPriorityKey(primary, candidates[i]);
    }

    const existed = matchedCanonicals.size > 0;
    const mergedFromKeys: string[] = [];
    const combinedAliases = new Set<string>(aliases);
    combinedAliases.add(primary);

    let inheritedRecordId = recordId;
    for (const oldCanonical of matchedCanonicals) {
      if (oldCanonical !== primary) {
        mergedFromKeys.push(oldCanonical);
      }
      const oldSet = this.canonicalToAliases.get(oldCanonical);
      if (oldSet) {
        for (const a of oldSet) combinedAliases.add(a);
      }
      if (!inheritedRecordId) {
        inheritedRecordId = this.canonicalToRecordId.get(oldCanonical);
      }
      if (oldCanonical !== primary) {
        this.canonicalToAliases.delete(oldCanonical);
        this.canonicalToRecordId.delete(oldCanonical);
      }
    }

    const existingPrimarySet = this.canonicalToAliases.get(primary);
    if (existingPrimarySet) {
      for (const a of existingPrimarySet) combinedAliases.add(a);
    }
    this.canonicalToAliases.set(primary, combinedAliases);

    for (const alias of combinedAliases) {
      this.aliasToCanonical.set(alias, primary);
    }

    if (inheritedRecordId) {
      this.canonicalToRecordId.set(primary, inheritedRecordId);
    }

    return {
      canonicalKey: primary,
      kind: classifyCanonicalKey(primary),
      aliases: Array.from(combinedAliases).sort(),
      mergedFromKeys: mergedFromKeys.sort(),
      existed,
    };
  }

  public resolve(input: CanonicalKeyInput): string | null {
    const aliases = extractAllIdentityAliases(input);
    for (const alias of aliases) {
      const found = this.aliasToCanonical.get(alias);
      if (found) return found;
    }
    return null;
  }

  public resolveAlias(alias: string): string | null {
    const normalized = normalizeExistingCanonicalKey(alias) ?? alias;
    return this.aliasToCanonical.get(normalized) ?? null;
  }

  public getRecordId(canonicalKey: string): string | undefined {
    const resolved = this.resolveAlias(canonicalKey) ?? canonicalKey;
    return this.canonicalToRecordId.get(resolved);
  }

  public setRecordId(canonicalKey: string, recordId: string): void {
    const resolved = this.resolveAlias(canonicalKey) ?? canonicalKey;
    this.canonicalToRecordId.set(resolved, recordId);
  }

  public getAliases(canonicalKey: string): string[] {
    const resolved = this.resolveAlias(canonicalKey) ?? canonicalKey;
    const set = this.canonicalToAliases.get(resolved);
    return set ? Array.from(set).sort() : [];
  }

  public getAllCanonicalKeys(): string[] {
    return Array.from(this.canonicalToAliases.keys()).sort();
  }

  public size(): number {
    return this.canonicalToAliases.size;
  }

  public hasDuplicates(): boolean {
    const seen = new Set<string>();
    for (const key of this.canonicalToAliases.keys()) {
      if (seen.has(key)) return true;
      seen.add(key);
    }
    return false;
  }

  public exportSnapshot(): CanonicalRegistrySnapshot {
    const canonicalToAliases: Record<string, string[]> = {};
    for (const [k, set] of this.canonicalToAliases.entries()) {
      canonicalToAliases[k] = Array.from(set).sort();
    }
    const canonicalToRecordId: Record<string, string> = {};
    for (const [k, id] of this.canonicalToRecordId.entries()) {
      canonicalToRecordId[k] = id;
    }
    return { canonicalToAliases, canonicalToRecordId };
  }

  public importSnapshot(snapshot: CanonicalRegistrySnapshot): void {
    this.aliasToCanonical.clear();
    this.canonicalToAliases.clear();
    this.canonicalToRecordId.clear();
    for (const [canonical, aliases] of Object.entries(snapshot.canonicalToAliases)) {
      const set = new Set<string>([canonical, ...aliases]);
      this.canonicalToAliases.set(canonical, set);
      for (const alias of set) {
        this.aliasToCanonical.set(alias, canonical);
      }
    }
    for (const [canonical, recordId] of Object.entries(snapshot.canonicalToRecordId)) {
      this.canonicalToRecordId.set(canonical, recordId);
    }
  }
}
