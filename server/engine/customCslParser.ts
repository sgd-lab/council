/**
 * Safe Offline CSL 1.0.2 XML Parser (Air-Gap ready, zero external XML entity execution).
 * Validates `<style>` root, blocks DOCTYPE / ENTITY / script injection, and extracts
 * normalized citation + bibliography formatting rules for `cslFormatter.ts`.
 */

import crypto from 'node:crypto';
import type {
  CustomCslCitationMode,
  CustomCslParsedRules,
} from '../../src/council/cslCustomRules';

export interface ParsedCustomCslUpload {
  id: string;
  title: string;
  shortTitle: string;
  category: string;
  citationMode: CustomCslCitationMode;
  rules: CustomCslParsedRules;
  contentHash: string;
  normalizedXml: string;
}

const MAX_CSL_BYTES = 512 * 1024; // 512 KB cap — typical Zotero CSL styles are 5–60 KB

function decodeXmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (full, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            if (
              Number.isFinite(code) &&
              code > 0 &&
              code <= 0x10ffff &&
              !(code >= 0xd800 && code <= 0xdfff)
            ) {
              return String.fromCodePoint(code);
            }
            return full;
          }
          if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            if (
              Number.isFinite(code) &&
              code > 0 &&
              code <= 0x10ffff &&
              !(code >= 0xd800 && code <= 0xdfff)
            ) {
              return String.fromCodePoint(code);
            }
            return full;
          }
          return full;
        }
      }
    },
  );
}

function makeStyleSlug(raw: string): string {
  const cleaned = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return cleaned || 'custom-journal-style';
}

