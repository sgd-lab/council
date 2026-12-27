import { AnimatedCouncilMark } from '../CouncilLogo';

interface WorkspaceViewFallbackProps {
  label: string;
  compact?: boolean;
}

export function WorkspaceViewFallback({ label, compact = false }: WorkspaceViewFallbackProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={`Loading ${label}`}
      data-testid="workspace-view-fallback"
      className="flex-1 min-h-0 flex flex-col items-center justify-center bg-desk px-6 py-10 select-none"
    >
      <div className="flex flex-col items-center text-center">
        <AnimatedCouncilMark size={compact ? 34 : 46} />
        <span
          className={
            compact
              ? 'mt-3 text-[12.5px] font-medium tracking-[-0.01em] text-ink-secondary'
              : 'mt-4 text-[13.5px] font-medium tracking-[-0.01em] text-ink-secondary'
          }
        >
          Loading {label}
        </span>
        <div
          aria-hidden="true"
          className="mt-2.5 h-[1.5px] w-14 overflow-hidden rounded-full bg-hairline"
        >
          <div className="h-full w-1/2 rounded-full bg-accent/80 council-loader-sheen" />
        </div>
      </div>
    </div>
  );
}

