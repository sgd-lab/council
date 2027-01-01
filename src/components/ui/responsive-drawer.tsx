import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, type PanInfo } from 'motion/react';
import { X } from 'lucide-react';
import { COUNCIL_MOTION } from '../../design/motion';
import {
  DRAWER_DESKTOP_BREAKPOINT_PX,
  resolveDrawerPresentation,
  shouldDismissBottomSheetDrag,
  type DrawerPresentation,
} from '../../design/drawerAndPasteHelpers';
import { cn } from '../../lib/utils';

export type ResponsiveDrawerSize = 'sm' | 'md' | 'lg' | 'xl';

export interface ResponsiveDrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  size?: ResponsiveDrawerSize;
  ariaLabel?: string;
  /** Optional portal vs container positioning (defaults to portaled full-viewport overlay). */
  portal?: boolean;
  className?: string;
  bodyClassName?: string;
  'data-testid'?: string;
}

const DESKTOP_WIDTH_CLASS: Record<ResponsiveDrawerSize, string> = {
  sm: 'lg:w-[380px]',
  md: 'lg:w-[448px]',
  lg: 'lg:w-[560px]',
  xl: 'lg:w-[680px]',
};

function useDrawerPresentation(): DrawerPresentation {
  const [mode, setMode] = useState<DrawerPresentation>(() =>
    typeof window === 'undefined' ? 'drawer' : resolveDrawerPresentation(window.innerWidth),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia(`(min-width: ${DRAWER_DESKTOP_BREAKPOINT_PX}px)`);
    const sync = () => setMode(mq.matches ? 'drawer' : 'sheet');
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  return mode;
}

/**
 * Unified contextual overlay: slides in as a frosted right side drawer on desktop (lg+)
 * and rises as a swipe-dismissible bottom sheet with grab handle on mobile (< lg).
 */
export function ResponsiveDrawer({
  open,
  onClose,
  title,
  subtitle,
  icon,
  headerActions,
  footer,
  children,
  size = 'md',
  ariaLabel,
  portal = true,
  className,
  bodyClassName,
  'data-testid': testId,
}: ResponsiveDrawerProps) {
  const presentation = useDrawerPresentation();
  const isSheet = presentation === 'sheet';
  const panelRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prevActive = document.activeElement as HTMLElement | null;
    const focusRaf = window.requestAnimationFrame(() => {
      const container = panelRef.current;
      if (!container) return;
      const focusables = container.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (focusables[0] ?? container).focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusRaf);
      window.removeEventListener('keydown', onKeyDown);
      prevActive?.focus?.();
    };
  }, [open]);

  const handleSheetDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (shouldDismissBottomSheetDrag(info.offset.y, info.velocity.y)) {
      onClose();
    }
  };

  const content = (
    <AnimatePresence>
      {open && (
        <motion.div
          key="responsive-drawer-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          data-testid={testId ? `${testId}-scrim` : undefined}
          className={cn(
            'fixed inset-0 z-[75] surface-scrim flex',
            isSheet ? 'items-end justify-center' : 'items-stretch justify-end',
          )}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.aside
            ref={panelRef}
            tabIndex={-1}
            key="responsive-drawer-panel"
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel ?? (typeof title === 'string' ? title : 'Detail drawer')}
            data-testid={testId ?? 'responsive-drawer'}
            data-presentation={presentation}
            initial={isSheet ? { y: '100%' } : { x: '100%' }}
            animate={isSheet ? { y: 0 } : { x: 0 }}
            exit={isSheet ? { y: '100%' } : { x: '100%' }}
            transition={COUNCIL_MOTION.springDrawer}
            drag={isSheet ? 'y' : false}
            dragConstraints={isSheet ? { top: 0, bottom: 0 } : undefined}
            dragElastic={isSheet ? { top: 0.04, bottom: 0.45 } : undefined}
            onDragEnd={isSheet ? handleSheetDragEnd : undefined}
            className={cn(
              'surface-glass-strong flex flex-col overflow-hidden text-ink',
              isSheet
                ? 'w-full max-h-[88dvh] rounded-t-2xl border-t border-x border-hairline-strong'
                : cn(
                    'h-full w-full max-w-[94vw] border-l border-hairline-strong',
                    DESKTOP_WIDTH_CLASS[size],
                  ),
              className,
            )}
            style={
              isSheet
                ? { paddingBottom: 'env(safe-area-inset-bottom, 0px)' }
                : undefined
            }
          >
            {/* Mobile bottom-sheet swipe grab handle */}
            {isSheet && (
              <div
                aria-hidden="true"
                data-testid="bottom-sheet-grab-handle"
                className="shrink-0 pt-2.5 pb-1 flex justify-center cursor-grab active:cursor-grabbing"
              >
                <span className="w-10 h-1 rounded-full bg-border-strong/80" />
              </div>
            )}

            {/* Header */}
            <header className="shrink-0 px-5 py-3.5 border-b border-hairline bg-desk/65 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                {icon && <span className="shrink-0 inline-flex items-center">{icon}</span>}
                <div className="min-w-0">
                  <div className="font-editorial text-[17px] font-medium text-ink leading-tight truncate">
                    {title}
                  </div>
                  {subtitle && (
                    <div className="text-[11px] text-ink-muted leading-snug mt-0.5 truncate">
                      {subtitle}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {headerActions}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close drawer"
                  data-testid={testId ? `${testId}-close` : 'responsive-drawer-close'}
                  className="size-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
            </header>

            {/* Body */}
            <div className={cn('flex-1 min-h-0 overflow-y-auto', bodyClassName)}>
              {children}
            </div>

            {/* Optional sticky footer */}
            {footer && (
              <footer className="shrink-0 px-5 py-3 border-t border-hairline bg-desk/75">
                {footer}
              </footer>
            )}
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (!portal) return content;
  if (typeof document === 'undefined') return null;
  return createPortal(content, document.body);
}