function extractTagInner(xml: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = xml.match(re);
  if (!match) return null;
  return decodeXmlEntities(match[1]!.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
}

function extractAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = tag.match(re);
  if (!match) return null;
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

export function parseCustomCslXml(rawXml: string, filenameHint?: string): ParsedCustomCslUpload {
  if (typeof rawXml !== 'string' || !rawXml.trim()) {
    throw new Error('CSL file is empty.');
  }
  const byteLength = Buffer.byteLength(rawXml, 'utf8');
  if (byteLength > MAX_CSL_BYTES) {
    throw new Error('CSL file exceeds the 512 KB size limit.');
  }

  // Strict XML security checks: reject DOCTYPE / ENTITY (XXE) and embedded scripts
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(rawXml)) {
    throw new Error('CSL XML cannot contain DOCTYPE or ENTITY declarations.');
  }
  if (/<script\b/i.test(rawXml)) {
    throw new Error('CSL XML contains disallowed script elements.');
  }

  const styleTagMatch = rawXml.match(/<style\b([^>]*)>/i);
  if (!styleTagMatch) {
    throw new Error('Invalid CSL file: missing root <style> element.');
  }

  const styleAttrs = styleTagMatch[1] ?? '';
  const infoBlockMatch = rawXml.match(/<info\b[^>]*>([\s\S]*?)<\/info>/i);
  const infoBlock = infoBlockMatch ? infoBlockMatch[1]! : rawXml;

  const title =
    extractTagInner(infoBlock, 'title') ||
    (filenameHint ? filenameHint.replace(/\.csl$/i, '').replace(/[-_]+/g, ' ').trim() : '') ||
    'Custom Journal Style';

  const shortTitle =
    extractTagInner(infoBlock, 'title-short') ||
    (title.length <= 22 ? title : `${title.slice(0, 20).trim()}…`);

  // Detect citation-format category from <category citation-format="..."/>
  const categoryMatches = infoBlock.match(/<category\b[^>]*>/gi) ?? [];
  let cslFormatAttr = '';
  let categoryField = 'custom';
  for (const tag of categoryMatches) {
    const fmt = extractAttr(tag, 'citation-format');
    if (fmt) cslFormatAttr = fmt.toLowerCase();
    const field = extractAttr(tag, 'field');
    if (field) categoryField = field.toLowerCase();
  }

  const citationBlock = rawXml.match(/<citation\b([^>]*)>([\s\S]*?)<\/citation>/i);
  const citationAttrs = citationBlock?.[1] ?? '';
  const citationBody = citationBlock?.[2] ?? '';
  const bibBlock = rawXml.match(/<bibliography\b([^>]*)>([\s\S]*?)<\/bibliography>/i);
  const bibBody = bibBlock?.[2] ?? '';

  const citationLayoutTag = citationBody.match(/<layout\b[^>]*>/i)?.[0] ?? '';
  const isSuperscript = /vertical-align\s*=\s*["']sup["']/i.test(citationLayoutTag) ||
    /vertical-align\s*=\s*["']sup["']/i.test(citationBody);

  let citationMode: CustomCslCitationMode = 'author-date';
  if (isSuperscript) {
    citationMode = 'superscript';
  } else if (
    cslFormatAttr === 'numeric' ||
    /<text\b[^>]*variable\s*=\s*["']citation-number["']/i.test(citationBody)
  ) {
    citationMode = 'numeric';
  } else if (cslFormatAttr === 'author' || cslFormatAttr === 'note') {
    citationMode = 'author-page';
  }

  const layoutPrefix = extractAttr(citationLayoutTag, 'prefix');
  const layoutSuffix = extractAttr(citationLayoutTag, 'suffix');
  const layoutDelimiter = extractAttr(citationLayoutTag, 'delimiter');

  const inlinePrefix =
    layoutPrefix !== null
      ? layoutPrefix
      : citationMode === 'numeric'
        ? '['
        : citationMode === 'superscript'
          ? ''
          : '(';
  const inlineSuffix =
    layoutSuffix !== null
      ? layoutSuffix
      : citationMode === 'numeric'
        ? ']'
        : citationMode === 'superscript'
          ? ''
          : ')';
  const inlineDelimiter =
    layoutDelimiter !== null
      ? layoutDelimiter
      : citationMode === 'numeric' || citationMode === 'superscript'
        ? ', '
        : '; ';

  const groupDelimiterMatch = citationBody.match(/<group\b[^>]*delimiter\s*=\s*["']([^"']*)["']/i);
  const authorYearDelimiter =
    groupDelimiterMatch && groupDelimiterMatch[1] !== undefined
      ? decodeXmlEntities(groupDelimiterMatch[1])
      : cslFormatAttr === 'author-date' && /chicago/i.test(title)
        ? ' '
        : ', ';

  const etAlMinRaw = Number.parseInt(extractAttr(citationAttrs, 'et-al-min') ?? '3', 10);
  const etAlUseFirstRaw = Number.parseInt(extractAttr(citationAttrs, 'et-al-use-first') ?? '1', 10);
  const etAlMin = Number.isFinite(etAlMinRaw) && etAlMinRaw >= 2 && etAlMinRaw <= 20 ? etAlMinRaw : 3;
  const etAlUseFirst =
    Number.isFinite(etAlUseFirstRaw) && etAlUseFirstRaw >= 1 && etAlUseFirstRaw < etAlMin
      ? etAlUseFirstRaw
      : 1;

  const andText: '&' | 'and' = /\band\s*=\s*["']symbol["']/i.test(rawXml) ? '&' : 'and';

  const hasBibAlphaSort =
    /<sort\b[^>]*>[\s\S]*?(?:author|title|macro\s*=\s*["']author)/i.test(bibBody);
  const sortBibliography: 'alpha' | 'citation-order' =
    citationMode === 'numeric' || citationMode === 'superscript'
      ? hasBibAlphaSort
        ? 'alpha'
        : 'citation-order'
      : 'alpha';

  const hasQuotedTitle =
    /<text\b[^>]*variable\s*=\s*["']title["'][^>]*quotes\s*=\s*["']true["']/i.test(rawXml);
  const titleQuotes: 'double' | 'single' | 'none' = hasQuotedTitle
    ? /en-GB|harvard|oxford/i.test(`${styleAttrs} ${title}`)
      ? 'single'
      : 'double'
    : 'none';

  const journalItalic =
    /<text\b[^>]*variable\s*=\s*["']container-title["'][^>]*font-style\s*=\s*["']italic["']/i.test(
      rawXml,
    ) || !/<text\b[^>]*variable\s*=\s*["']container-title["'][^>]*font-style\s*=\s*["']normal["']/i.test(rawXml);

  const yearPosition: 'after-authors' | 'end' =
    citationMode === 'numeric' || citationMode === 'superscript' ? 'end' : 'after-authors';

  const bibliographyHeading: 'References' | 'Bibliography' | 'Works Cited' =
    /\bmla\b/i.test(title)
      ? 'Works Cited'
      : /\bchicago\b|\bturabian\b|\bhistory\b/i.test(title)
        ? 'Bibliography'
        : 'References';

  const normalizedXml = rawXml.trim();
  const contentHash = crypto.createHash('sha256').update(normalizedXml).digest('hex');
  const slug = makeStyleSlug(title);
  const id = `custom:${slug}-${contentHash.slice(0, 6)}`;

  return {
    id,
    title: title.slice(0, 120),
    shortTitle: shortTitle.slice(0, 32),
    category: categoryField.slice(0, 48),
    citationMode,
    rules: {
      citationMode,
      inlinePrefix,
      inlineSuffix,
      inlineDelimiter,
      authorYearDelimiter,
      andText,
      etAlMin,
      etAlUseFirst,
      sortBibliography,
      titleQuotes,
      yearPosition,
      journalItalic,
      bibliographyHeading,
    },
    contentHash,
    normalizedXml,
  };
}
