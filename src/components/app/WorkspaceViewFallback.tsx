export function WorkspaceViewFallback({ label }: { label: string }) {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center bg-desk p-8">
      <div className="inline-flex items-center gap-2.5 rounded-xl border border-hairline bg-paper px-4 py-2.5 shadow-[var(--shadow-paper)]">
        <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
        <span className="font-mono text-[11.5px] uppercase tracking-[0.06em] text-ink-muted">
          Loading {label}
        </span>
      </div>
    </div>
  );
}
