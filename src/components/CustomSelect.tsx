import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { COUNCIL_MOTION } from '../design/motion';

export interface SelectOptionBadge {
  label: string;
  tone?: 'neutral' | 'accent' | 'done' | 'warn' | 'muted';
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  meta?: string;
  icon?: ReactNode;
  group?: string;
  badges?: SelectOptionBadge[];
  keywords?: string;
  disabled?: boolean;
}

export interface CustomSelectProps<T extends string = string> {
  id?: string;
  testId?: string;
  ariaLabel: string;
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  prefix?: string;
  leadingIcon?: ReactNode;
  placeholder?: string;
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
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth: number;
  maxHeight: number;
  resolvedDirection: 'up' | 'down';
}

const BADGE_TONE_CLASSES: Record<NonNullable<SelectOptionBadge['tone']>, string> = {
  neutral: 'bg-recessed text-ink-secondary border-hairline',
  accent: 'bg-accent-tint text-accent border-accent/25',
  done: 'bg-done-tint text-signal-done border-done-border/80',
  warn: 'bg-warn-tint text-signal-warn border-warn-border/80',
  muted: 'bg-desk text-ink-muted border-hairline/80',
};

function useIsCompactViewport(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setCompact(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return compact;
}

export function CustomSelect<T extends string = string>({
  id,
  testId,
  ariaLabel,
  value,
  options,
  onChange,
  prefix,
  leadingIcon,
  placeholder,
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
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const isMobileSheet = useIsCompactViewport();

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const effectiveSearchable = searchable ?? options.length >= 8;
  const selected = options.find((o) => o.value === value);
  const displayLabel = selected?.label ?? (value || placeholder || 'Select…');

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!effectiveSearchable || !q) return options;
    return options.filter((opt) => {
      if (opt.label.toLowerCase().includes(q)) return true;
      if (opt.value.toLowerCase().includes(q)) return true;
      if (opt.description && opt.description.toLowerCase().includes(q)) return true;
      if (opt.meta && opt.meta.toLowerCase().includes(q)) return true;
      if (opt.group && opt.group.toLowerCase().includes(q)) return true;
      if (opt.keywords && opt.keywords.toLowerCase().includes(q)) return true;
      if (opt.badges?.some((b) => b.label.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [options, effectiveSearchable, query]);

  // Preserve order while grouping consecutive or matching group headers cleanly
  const groupedSections = useMemo(() => {
    const hasGroups = filteredOptions.some((o) => Boolean(o.group));
    if (!hasGroups) {
      return [
        {
          group: null as string | null,
          items: filteredOptions.map((opt, flatIndex) => ({ opt, flatIndex })),
        },
      ];
    }
    const order: string[] = [];
    const byGroup = new Map<string, Array<{ opt: SelectOption<T>; flatIndex: number }>>();
    const orderedFlat: Array<SelectOption<T>> = [];

    for (const opt of filteredOptions) {
      const key = opt.group || 'Other';
      if (!byGroup.has(key)) {
        order.push(key);
        byGroup.set(key, []);
      }
      byGroup.get(key)!.push({ opt, flatIndex: 0 });
    }

    let cursor = 0;
    const sections = order.map((g) => {
      const items = byGroup.get(g)!.map((entry) => {
        orderedFlat.push(entry.opt);
        return { opt: entry.opt, flatIndex: cursor++ };
      });
      return { group: g as string | null, items };
    });

    return { sections, orderedFlat };
  }, [filteredOptions]);

  const flatRenderOptions = useMemo(() => {
    if (Array.isArray(groupedSections)) return filteredOptions;
    return groupedSections.orderedFlat;
  }, [groupedSections, filteredOptions]);

  const sections = useMemo(() => {
    if (Array.isArray(groupedSections)) return groupedSections;
    return groupedSections.sections;
  }, [groupedSections]);

  const updatePosition = useCallback(() => {
    if (isMobileSheet) return;
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    const margin = 12;

    const estimatedH = Math.min(
      380,
      flatRenderOptions.length * 44 + (effectiveSearchable ? 52 : 0) + (headerSlot ? 40 : 0) + (footerSlot ? 38 : 0) + 18,
    );
    const measuredMenuHeight = menuRef.current?.offsetHeight ?? estimatedH;
    const measuredMenuWidth = menuRef.current?.offsetWidth ?? Math.max(rect.width, 256);

    const spaceBelow = vh - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;

    let resolvedDirection: 'up' | 'down' = direction;
    if (direction === 'down' && spaceBelow < Math.min(measuredMenuHeight, 260) && spaceAbove > spaceBelow) {
      resolvedDirection = 'up';
    } else if (direction === 'up' && spaceAbove < Math.min(measuredMenuHeight, 260) && spaceBelow > spaceAbove) {
      resolvedDirection = 'down';
    }

    const availableVertical = resolvedDirection === 'up' ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(180, Math.min(420, availableVertical));

    let resolvedAlign: 'left' | 'right' = align;
    if (
      align === 'left' &&
      rect.left + measuredMenuWidth > vw - margin &&
      rect.right - measuredMenuWidth >= margin
    ) {
      resolvedAlign = 'right';
    } else if (
      align === 'right' &&
      rect.right - measuredMenuWidth < margin &&
      rect.left + measuredMenuWidth <= vw - margin
    ) {
      resolvedAlign = 'left';
    }

    const next: MenuCoords = {
      minWidth: Math.min(vw - margin * 2, Math.max(rect.width, 180)),
      maxHeight,
      resolvedDirection,
    };

    if (resolvedDirection === 'up') {
      next.bottom = Math.max(margin, vh - rect.top + gap);
    } else {
      next.top = Math.min(vh - margin - 120, rect.bottom + gap);
    }

    if (resolvedAlign === 'right') {
      next.right = Math.max(margin, vw - rect.right);
    } else {
      next.left = Math.max(
        margin,
        Math.min(rect.left, vw - margin - Math.min(measuredMenuWidth, vw - margin * 2)),
      );
    }

    setCoords(next);
  }, [isMobileSheet, align, direction, flatRenderOptions.length, effectiveSearchable, headerSlot, footerSlot]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const selIdx = flatRenderOptions.findIndex((o) => o.value === value);
    setActiveIndex(selIdx >= 0 ? selIdx : 0);
  }, [open, value]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (flatRenderOptions.length === 0) {
      setActiveIndex(-1);
    } else if (activeIndex < 0 || activeIndex >= flatRenderOptions.length) {
      setActiveIndex(0);
    }
  }, [flatRenderOptions.length, activeIndex]);

  useLayoutEffect(() => {
    if (!open || isMobileSheet) return;
    updatePosition();
    const raf = requestAnimationFrame(() => updatePosition());
    const handleScrollOrResize = () => updatePosition();
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open, isMobileSheet, updatePosition, flatRenderOptions.length]);

  useEffect(() => {
    if (open && effectiveSearchable && !isMobileSheet) {
      const t = window.setTimeout(() => searchInputRef.current?.focus(), 25);
      return () => window.clearTimeout(t);
    }
  }, [open, effectiveSearchable, isMobileSheet]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = optionRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [open]);

  const selectOption = useCallback(
    (opt: SelectOption<T>) => {
      if (opt.disabled) return;
      onChange(opt.value);
      setOpen(false);
      triggerRef.current?.focus();
    },
    [onChange],
  );

  const handleKeyDown = (e: ReactKeyboardEvent) => {
    if (disabled) return;

    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }

    const len = flatRenderOptions.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (len > 0) setActiveIndex((prev) => (prev + 1) % len);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (len > 0) setActiveIndex((prev) => (prev - 1 + len) % len);
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (len > 0) setActiveIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (len > 0) setActiveIndex(len - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (len > 0 && activeIndex >= 0 && activeIndex < len) {
        selectOption(flatRenderOptions[activeIndex]!);
      }
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const sizeClasses =
    size === 'xs'
      ? 'h-6.5 px-2 text-[11px] rounded-lg gap-1.5'
      : size === 'sm'
        ? 'h-8 px-2.5 text-[12px] rounded-xl gap-2'
        : 'h-9 px-3 text-[13px] rounded-xl gap-2';

  const variantClasses =
    variant === 'pill'
      ? open
        ? 'border-accent/50 bg-paper text-ink shadow-xs ring-2 ring-accent/12 rounded-full'
        : 'border-hairline bg-desk/90 hover:bg-paper hover:border-hairline-strong text-ink rounded-full'
      : variant === 'subtle'
        ? open
          ? 'border-accent/45 bg-paper text-ink shadow-xs ring-2 ring-accent/12'
          : 'border-transparent bg-desk/75 hover:bg-recessed/80 hover:border-hairline text-ink'
        : open
          ? 'border-accent/50 bg-paper text-ink shadow-xs ring-2 ring-accent/12'
          : 'border-hairline bg-desk/85 hover:bg-paper hover:border-hairline-strong text-ink';

  const chevronClasses = size === 'xs' ? 'w-3 h-3' : 'w-3.5 h-3.5';
  const resolvedDir = coords?.resolvedDirection ?? direction;

  const listBody = (
    <>
      {effectiveSearchable && (
        <div className="shrink-0 px-2 pt-2 pb-1.5 border-b border-hairline/80">
          <div className="relative flex items-center">
            <Search
              className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="w-full h-8 pl-8 pr-7 rounded-lg bg-desk/90 border border-hairline text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent focus:bg-paper transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="absolute right-1.5 size-5 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {headerSlot && (
        <div className="shrink-0 border-b border-hairline/80 px-2 py-1.5">{headerSlot}</div>
      )}

      <div
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-1.5 space-y-1"
        style={!isMobileSheet && coords ? { maxHeight: Math.max(140, coords.maxHeight - 88) } : undefined}
      >
        {flatRenderOptions.length === 0 ? (
          <div className="px-3 py-6 text-[12px] text-ink-muted text-center">{emptyMessage}</div>
        ) : (
          sections.map((section, sIdx) => (
            <div key={section.group ?? `sec-${sIdx}`} className="space-y-0.5">
              {section.group && (
                <div
                  className={cnGroupHeader(sIdx > 0)}
                >
                  <span className="truncate">{section.group}</span>
                  <span className="font-mono text-[9.5px] tabular-nums opacity-70">
                    {section.items.length}
                  </span>
                </div>
              )}
              {section.items.map(({ opt, flatIndex }) => {
                const isSelected = opt.value === value;
                const isActive = flatIndex === activeIndex;
                return (
                  <button
                    key={opt.value}
                    ref={(el) => {
                      optionRefs.current[flatIndex] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={(e) => {
                      e.stopPropagation();
                      selectOption(opt);
                    }}
                    className={`group/opt relative w-full flex items-center justify-between gap-2.5 px-2.5 py-2 sm:py-1.5 rounded-xl text-left transition-all duration-100 disabled:opacity-45 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-accent-tint/70 text-ink ring-1 ring-inset ring-accent/25'
                        : isActive
                          ? 'bg-desk text-ink'
                          : 'text-ink-secondary hover:bg-desk/85 hover:text-ink'
                    }`}
                  >
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0.5 top-2 bottom-2 w-[2.5px] rounded-full bg-accent"
                      />
                    )}
                    <div className="min-w-0 flex-1 flex items-start gap-2.5">
                      {opt.icon && (
                        <span className="shrink-0 mt-0.5 flex items-center text-ink-muted">
                          {opt.icon}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`text-[12.5px] leading-snug truncate ${
                              isSelected ? 'font-semibold text-ink' : 'font-medium'
                            }`}
                          >
                            {opt.label}
                          </span>
                          {opt.badges && opt.badges.length > 0 && (
                            <span className="inline-flex items-center gap-1 flex-wrap">
                              {opt.badges.map((b, bIdx) => (
                                <span
                                  key={`${b.label}-${bIdx}`}
                                  className={`inline-flex items-center px-1.5 py-[1px] rounded-md border font-mono text-[9.5px] leading-tight whitespace-nowrap ${
                                    BADGE_TONE_CLASSES[b.tone ?? 'neutral']
                                  }`}
                                >
                                  {b.label}
                                </span>
                              ))}
                            </span>
                          )}
                          {opt.meta && (
                            <span className="text-[10.5px] font-mono text-ink-faint shrink-0 ml-auto">
                              {opt.meta}
                            </span>
                          )}
                        </div>
                        {opt.description && (
                          <p className="text-[11px] text-ink-muted mt-0.5 line-clamp-1 leading-snug">
                            {opt.description}
                          </p>
                        )}
                      </div>
                    </div>
                    <span
                      className={`size-4 rounded-full inline-flex items-center justify-center shrink-0 transition-opacity ${
                        isSelected ? 'bg-accent text-paper opacity-100' : 'opacity-0'
                      }`}
                      aria-hidden="true"
                    >
                      <Check className="size-2.5 stroke-[2.75]" />
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      {footerSlot && (
        <div
          onClick={() => setOpen(false)}
          className="shrink-0 border-t border-hairline/80 bg-desk/50 px-2.5 py-2"
        >
          {footerSlot}
        </div>
      )}
    </>
  );

  const menuPortal =
    typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            {open && isMobileSheet ? (
              <motion.div
                key="mobile-select-sheet"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                }}
                className="fixed inset-0 z-[9999] bg-[var(--c-backdrop)] backdrop-blur-[2px] flex items-end justify-center"
              >
                <motion.div
                  ref={menuRef}
                  role="listbox"
                  aria-label={ariaLabel}
                  data-custom-select="true"
                  data-mobile-sheet="true"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={handleKeyDown}
                  initial={{ y: '100%' }}
                  animate={{ y: 0 }}
                  exit={{ y: '100%' }}
                  transition={COUNCIL_MOTION.springSnappy}
                  className="w-full max-h-[82dvh] rounded-t-2xl border-t border-hairline-strong bg-elevated shadow-[var(--shadow-popover)] flex flex-col overflow-hidden safe-area-bottom"
                >
                  <div className="shrink-0 flex flex-col items-center pt-2 pb-1.5 px-4 border-b border-hairline/80">
                    <span className="w-9 h-1 rounded-full bg-hairline-strong mb-2" aria-hidden="true" />
                    <div className="w-full flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-ink truncate">{ariaLabel}</span>
                      <button
                        type="button"
                        onClick={() => setOpen(false)}
                        aria-label={`Close ${ariaLabel}`}
                        className="size-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-desk"
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {listBody}
                </motion.div>
              </motion.div>
            ) : open && coords ? (
              <motion.div
                key="desktop-select-popover"
                ref={menuRef}
                role="listbox"
                aria-label={ariaLabel}
                data-custom-select="true"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={handleKeyDown}
                initial={{ opacity: 0, y: resolvedDir === 'up' ? 6 : -6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: resolvedDir === 'up' ? 4 : -4, scale: 0.985 }}
                transition={{
                  duration: COUNCIL_MOTION.durations.arrive,
                  ease: COUNCIL_MOTION.curves.arrive,
                }}
                style={{
                  position: 'fixed',
                  top: coords.top,
                  bottom: coords.bottom,
                  left: coords.left,
                  right: coords.right,
                  minWidth: coords.minWidth,
                  zIndex: 9999,
                }}
                className={`${minMenuWidth} max-w-[calc(100vw-24px)] popover-surface rounded-2xl overflow-hidden flex flex-col`}
              >
                {listBody}
              </motion.div>
            ) : null}
          </AnimatePresence>,
          document.body,
        )
      : null;

  return (
    <div
      ref={rootRef}
      data-custom-select="true"
      className={`relative ${fullWidth ? 'block w-full' : 'inline-block'} ${className}`}
    >
      <button
        ref={triggerRef}
        id={id}
        data-testid={testId}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={handleKeyDown}
        className={`group inline-flex items-center justify-between border text-left transition-all duration-150 disabled:opacity-50 whitespace-nowrap ${
          fullWidth ? 'w-full' : ''
        } ${sizeClasses} ${variantClasses}`}
      >
        <span
          className={`truncate flex items-center gap-1.5 ${
            fullWidth ? 'flex-1 min-w-0' : 'max-w-[170px] sm:max-w-[230px]'
          }`}
        >
          {(leadingIcon ?? selected?.icon) && (
            <span className="shrink-0 text-ink-muted flex items-center" aria-hidden="true">
              {leadingIcon ?? selected?.icon}
            </span>
          )}
          {prefix && <span className="text-ink-muted font-normal">{prefix}</span>}
          <span className="font-medium truncate">{displayLabel}</span>
        </span>
        <ChevronDown
          className={`${chevronClasses} text-ink-muted shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-accent' : 'group-hover:text-ink'
          }`}
          aria-hidden="true"
        />
      </button>

      {menuPortal}
    </div>
  );
}

function cnGroupHeader(withTopMargin: boolean): string {
  return `sticky top-0 z-10 px-2.5 py-1 flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-[0.07em] text-ink-faint bg-elevated/95 backdrop-blur-xs select-none ${
    withTopMargin ? 'mt-1.5 pt-2 border-t border-hairline/60' : ''
  }`;
}
