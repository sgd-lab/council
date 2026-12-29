import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { Popover, PopoverPopup, PopoverTrigger } from './popover';
import { cn } from '../../lib/utils';

export interface SelectOptionBadge {
  label: string;
  tone?: 'neutral' | 'accent' | 'done' | 'warn' | 'muted';
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Optional concise label shown inside compact triggers while the popup lists the full label. */
  shortLabel?: string;
  description?: string;
  meta?: string;
  icon?: ReactNode;
  group?: string;
  badges?: SelectOptionBadge[];
  keywords?: string;
  disabled?: boolean;
}

export interface OptionSelectProps<T extends string = string> {
  id?: string;
  testId?: string;
  ariaLabel: string;
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  prefix?: string;
  leadingIcon?: ReactNode;
  placeholder?: string;
  /** When true, uses `option.shortLabel` (if provided) inside the trigger button. */
  compactTriggerLabel?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  align?: 'left' | 'right';
  direction?: 'up' | 'down';
  size?: 'xs' | 'sm' | 'md';
  variant?: 'default' | 'subtle' | 'pill';
  minMenuWidth?: string;
  fullWidth?: boolean;
  className?: string;
  disabled?: boolean;
  headerSlot?: ReactNode;
  footerSlot?: ReactNode;
  emptyMessage?: string;
  onOpenChange?: (open: boolean) => void;
}

const BADGE_TONE_CLASSES: Record<NonNullable<SelectOptionBadge['tone']>, string> = {
  neutral: 'bg-recessed text-ink-secondary border-border',
  accent: 'bg-accent-tint text-accent border-accent/25',
  done: 'bg-done-tint text-signal-done border-done-border',
  warn: 'bg-warn-tint text-signal-warn border-warn-border',
  muted: 'bg-background text-muted-foreground border-border',
};

/**
 * Canonical Base UI Popover-backed select primitive supporting automatic smart flip
 * between drop-down and drop-up, optional search, grouping, badges, and keyboard
 * navigation without native OS `<select>` menus.
 */
