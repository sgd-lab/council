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
        <div className="relative flex items-center justify-center">
          <AnimatedCouncilMark size={compact ? 30 : 38} />
        </div>
        <div
          className={
            compact
              ? 'mt-3 inline-flex items-center gap-2 text-[12px] font-medium tracking-[-0.01em] text-ink-secondary'
              : 'mt-3.5 inline-flex items-center gap-2 text-[13px] font-medium tracking-[-0.01em] text-ink-secondary'
          }
        >
          <span>Loading {label}</span>
          <span aria-hidden="true" className="inline-flex items-center gap-0.5">
            <span className="council-loader-dot size-1 rounded-full bg-ink-muted" />
            <span
              className="council-loader-dot size-1 rounded-full bg-ink-muted"
              style={{ animationDelay: '180ms' }}
            />
            <span
              className="council-loader-dot size-1 rounded-full bg-ink-muted"
              style={{ animationDelay: '360ms' }}
            />
          </span>
        </div>
      </div>
    </div>
  );
}
