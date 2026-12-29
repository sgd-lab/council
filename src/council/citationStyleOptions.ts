import type { CslStyleMeta } from './cslFormatter';
import type { CslStyleId } from './types';

export interface CitationStyleOptionItem {
  value: CslStyleId;
  label: string;
  shortLabel: string;
  description: string;
  meta: string;
  group?: string;
  keywords: string;
}

const BUILTIN_CITATION_PREVIEW: Record<string, { meta: string; hint: string }> = {
  apa: { meta: '(Smith, 2026)', hint: 'Author-date · alphabetical list' },
  ieee: { meta: '[1]', hint: 'Bracketed numbers · citation order' },
  nature: { meta: '¹', hint: 'Superscript numbers · citation order' },
  chicago: { meta: '(Smith 2026)', hint: 'Author-date · full author names' },
  mla: { meta: '(Smith)', hint: 'Author-page · Works Cited list' },
  vancouver: { meta: '(1)', hint: 'Parenthetical numbers · biomedical' },
  harvard: { meta: '(Smith, 2026)', hint: 'Author-date · single-quoted titles' },
};

function modePreviewMeta(mode: CslStyleMeta['citationMode']): string {
  switch (mode) {
    case 'numeric':
      return '[1]';
    case 'superscript':
      return '¹';
    case 'author-page':
      return '(Smith)';
    default:
      return '(Smith, 2026)';
  }
}

/**
 * Pure mapper converting registered built-in and custom CSL styles into
 * structured OptionSelect items with inline-citation hints and conditional grouping.
 */
export function buildCitationStyleOptions(
  styles: readonly CslStyleMeta[],
  selectedValue?: CslStyleId,
): CitationStyleOptionItem[] {
  const hasCustom = styles.some((style) => Boolean(style.isCustom));

  const items: CitationStyleOptionItem[] = styles.map((style) => {
    const builtin = BUILTIN_CITATION_PREVIEW[style.id];
    const meta = builtin?.meta ?? modePreviewMeta(style.citationMode);
    const description = builtin?.hint ?? style.description;
    return {
      value: style.id,
      label: style.label,
      shortLabel: style.shortLabel || style.label,
      description,
      meta,
      group: hasCustom ? (style.isCustom ? 'Custom journal styles' : 'Built-in styles') : undefined,
      keywords: [style.id, style.label, style.shortLabel, style.citationMode, style.category ?? '']
        .filter(Boolean)
        .join(' '),
    };
  });

  if (selectedValue && !items.some((item) => item.value === selectedValue)) {
    const fallbackLabel = selectedValue.replace(/^custom:/, '').toUpperCase();
    items.push({
      value: selectedValue,
      label: fallbackLabel,
      shortLabel: fallbackLabel,
      description: 'Custom citation style',
      meta: '.csl',
      group: hasCustom ? 'Custom journal styles' : undefined,
      keywords: `${selectedValue} ${fallbackLabel} custom`,
    });
  }

  return items;
}