export function OptionSelect<T extends string = string>({
  id,
  testId,
  ariaLabel,
  value,
  options,
  onChange,
  prefix,
  leadingIcon,
  placeholder = 'Select…',
  compactTriggerLabel = false,
  searchable,
  searchPlaceholder = 'Search options…',
  align = 'left',
  direction = 'down',
  size = 'sm',
  variant = 'default',
  minMenuWidth = 'w-64',
  fullWidth = false,
  className = '',
  disabled = false,
  headerSlot,
  footerSlot,
  emptyMessage = 'No matching options',
  onOpenChange,
}: OptionSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const showSearch = searchable ?? options.length >= 8;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const hay = `${opt.label} ${opt.shortLabel ?? ''} ${opt.description ?? ''} ${opt.meta ?? ''} ${opt.group ?? ''} ${opt.keywords ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ opt: SelectOption<T>; idx: number }>>();
    filtered.forEach((opt, idx) => {
      const key = opt.group ?? '';
      const bucket = map.get(key);
      if (bucket) bucket.push({ opt, idx });
      else map.set(key, [{ opt, idx }]);
    });
    return Array.from(map.entries());
  }, [filtered]);

  useEffect(() => {
    if (!open) return;
    const node = optionRefs.current[activeIndex];
    if (node) {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      onOpenChange?.(nextOpen);
      if (nextOpen) {
        setQuery('');
        const currentIdx = options.findIndex((o) => o.value === value);
        setActiveIndex(currentIdx >= 0 ? currentIdx : 0);
        if (showSearch) {
          requestAnimationFrame(() => searchInputRef.current?.focus());
        }
      }
    },
    [options, value, showSearch, onOpenChange],
  );

  const commitSelection = useCallback(
    (opt: SelectOption<T>) => {
      if (opt.disabled) return;
      onChange(opt.value);
      setOpen(false);
      onOpenChange?.(false);
    },
    [onChange, onOpenChange],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
        );
      } else if (e.key === 'Home') {
        e.preventDefault();
        setActiveIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setActiveIndex(filtered.length > 0 ? filtered.length - 1 : 0);
      } else if (e.key === 'Enter') {
        const target = filtered[activeIndex];
        if (target && !target.disabled) {
          e.preventDefault();
          commitSelection(target);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        onOpenChange?.(false);
      }
    },
    [activeIndex, commitSelection, filtered, onOpenChange],
  );

  const sizeClasses =
    size === 'xs'
      ? 'h-7 px-2.5 text-[11.5px] rounded-md gap-1.5'
      : size === 'md'
        ? 'h-9 sm:h-8 px-2.5 text-[13px] rounded-lg gap-1.5'
        : 'h-8 sm:h-7 px-2.5 text-xs rounded-md gap-1.5';

  const variantClasses =
    variant === 'pill'
      ? 'rounded-full border-hairline-strong bg-surface hover:bg-recessed'
      : variant === 'subtle'
        ? 'border-transparent bg-transparent hover:bg-recessed text-ink-secondary hover:text-ink'
        : 'surface-bevel border-hairline-strong bg-surface hover:bg-recessed/80 shadow-xs';

  const triggerText = selectedOption
    ? compactTriggerLabel
      ? (selectedOption.shortLabel ?? selectedOption.label)
      : selectedOption.label
    : placeholder;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        id={id}
        data-testid={testId}
        data-slot="option-select-trigger"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={selectedOption ? selectedOption.label : placeholder}
        className={cn(
          'relative inline-flex min-w-0 cursor-pointer items-center justify-between border font-medium text-ink select-none whitespace-nowrap outline-none transition-[background-color,border-color,color,transform] duration-120 active:scale-[0.985] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-50 pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11',
          open && 'border-accent/45 bg-recessed/70',
          sizeClasses,
          variantClasses,
          fullWidth ? 'w-full' : 'max-w-full',
          className,
        )}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          {leadingIcon && <span className="shrink-0 inline-flex items-center">{leadingIcon}</span>}
          {!leadingIcon && selectedOption?.icon && (
            <span className="shrink-0 inline-flex items-center">{selectedOption.icon}</span>
          )}
          {prefix && <span className="text-ink-muted font-normal shrink-0">{prefix}</span>}
          <span className={cn('truncate', !selectedOption && 'text-ink-muted font-normal')}>
            {triggerText}
          </span>
        </span>
        <ChevronDown
          className={cn(
            'size-3.5 text-ink-muted shrink-0 transition-transform duration-150',
            open && 'rotate-180 text-ink',
          )}
          aria-hidden="true"
        />
      </PopoverTrigger>

      <PopoverPopup
        data-option-select-popup="true"
        side={direction === 'up' ? 'top' : 'bottom'}
        align={align === 'right' ? 'end' : 'start'}
        sideOffset={6}
        onKeyDown={handleKeyDown}
        className={cn('p-0 overflow-hidden', minMenuWidth, 'max-w-[calc(100vw-24px)]')}
      >
        {(showSearch || headerSlot) && (
          <div className="p-2 border-b border-hairline space-y-1.5 bg-desk/60">
            {showSearch && (
              <div className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-2 size-3.5 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="h-7 w-full rounded-md border border-hairline bg-surface pl-7 pr-6 text-xs text-ink placeholder:text-ink-muted/70 outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery('');
                      setActiveIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-1.5 inline-flex size-4 items-center justify-center rounded text-ink-muted hover:text-ink"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {headerSlot}
          </div>
        )}

        <div
          role="listbox"
          aria-label={ariaLabel}
          className="max-h-80 overflow-y-auto p-1 space-y-0.5"
        >
          {filtered.length === 0 ? (
            <div className="px-3 py-5 text-center text-xs text-ink-muted">
              {emptyMessage}
            </div>
          ) : (
            grouped.map(([groupLabel, items], groupIdx) => (
              <div
                key={groupLabel || '__ungrouped'}
                className={cn(
                  'space-y-0.5',
                  groupIdx > 0 && 'mt-1 pt-1 border-t border-hairline/75',
                )}
              >
                {groupLabel && (
                  <div className="px-2 pt-1 pb-0.5 text-[10.5px] font-medium text-ink-muted select-none">
                    {groupLabel}
                  </div>
                )}
                {items.map(({ opt, idx }) => {
                  const selected = opt.value === value;
                  const highlighted = idx === activeIndex;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        optionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-option-value={opt.value}
                      disabled={opt.disabled}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => commitSelection(opt)}
                      className={cn(
                        'flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs outline-none transition-colors disabled:pointer-events-none disabled:opacity-45',
                        selected
                          ? 'bg-accent-tint/50 text-ink font-medium'
                          : highlighted
                            ? 'bg-recessed text-ink'
                            : 'text-ink-secondary hover:bg-recessed hover:text-ink',
                      )}
                    >
                      {opt.icon && (
                        <span className="mt-0.5 shrink-0 inline-flex items-center">{opt.icon}</span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate leading-snug">{opt.label}</span>
                          {opt.badges && opt.badges.length > 0 && (
                            <span className="inline-flex items-center gap-1 shrink-0">
                              {opt.badges.map((b, bi) => (
                                <span
                                  key={`${b.label}-${bi}`}
                                  className={cn(
                                    'rounded px-1 py-0.5 text-[10px] font-medium leading-none border',
                                    BADGE_TONE_CLASSES[b.tone ?? 'muted'],
                                  )}
                                >
                                  {b.label}
                                </span>
                              ))}
                            </span>
                          )}
                        </span>
                        {opt.description && (
                          <span className="block truncate text-[11px] font-normal text-ink-muted mt-0.5">
                            {opt.description}
                          </span>
                        )}
                      </span>
                      {opt.meta && (
                        <span className="shrink-0 font-mono text-[10px] text-ink-muted tabular-nums mt-0.5">
                          {opt.meta}
                        </span>
                      )}
                      <span className="shrink-0 w-3.5 flex items-center justify-center mt-0.5 text-accent">
                        {selected && <Check className="size-3.5" aria-hidden="true" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {footerSlot && (
          <div className="border-t border-hairline bg-desk/50 p-1">{footerSlot}</div>
        )}
      </PopoverPopup>
    </Popover>
  );
}
