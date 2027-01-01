/**
 * Shared normalized rule model for uploaded Custom CSL 1.0.2 Citation Styles.
 * Used identically on the Express backend (Word/LaTeX/Typst/Whole-Thesis exports)
 * and in the React browser client (live editor chips + live Bibliography).
 */

export type CustomCslCitationMode = 'author-date' | 'numeric' | 'superscript' | 'author-page';

export interface CustomCslParsedRules {
  citationMode: CustomCslCitationMode;
  inlinePrefix: string;
  inlineSuffix: string;
  inlineDelimiter: string;
  authorYearDelimiter: string;
  andText: '&' | 'and';
  etAlMin: number;
  etAlUseFirst: number;
  sortBibliography: 'alpha' | 'citation-order';
  titleQuotes: 'double' | 'single' | 'none';
  yearPosition: 'after-authors' | 'end';
  journalItalic: boolean;
  bibliographyHeading: 'References' | 'Bibliography' | 'Works Cited';
}

export interface CustomCslStyleRecord {
  id: string;
  title: string;
  shortTitle: string;
  category: string;
  citationMode: CustomCslCitationMode;
  rules: CustomCslParsedRules;
  contentHash: string;
  createdAt: number;
}

export const DEFAULT_CUSTOM_CSL_RULES: CustomCslParsedRules = {
  citationMode: 'author-date',
  inlinePrefix: '(',
  inlineSuffix: ')',
  inlineDelimiter: '; ',
  authorYearDelimiter: ', ',
  andText: '&',
  etAlMin: 3,
  etAlUseFirst: 1,
  sortBibliography: 'alpha',
  titleQuotes: 'none',
  yearPosition: 'after-authors',
  journalItalic: true,
  bibliographyHeading: 'References',
};

const SAFE_CUSTOM_CSL_STYLE_ID_RE = /^custom:[a-z0-9][a-z0-9._-]{0,63}$/;

export function isCustomCslStyleId(styleId: string): boolean {
  return typeof styleId === 'string' && SAFE_CUSTOM_CSL_STYLE_ID_RE.test(styleId.trim().toLowerCase());
}
