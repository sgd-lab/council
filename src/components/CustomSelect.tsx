import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown } from 'lucide-react';
import { COUNCIL_MOTION } from '../design/motion';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  meta?: string;
}

interface CustomSelectProps<T extends string = string> {
  id?: string;
  ariaLabel: string;
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  prefix?: string;
  align?: 'left' | 'right';
  direction?: 'up' | 'down';
  size?: 'sm' | 'md';
  minMenuWidth?: string;
  className?: string;
  disabled?: boolean;
}

export function CustomSelect<T extends string = string>({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  prefix,
  align = 'left',
  direction = 'down',
  size = 'sm',
  minMenuWidth = 'w-60',
  className = '',
  disabled = false,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`group inline-flex items-center justify-between gap-2 rounded-lg border text-left transition-all duration-150 disabled:opacity-50 whitespace-nowrap ${
          size === 'sm' ? 'px-2.5 py-1.5 text-[12px]' : 'px-3 py-2 text-[13px]'
        } ${
          open
            ? 'border-ink/35 bg-paper text-ink shadow-xs'
            : 'border-hairline bg-desk hover:bg-paper hover:border-hairline-strong text-ink'
        }`}
      >
        <span className="truncate max-w-[190px] sm:max-w-[230px] flex items-center gap-1.5">
          {prefix && <span className="text-ink-muted font-normal">{prefix}</span>}
          <span className="font-medium truncate">{selected?.label ?? value}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-muted shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-ink' : 'group-hover:text-ink'
          }`}
          aria-hidden="true"
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="listbox"
            aria-label={ariaLabel}
            initial={{ opacity: 0, y: direction === 'up' ? 6 : -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: direction === 'up' ? 4 : -4, scale: 0.98 }}
            transition={{ duration: COUNCIL_MOTION.durations.arrive, ease: COUNCIL_MOTION.curves.arrive }}
            className={`absolute z-50 ${minMenuWidth} max-h-72 overflow-y-auto popover-surface rounded-xl p-1.5 ${
              align === 'right' ? 'right-0' : 'left-0'
            } ${direction === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'}`}
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-start justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors ${
                    isSelected
                      ? 'bg-recessed text-ink'
                      : 'text-ink-secondary hover:bg-desk hover:text-ink'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[12.5px] font-medium truncate">{opt.label}</span>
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
                    <Check className="w-3.5 h-3.5 text-ink shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
