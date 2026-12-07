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
import { Check, ChevronDown, Search } from 'lucide-react';
import { COUNCIL_MOTION } from '../design/motion';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  meta?: string;
  icon?: ReactNode;
}

interface CustomSelectProps<T extends string = string> {
  id?: string;
  ariaLabel: string;
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  prefix?: string;
  leadingIcon?: ReactNode;
  searchable?: boolean;
  searchPlaceholder?: string;
  align?: 'left' | 'right';
  direction?: 'up' | 'down';
  size?: 'xs' | 'sm' | 'md';
  minMenuWidth?: string;
  fullWidth?: boolean;
  className?: string;
  disabled?: boolean;
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth: number;
  resolvedDirection: 'up' | 'down';
}

export function CustomSelect<T extends string = string>({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  prefix,
  leadingIcon,
  searchable = false,
  searchPlaceholder = 'Filter options…',
  align = 'left',
  direction = 'down',
  size = 'sm',
  minMenuWidth = 'w-60',
  fullWidth = false,
  className = '',
  disabled = false,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selected = options.find((o) => o.value === value) ?? options[0];

  const filteredOptions = useMemo(() => {
    if (!searchable || !query.trim()) return options;
    const q = query.trim().toLowerCase();
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.description && opt.description.toLowerCase().includes(q)) ||
        (opt.meta && opt.meta.toLowerCase().includes(q)) ||
        opt.value.toLowerCase().includes(q),
    );
  }, [options, searchable, query]);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    const margin = 10;

    const measuredMenuHeight = menuRef.current?.offsetHeight ?? Math.min(288, options.length * 40 + (searchable ? 46 : 16));
    const measuredMenuWidth = menuRef.current?.offsetWidth ?? Math.max(rect.width, 220);

    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;

    let resolvedDirection: 'up' | 'down' = direction;
    if (direction === 'down' && spaceBelow < measuredMenuHeight && spaceAbove > spaceBelow) {
      resolvedDirection = 'up';
    } else if (direction === 'up' && spaceAbove < measuredMenuHeight && spaceBelow > spaceAbove) {
      resolvedDirection = 'down';
    }

    let resolvedAlign: 'left' | 'right' = align;
    if (align === 'left' && rect.left + measuredMenuWidth > vw - margin && rect.right - measuredMenuWidth >= margin) {
      resolvedAlign = 'right';
    } else if (align === 'right' && rect.right - measuredMenuWidth < margin && rect.left + measuredMenuWidth <= vw - margin) {
      resolvedAlign = 'left';
    }

    const next: MenuCoords = {
      minWidth: Math.max(rect.width, 140),
      resolvedDirection,
    };

    if (resolvedDirection === 'up') {
      next.bottom = Math.max(margin, vh - rect.top + gap);
    } else {
      next.top = Math.min(vh - margin, rect.bottom + gap);
    }

    if (resolvedAlign === 'right') {
      next.right = Math.max(margin, vw - rect.right);
    } else {
      next.left = Math.max(margin, Math.min(rect.left, vw - margin - Math.min(measuredMenuWidth, vw - margin * 2)));
    }

    setCoords(next);
  }, [align, direction, options.length, searchable]);

  // Reset search & active index when opening
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const selIdx = options.findIndex((o) => o.value === value);
    setActiveIndex(selIdx >= 0 ? selIdx : 0);
  }, [open, options, value]);

  // Clamp activeIndex when filtered list shrinks
  useEffect(() => {
    if (filteredOptions.length === 0) {
      setActiveIndex(-1);
    } else if (activeIndex < 0 || activeIndex >= filteredOptions.length) {
      setActiveIndex(0);
    }
  }, [filteredOptions.length, activeIndex]);

  // Compute portal position on open, resize, scroll
  useLayoutEffect(() => {
    if (!open) return;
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
  }, [open, updatePosition, filteredOptions.length]);

  // Focus search input if searchable
  useEffect(() => {
    if (open && searchable) {
      const t = setTimeout(() => searchInputRef.current?.focus(), 20);
      return () => clearTimeout(t);
    }
  }, [open, searchable]);

  // Auto-scroll active item into view
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = optionRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  // Outside click & Escape handler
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

    const len = filteredOptions.length;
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
        selectOption(filteredOptions[activeIndex]);
      }
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const sizeClasses =
    size === 'xs'
      ? 'px-2 py-0.5 text-[11px] rounded-md gap-1.5'
      : size === 'sm'
        ? 'px-2.5 py-1.5 text-[12px] rounded-lg gap-2'
        : 'px-3 py-2 text-[13px] rounded-lg gap-2';

  const chevronClasses = size === 'xs' ? 'w-3 h-3' : 'w-3.5 h-3.5';

  const resolvedDir = coords?.resolvedDirection ?? direction;

  const menuPortal =
    typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            {open && coords && (
              <motion.div
                ref={menuRef}
                role="listbox"
                aria-label={ariaLabel}
                data-custom-select="true"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={handleKeyDown}
                initial={{ opacity: 0, y: resolvedDir === 'up' ? 6 : -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: resolvedDir === 'up' ? 4 : -4, scale: 0.98 }}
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
                className={`${minMenuWidth} max-w-[calc(100vw-20px)] popover-surface rounded-xl p-1.5 flex flex-col`}
              >
                {searchable && (
                  <div className="relative px-1 pb-1.5 mb-1 border-b border-hairline">
                    <Search
                      className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder={searchPlaceholder}
                      className="w-full pl-7 pr-2 py-1 text-[12px] rounded-lg bg-desk border border-hairline text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent"
                    />
                  </div>
                )}

                <div className="max-h-72 overflow-y-auto space-y-0.5">
                  {filteredOptions.length === 0 ? (
                    <div className="px-2.5 py-2 text-[12px] text-ink-muted text-center">
                      No matching options
                    </div>
                  ) : (
                    filteredOptions.map((opt, idx) => {
                      const isSelected = opt.value === value;
                      const isActive = idx === activeIndex;
                      return (
                        <button
                          key={opt.value}
                          ref={(el) => {
                            optionRefs.current[idx] = el;
                          }}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectOption(opt);
                          }}
                          className={`w-full flex items-start justify-between gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                            isSelected
                              ? 'bg-recessed text-ink'
                              : isActive
                                ? 'bg-desk text-ink'
                                : 'text-ink-secondary hover:bg-desk hover:text-ink'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              {opt.icon && (
                                <span className="shrink-0 text-ink-muted flex items-center">
                                  {opt.icon}
                                </span>
                              )}
                              <span className="text-[12.5px] font-medium truncate">
                                {opt.label}
                              </span>
                              {opt.meta && (
                                <span className="text-[11px] font-mono text-ink-muted shrink-0">
                                  {opt.meta}
                                </span>
                              )}
                            </div>
                            {opt.description && (
                              <p className="text-[11.5px] text-ink-muted mt-0.5 line-clamp-1">
                                {opt.description}
                              </p>
                            )}
                          </div>
                          {isSelected && (
                            <Check
                              className="w-3.5 h-3.5 text-ink shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </motion.div>
            )}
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
        } ${sizeClasses} ${
          open
            ? 'border-ink/35 bg-paper text-ink shadow-xs'
            : 'border-hairline bg-desk hover:bg-paper hover:border-hairline-strong text-ink'
        }`}
      >
        <span
          className={`truncate flex items-center gap-1.5 ${
            fullWidth ? 'flex-1 min-w-0' : 'max-w-[190px] sm:max-w-[230px]'
          }`}
        >
          {(leadingIcon ?? selected?.icon) && (
            <span className="shrink-0 text-ink-muted flex items-center" aria-hidden="true">
              {leadingIcon ?? selected?.icon}
            </span>
          )}
          {prefix && <span className="text-ink-muted font-normal">{prefix}</span>}
          <span className="font-medium truncate">{selected?.label ?? value}</span>
        </span>
        <ChevronDown
          className={`${chevronClasses} text-ink-muted shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-ink' : 'group-hover:text-ink'
          }`}
          aria-hidden="true"
        />
      </button>

      {menuPortal}
    </div>
  );
}
