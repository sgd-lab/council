import { useId, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight } from 'lucide-react';
import { COUNCIL_MOTION } from '../../design/motion';
import { cn } from '../../lib/utils';

export interface DisclosurePanelProps {
  title: ReactNode;
  subtitle?: ReactNode;
  badge?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  'data-testid'?: string;
}

/**
 * Progressive Disclosure panel ("Advanced options", secondary configuration, or optional metadata).
 * Keeps primary forms focused and expands smoothly with compositor-safe spring motion.
 */
export function DisclosurePanel({
  title,
  subtitle,
  badge,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  children,
  className,
  contentClassName,
  'data-testid': testId,
}: DisclosurePanelProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? uncontrolledOpen;
  const panelId = useId();

  const toggle = () => {
    const next = !isOpen;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  return (
    <div
      data-slot="disclosure-panel"
      data-open={isOpen ? 'true' : 'false'}
      data-testid={testId}
      className={cn('rounded-xl border border-border bg-surface/80 overflow-hidden', className)}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panelId}
        data-testid={testId ? `${testId}-trigger` : undefined}
        onClick={toggle}
        className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-desk/50 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <ChevronRight
            className={cn(
              'size-3.5 text-muted-foreground shrink-0 transition-transform duration-150',
              isOpen && 'rotate-90 text-accent',
            )}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-foreground leading-snug truncate">
              {title}
            </div>
            {subtitle && (
              <div className="text-[11px] text-muted-foreground leading-snug truncate mt-0.5">
                {subtitle}
              </div>
            )}
          </div>
        </div>
        {badge && <div className="shrink-0">{badge}</div>}
      </button>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            id={panelId}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springTactile}
            className="overflow-hidden border-t border-border/80"
          >
            <div className={cn('p-4', contentClassName)}>{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
