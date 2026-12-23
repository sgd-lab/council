import React, { memo } from 'react';
import { Zap } from 'lucide-react';
import { TelescopeIcon } from './icons';
import { RESEARCH_MODE_PROFILES, type ResearchMode } from '../council/researchMode';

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
    const isDeep = value === 'deep';

    return (
      <div
        role="radiogroup"
        aria-label="Research mode"
        data-testid={testId}
        className="relative inline-grid grid-cols-2 items-center rounded-full bg-desk border border-hairline p-0.5 select-none shrink-0"
      >
        {/* Single GPU-composited sliding thumb — zero layoutId FLIP lag */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-[2px] bottom-[2px] left-[2px] rounded-full bg-elevated border border-hairline-strong/80 shadow-xs will-change-transform transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            width: 'calc(50% - 2px)',
            transform: isDeep ? 'translateX(100%)' : 'translateX(0%)',
          }}
        />

        {MODES.map(({ id, label, Icon }) => {
          const active = value === id;
          const profile = RESEARCH_MODE_PROFILES[id];
          const tooltip = `${profile.badge} (${profile.estimatedTurnaround}) — ${profile.shortDescription}`;
          const btnTestId = id === 'fast' ? fastTestId : deepTestId;

          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={btnTestId}
              title={tooltip}
              onClick={() => {
                if (value !== id) onChange(id);
              }}
              className={`relative z-10 inline-flex items-center justify-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                active ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary'
              }`}
            >
              <Icon
                className={`w-3.5 h-3.5 shrink-0 transition-colors duration-150 ${
                  active
                    ? id === 'fast'
                      ? 'text-signal-active'
                      : 'text-accent'
                    : 'text-ink-muted'
                }`}
              />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    );
  },
);

export default ResearchModeToggle;
