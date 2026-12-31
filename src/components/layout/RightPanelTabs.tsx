import { memo, type ComponentType } from 'react';
import { TopologyStarIcon } from '../icons';
import {
  ArrowLeft,
  ChevronDown,
  FileSearch,
  FileText,
  Scale,
  SlidersHorizontal,
  Table2,
  Users,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import type { RightPanelTabId } from '../../stores/uiLayoutStore';
import {
  getSecondarySurfaceMeta,
  isCoreStudioTab,
  type RightPanelSurfaceId,
} from '../../design/editorialLayoutHelpers';
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from '../ui';

export interface RightPanelTabMeta {
  readonly id: 'report' | 'matrix' | 'pdf';
  readonly label: string;
  readonly shortcut: string;
  readonly icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  readonly description: string;
}

export const RIGHT_PANEL_TAB_ITEMS: ReadonlyArray<RightPanelTabMeta> = [
  {
    id: 'report',
    label: 'Report',
    shortcut: '1',
    icon: FileText,
    description: 'Report Studio — manuscript editor, citations, and exports',
  },
  {
    id: 'matrix',
    label: 'Matrix',
    shortcut: '2',
    icon: Table2,
    description: 'Evidence Matrix — extraction matrix, PRISMA 2020 screening, and Risk of Bias',
  },
  {
    id: 'pdf',
    label: 'PDF',
    shortcut: '3',
    icon: FileSearch,
    description: 'PDF Viewer — passage viewer with bounding-box highlights and annotations',
  },
];

export interface RightPanelTabsProps {
  activeTab: RightPanelTabId;
  onSelectTab: (tab: RightPanelTabId) => void;
  hasPdfDoc?: boolean;
  sideThreadTab?: { readonly id: string; readonly title: string } | null;
  onCloseSideThreadTab?: () => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  onClosePanel?: () => void;
  activeFeatureTabId?: string | null;
  onSelectFeatureTab?: (featureId: string) => void;
  className?: string;
}

/**
 * Calm 42px right-panel bar showing the Core 3 Studio tabs (Report · Matrix · PDF)
 * plus a plain-language back-breadcrumb when viewing specialist surfaces
 * (Adversarial Review, Claim Provenance, Research Agents, or Side Thread).
 */
export const RightPanelTabs = memo(function RightPanelTabs({
  activeTab,
  onSelectTab,
  hasPdfDoc = false,
  sideThreadTab = null,
  onCloseSideThreadTab,
  className,
}: RightPanelTabsProps) {
  const isCore = activeTab === 'runs' ? false : isCoreStudioTab(activeTab as RightPanelSurfaceId);
  const secondaryMeta =
    activeTab === 'runs'
      ? { label: 'Run Timeline', description: 'Chronological execution trace' }
      : getSecondarySurfaceMeta(activeTab as RightPanelSurfaceId);

  const secondaryTitle =
    activeTab === 'side-thread' && sideThreadTab
      ? sideThreadTab.title
      : secondaryMeta?.label ?? 'Workspace';

  return (
    <div
      data-slot="right-panel-tabs"
      data-testid="right-panel-header"
      className={cn(
        'print:hidden shrink-0 h-[42px] px-3 border-b border-border bg-surface flex items-center justify-between gap-2 overflow-x-auto no-scrollbar',
        className,
      )}
    >
      {!isCore ? (
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => onSelectTab('report')}
            data-testid="secondary-surface-back-btn"
            className="inline-flex items-center gap-1.5 h-7 px-2 -ml-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent shrink-0"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            <span>Report</span>
          </button>
          <span className="text-border-strong select-none" aria-hidden="true">
            /
          </span>
          <span
            data-testid="secondary-surface-title"
            className="text-xs font-medium text-foreground truncate"
          >
            {secondaryTitle}
          </span>
          {activeTab === 'side-thread' && sideThreadTab && onCloseSideThreadTab && (
            <button
              type="button"
              onClick={onCloseSideThreadTab}
              aria-label={`Close ${sideThreadTab.title}`}
              data-testid="right-panel-close-side-thread"
              className="size-5 rounded inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-hover transition-colors shrink-0"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div
          role="tablist"
          aria-label="Research studio views"
          className="flex items-center gap-1 h-full"
        >
          {RIGHT_PANEL_TAB_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(item.id)}
                title={`${item.description} (Ctrl+${item.shortcut})`}
                data-testid={`right-panel-tab-${item.id}`}
                className={cn(
                  'relative h-full px-2.5 inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                  active
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
                {item.id === 'pdf' && hasPdfDoc && !active && (
                  <span className="font-mono text-[10px] text-accent">·</span>
                )}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-1.5 bottom-0 h-[1.5px] rounded-full bg-foreground"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-1 shrink-0">
        {!isCore && (
          <div className="hidden sm:flex items-center gap-0.5 mr-1">
            {RIGHT_PANEL_TAB_ITEMS.filter((i) => i.id !== 'report').map((item) => (
              <Button
                key={item.id}
                variant="ghost"
                size="xs"
                onClick={() => onSelectTab(item.id)}
                data-testid={`right-panel-tab-${item.id}`}
                className="text-muted-foreground hover:text-foreground"
              >
                {item.label}
              </Button>
            ))}
          </div>
        )}

        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="xs"
                data-testid="right-panel-specialist-menu-btn"
                aria-label="Open specialist research views"
                className="gap-1 text-muted-foreground hover:text-foreground"
              >
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                <span>Views</span>
                <ChevronDown className="size-3 opacity-70" aria-hidden="true" />
              </Button>
            }
          />
          <MenuPopup align="end" sideOffset={6} className="w-56">
            <MenuItem
              onClick={() => onSelectTab('storm')}
              data-testid="right-panel-tab-storm"
            >
              <Users className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium leading-tight">Adversarial Review</div>
                <div className="text-[11px] text-muted-foreground truncate">Multi-perspective interrogation</div>
              </div>
            </MenuItem>
            <MenuItem
              onClick={() => onSelectTab('review')}
              data-testid="right-panel-tab-review"
            >
              <Scale className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium leading-tight">Claim Provenance</div>
                <div className="text-[11px] text-muted-foreground truncate">Citation &amp; sentence grounding</div>
              </div>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              onClick={() => onSelectTab('subagents')}
              data-testid="right-panel-tab-subagents"
            >
              <TopologyStarIcon className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium leading-tight">Research Agents</div>
                <div className="text-[11px] text-muted-foreground truncate">Live swarm scouts &amp; traces</div>
              </div>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
});
