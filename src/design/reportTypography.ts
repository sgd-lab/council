export type ReportFontStyle = 'serif' | 'sans';
export type ReportTextScale = 'compact' | 'standard' | 'large';
export type ReportWidthMeasure = 'focused' | 'wide' | 'full';
export type ReportCalloutKind =
  | 'note'
  | 'important'
  | 'tip'
  | 'warning'
  | 'caution'
  | 'key-finding';

export const REPORT_TEXT_SCALE_CLASSES: Record<ReportTextScale, string> = {
  compact: 'text-[14.5px] leading-[1.62]',
  standard: 'text-[15.5px] leading-[1.68]',
  large: 'text-[17px] leading-[1.72]',
};

export const REPORT_MEASURE_CLASSES: Record<ReportWidthMeasure, string> = {
  focused: 'max-w-[72ch]',
  wide: 'max-w-[92ch]',
  full: 'max-w-none',
};

export const REPORT_CALLOUT_TITLES: Record<ReportCalloutKind, string> = {
  note: 'Note',
  important: 'Important',
  tip: 'Tip',
  warning: 'Warning',
  caution: 'Caution',
  'key-finding': 'Key Finding',
};

export function getReportProseClass(
  fontStyle: ReportFontStyle,
  textScale: ReportTextScale,
): string {
  const familyClass = fontStyle === 'sans' ? 'prose-sans font-sans' : 'font-editorial';
  return `council-prose ${familyClass} ${REPORT_TEXT_SCALE_CLASSES[textScale]}`;
}
