import { memo } from 'react';
import { motion } from 'motion/react';
import { FileText, Home, Layers, Search } from 'lucide-react';
import { BooksMethodIcon } from './icons';
import { COUNCIL_MOTION } from '../design/motion';
import type { WorkspaceTabKind } from './WorkspaceTabBar';
import { cn } from '../lib/utils';

export interface MobileBottomDockProps {
  activeKind: WorkspaceTabKind;
  hasActiveSession: boolean;
  mobileRailOpen: boolean;
  onGoHome: () => void;
  onToggleSessionsRail: () => void;
  onOpenLibrary: () => void;
  onOpenActiveSessionOrNew: () => void;
  onOpenCommandPalette: () => void;
}

/**
 * Floating rounded mobile navigation dock anchored 12px above the bottom edge.
 * Paired with the slim 46px mobile top bar (46 + 56 = 102px = 12.1% on 844px),
 * keeping aggregate sticky chrome strictly under the 15% mobile budget while
 * offering 44px+ thumb-reachable targets.
 */
export const MobileBottomDock = memo(function MobileBottomDock({
  activeKind,
  hasActiveSession,
  mobileRailOpen,
  onGoHome,
  onToggleSessionsRail,
  onOpenLibrary,
  onOpenActiveSessionOrNew,
  onOpenCommandPalette,
}: MobileBottomDockProps) {
  const items: ReadonlyArray<{
    id: 'home' | 'sessions' | 'library' | 'studio' | 'search';
    label: string;
    active: boolean;
    onClick: () => void;
    testId: string;
    icon: typeof Home;
  }> = [
    {
      id: 'home',
      label: 'Home',
      active: !mobileRailOpen && activeKind === 'home',
      onClick: onGoHome,
      testId: 'mobile-dock-home',
      icon: Home,
    },
    {
      id: 'sessions',
      label: 'Sessions',
      active: mobileRailOpen,
      onClick: onToggleSessionsRail,
      testId: 'mobile-dock-sessions',
      icon: Layers,
    },
    {
      id: 'library',
      label: 'Library',
      active: !mobileRailOpen && (activeKind === 'library' || activeKind === 'pdf'),
      onClick: onOpenLibrary,
      testId: 'mobile-dock-library',
      icon: BooksMethodIcon,
    },
    {
      id: 'studio',
      label: hasActiveSession ? 'Studio' : 'Research',
      active: !mobileRailOpen && activeKind === 'session',
      onClick: onOpenActiveSessionOrNew,
      testId: 'mobile-dock-studio',
      icon: FileText,
    },
    {
      id: 'search',
      label: 'Search',
      active: false,
      onClick: onOpenCommandPalette,
      testId: 'mobile-dock-search',
      icon: Search,
    },
  ];

  return (
    <nav
      aria-label="Mobile workspace navigation"
      data-testid="mobile-bottom-dock"
      className="lg:hidden print:hidden fixed bottom-3 left-3 right-3 z-40 h-[56px] rounded-2xl surface-glass-strong px-1.5 py-1 flex items-center justify-around gap-0.5 select-none"
      style={{
        paddingBottom: 'max(0.25rem, env(safe-area-inset-bottom, 0px))',
      }}
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            onClick={item.onClick}
            data-testid={item.testId}
            aria-current={item.active ? 'page' : undefined}
            aria-label={item.label}
            className={cn(
              'relative flex-1 min-w-0 min-h-[44px] h-11 rounded-xl flex flex-col items-center justify-center gap-0.5 px-1 transition-colors outline-none',
              'focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              item.active
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {item.active && (
              <motion.span
                layoutId="mobile-dock-active-pill"
                transition={COUNCIL_MOTION.springSnappy}
                aria-hidden="true"
                className="absolute inset-x-1 inset-y-0.5 rounded-xl bg-surface/90 border border-border-strong/50 shadow-2xs"
              />
            )}
            <Icon className="relative z-10 size-4 shrink-0" aria-hidden="true" />
            <span className="relative z-10 text-[10px] font-medium leading-none truncate max-w-full">
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
});
