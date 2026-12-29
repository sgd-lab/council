import { memo, type ComponentType } from 'react';
import { TopologyStarIcon } from '../icons';
import {
  FileSearch,
  FileText,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Scale,
  Table2,
  Users,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { COUNCIL_MOTION } from '../../design/motion';
import { cn } from '../../lib/utils';
import type { RightPanelTabId } from '../../stores/uiLayoutStore';
import {
  requestOpenStudioFeature,
  useStudioFeatures,
} from '../studio/featurePanelRegistry';
import { Button, Kbd, Tabs, TabsList, TabsTab } from '../ui';

export interface RightPanelTabMeta {
  readonly id: Exclude<RightPanelTabId, 'side-thread'>;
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
  {
    id: 'storm',
    label: 'STORM',
    shortcut: '4',
    icon: Users,
    description: 'STORM Panel — multi-persona adversarial roundtable and blind spots',
  },
  {
    id: 'review',
    label: 'Review',
    shortcut: 'R',
    icon: Scale,
    description: 'Claim provenance review and citation verification',
  },
  {
    id: 'subagents',
    label: 'Subagents',
    shortcut: '5',
    icon: TopologyStarIcon,
    description: 'Virtualized subagent list, live status, and phase groups',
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

/** Accessible `@base-ui/react` Tabs strip switching between Council's right-panel studios and open subagent tab. */
export const RightPanelTabs = memo(function RightPanelTabs({
  activeTab,
  onSelectTab,
  hasPdfDoc = false,
  sideThreadTab = null,
  onCloseSideThreadTab,
  isMaximized = false,
  onToggleMaximize,
  onClosePanel,
  activeFeatureTabId = null,
  onSelectFeatureTab,
  className,
}: RightPanelTabsProps) {
  const registeredTabFeatures = useStudioFeatures('tab');
  return (
    <div
      data-slot="right-panel-tabs"
      className={cn(
        'print:hidden shrink-0 h-10 sm:h-9 px-2 border-b border-hairline bg-paper flex items-center justify-between gap-2 overflow-x-auto no-scrollbar',
        className,
      )}
    >
      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          onSelectTab(value as RightPanelTabId);
        }}
      >
        <TabsList aria-label="Research studio panels" className="border-0 bg-transparent p-0 gap-1">
          {RIGHT_PANEL_TAB_ITEMS.map((item) => {
            const Icon = item.icon;
            const showDot = item.id === 'pdf' && hasPdfDoc;
            return (
              <TabsTab
                key={item.id}
                value={item.id}
                title={`${item.description} (${item.shortcut})`}
                data-testid={`right-panel-tab-${item.id}`}
                className="relative px-2 py-1 text-[11.5px] rounded-md"
              >
                {activeTab === item.id && (
                  <motion.span
                    layoutId="right-panel-active-tab-pill"
                    transition={COUNCIL_MOTION.springSnappy}
                    className="absolute inset-0 rounded-md bg-desk border border-hairline -z-0"
                    aria-hidden="true"
                  />
                )}
                <Icon className="relative z-10 size-3.5 shrink-0" aria-hidden="true" />
                <span className="relative z-10">{item.label}</span>
                {showDot && (
                  <span
                    className="size-1.5 rounded-full bg-accent shrink-0"
                    aria-label="Document loaded"
                  />
                )}
              </TabsTab>
            );
          })}
          {sideThreadTab && (
            <div className="inline-flex items-center rounded-md border border-transparent data-[active=true]:bg-desk data-[active=true]:border-hairline" data-active={activeTab === 'side-thread' ? 'true' : 'false'}>
              <TabsTab
                value="side-thread"
                data-testid="right-panel-tab-side-thread"
                title={sideThreadTab.title}
                className="px-2 py-1 pr-1 text-[11.5px] rounded-l-md max-w-[140px]"
              >
                <span className="truncate">{sideThreadTab.title}</span>
              </TabsTab>
              {onCloseSideThreadTab && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseSideThreadTab();
                  }}
                  aria-label={`Close ${sideThreadTab.title}`}
                  data-testid="right-panel-close-side-thread"
                  className="size-4 mr-1 rounded inline-flex items-center justify-center text-ink-faint hover:text-ink hover:bg-recessed shrink-0"
                >
                  <X className="size-2.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {registeredTabFeatures.map((feat) => {
            const Icon = feat.icon;
            const isActive = activeFeatureTabId === feat.id;
            return (
              <button
                key={feat.id}
                type="button"
                onClick={() => {
                  if (onSelectFeatureTab) onSelectFeatureTab(feat.id);
                  else requestOpenStudioFeature(feat.id);
                }}
                title={feat.description}
                data-testid={`right-panel-feature-tab-${feat.id}`}
                aria-pressed={isActive}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2 py-1 text-[11.5px] rounded-md transition-colors whitespace-nowrap shrink-0',
                  isActive
                    ? 'bg-desk border border-hairline text-ink font-medium'
                    : 'text-ink-muted hover:text-ink hover:bg-recessed/70',
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{feat.label}</span>
              </button>
            );
          })}
        </TabsList>
      </Tabs>

      <div className="hidden lg:flex items-center gap-1 shrink-0">
        <Kbd className="hidden xl:inline-flex">F6</Kbd>
        {onToggleMaximize && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onToggleMaximize}
            aria-label={isMaximized ? 'Restore split layout' : 'Maximize studio panel'}
            title={isMaximized ? 'Restore split layout' : 'Maximize studio panel'}
          >
            {isMaximized ? (
              <Minimize2 className="size-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        )}
        {onClosePanel && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onClosePanel}
            aria-label="Close studio panel"
            title="Close studio panel"
          >
            <PanelRightClose className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
});
