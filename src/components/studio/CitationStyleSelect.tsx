import { useMemo } from 'react';
import { Plus } from 'lucide-react';
import type { CslStyleId } from '../../council/types';
import { getAllCslStyles } from '../../council/cslFormatter';
import { buildCitationStyleOptions } from '../../council/citationStyleOptions';
import { OptionSelect } from '../ui';

export interface CitationStyleSelectProps {
  id?: string;
  testId?: string;
  ariaLabel?: string;
  value: CslStyleId;
  onChange: (style: CslStyleId) => void;
  cslStylesVersion?: number;
  onOpenCustomCslStyles?: () => void;
  customCslButtonTestId?: string;
  compactTriggerLabel?: boolean;
  align?: 'left' | 'right';
  direction?: 'up' | 'down';
  size?: 'xs' | 'sm' | 'md';
  fullWidth?: boolean;
  minMenuWidth?: string;
  className?: string;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Custom Popover-backed citation style selector used across Download, References,
 * and Whole Thesis export surfaces. Automatically flips between drop-down and
 * drop-up, previews inline citation formatting, and provides direct access to
 * custom journal `.csl` styles.
 */
export function CitationStyleSelect({
  id,
  testId = 'csl-style-selector',
  ariaLabel = 'Citation style',
  value,
  onChange,
  cslStylesVersion = 0,
  onOpenCustomCslStyles,
  customCslButtonTestId = 'open-custom-csl-btn',
  compactTriggerLabel = false,
  align = 'right',
  direction = 'down',
  size = 'xs',
  fullWidth = false,
  minMenuWidth = 'w-[296px]',
  className = '',
  disabled = false,
  onOpenChange,
}: CitationStyleSelectProps) {
  const options = useMemo(() => {
    void cslStylesVersion;
    return buildCitationStyleOptions(getAllCslStyles(), value);
  }, [cslStylesVersion, value]);

  const footerSlot = onOpenCustomCslStyles ? (
    <button
      type="button"
      data-testid={customCslButtonTestId}
      onClick={onOpenCustomCslStyles}
      className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11.5px] font-medium text-ink-secondary hover:bg-recessed hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
    >
      <Plus className="size-3.5 text-accent shrink-0" aria-hidden="true" />
      <span className="truncate">Add custom journal .csl style…</span>
    </button>
  ) : undefined;

  return (
    <OptionSelect<CslStyleId>
      id={id}
      testId={testId}
      ariaLabel={ariaLabel}
      value={value}
      options={options}
      onChange={onChange}
      compactTriggerLabel={compactTriggerLabel}
      searchable={options.length > 9}
      searchPlaceholder="Search citation styles…"
      align={align}
      direction={direction}
      size={size}
      fullWidth={fullWidth}
      minMenuWidth={minMenuWidth}
      className={className}
      disabled={disabled}
      footerSlot={footerSlot}
      emptyMessage="No matching citation styles"
      onOpenChange={onOpenChange}
    />
  );
}
