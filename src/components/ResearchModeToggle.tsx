import React, { memo } from 'react';
import { Zap } from 'lucide-react';
import { TelescopeIcon } from './icons';
import { RESEARCH_MODE_PROFILES, type ResearchMode } from '../council/researchMode';
import { Tabs, TabsList, TabsTab, Tooltip, TooltipPopup, TooltipTrigger } from './ui';

export interface ResearchModeToggleProps {
  value: ResearchMode;
  onChange: (mode: ResearchMode) => void;
  testId?: string;
  fastTestId?: string;
  deepTestId?: string;
}

const MODES: ReadonlyArray<{
  id: ResearchMode;
  label: string;
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
}> = [
  { id: 'fast', label: 'Fast', Icon: Zap },
  { id: 'deep', label: 'Deep', Icon: TelescopeIcon },
];

export const ResearchModeToggle: React.FC<ResearchModeToggleProps> = memo(
  ({ value, onChange, testId, fastTestId, deepTestId }) => {
    return (
      <Tabs
        value={value}
        onValueChange={(next) => {
          if ((next === 'fast' || next === 'deep') && next !== value) {
            onChange(next);
          }
        }}
        data-testid={testId}
      >
        <TabsList aria-label="Research mode" className="shrink-0">
          {MODES.map(({ id, label, Icon }) => {
            const active = value === id;
            const profile = RESEARCH_MODE_PROFILES[id];
            const btnTestId = id === 'fast' ? fastTestId : deepTestId;
            return (
              <Tooltip key={id}>
                <TooltipTrigger
                  render={
                    <TabsTab
                      value={id}
                      data-testid={btnTestId}
                      className="gap-1 px-2.5"
                    />
                  }
                >
                  <Icon
                    aria-hidden="true"
                    className={`size-3.5 shrink-0 ${
                      active
                        ? id === 'fast'
                          ? 'text-signal-active'
                          : 'text-accent'
                        : 'text-muted-foreground'
                    }`}
                  />
                  <span>{label}</span>
                </TooltipTrigger>
                <TooltipPopup>
                  {profile.badge} ({profile.estimatedTurnaround}) — {profile.shortDescription}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </TabsList>
      </Tabs>
    );
  },
);

export default ResearchModeToggle;
