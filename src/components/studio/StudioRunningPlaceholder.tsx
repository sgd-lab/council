import type { CouncilSession } from '../../council/types';
import { getOrchestrationPhaseLabel } from './studioTypes';

interface StudioRunningPlaceholderProps {
  stage: CouncilSession['orchestrationStage'];
}

export function StudioRunningPlaceholder({ stage }: StudioRunningPlaceholderProps) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
      <div className="paper-sheet rounded-2xl max-w-md w-full p-8 space-y-4">
        <div className="text-[11.5px] font-mono text-ink-muted tabular-nums">
          {getOrchestrationPhaseLabel(stage)}
        </div>
        <h2 className="font-editorial text-[22px] font-medium text-ink">
          Composing your research report
        </h2>
        <p className="text-[13.5px] text-ink-secondary leading-relaxed">
          The Council is verifying claims across all sub-topics. Once complete, your interactive, directly editable report opens right here.
        </p>
        <div className="pt-2 space-y-2">
          <div className="h-1.5 w-3/4 mx-auto rounded-full bg-recessed overflow-hidden">
            <div className="h-full w-2/3 bg-accent/55 rounded-full" />
          </div>
          <div className="h-1.5 w-1/2 mx-auto rounded-full bg-recessed" />
        </div>
      </div>
    </div>
  );
}
