import { AnimatedCouncilMark } from '../CouncilLogo';
import { Skeleton } from '../ui/skeleton';
import {
  classifyWorkspaceSkeletonKind,
  type WorkspaceSkeletonKind,
} from '../../design/drawerAndPasteHelpers';

interface WorkspaceViewFallbackProps {
  label: string;
  compact?: boolean;
  kind?: WorkspaceSkeletonKind;
}

function HomeSkeleton() {
  return (
    <div className="w-full max-w-[780px] mx-auto px-5 py-10 space-y-8">
      <div className="space-y-3 text-center flex flex-col items-center">
        <Skeleton className="h-3.5 w-32 rounded-full" />
        <Skeleton className="h-9 w-[min(420px,82%)] rounded-xl" />
        <Skeleton className="h-4 w-[min(360px,70%)] rounded-lg" />
      </div>
      <div className="rounded-2xl border border-border bg-surface/80 p-4 space-y-3.5 shadow-xs">
        <Skeleton className="h-14 w-full rounded-xl" />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Skeleton className="h-7 w-24 rounded-lg" />
            <Skeleton className="h-7 w-20 rounded-lg" />
          </div>
          <Skeleton className="h-8 w-24 rounded-lg" />
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
    </div>
  );
}

function ChatSkeleton() {
  return (
    <div className="w-full max-w-[760px] mx-auto px-5 py-6 flex-1 flex flex-col justify-between gap-6">
      <div className="space-y-5">
        <div className="flex justify-end">
          <Skeleton className="h-12 w-[62%] rounded-2xl" />
        </div>
        <div className="space-y-2.5">
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-3.5 w-28" />
          </div>
          <Skeleton className="h-4 w-[94%]" />
          <Skeleton className="h-4 w-[86%]" />
          <Skeleton className="h-4 w-[72%]" />
          <Skeleton className="h-24 w-full rounded-xl mt-2" />
        </div>
      </div>
      <div className="rounded-2xl border border-border bg-surface/80 p-3 flex items-center justify-between gap-3">
        <Skeleton className="h-9 flex-1 rounded-xl" />
        <Skeleton className="size-9 rounded-xl shrink-0" />
      </div>
    </div>
  );
}

function StudioSkeleton() {
  return (
    <div className="w-full flex-1 flex flex-col min-h-0">
      <div className="shrink-0 h-11 px-4 border-b border-border bg-surface/75 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Skeleton className="h-6 w-24 rounded-lg" />
          <Skeleton className="h-6 w-20 rounded-lg" />
          <Skeleton className="h-6 w-20 rounded-lg" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-28 rounded-lg" />
          <Skeleton className="h-7 w-20 rounded-lg" />
        </div>
      </div>
      <div className="flex-1 max-w-[740px] w-full mx-auto px-6 py-8 space-y-5">
        <Skeleton className="h-3 w-36 rounded-full" />
        <Skeleton className="h-8 w-[84%] rounded-lg" />
        <div className="flex items-center gap-3 pt-1">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3.5 w-20" />
        </div>
        <div className="pt-3 space-y-2.5">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-[95%]" />
          <Skeleton className="h-4 w-[88%]" />
          <Skeleton className="h-4 w-[92%]" />
        </div>
        <Skeleton className="h-36 w-full rounded-xl" />
        <div className="space-y-2.5">
          <Skeleton className="h-4 w-[96%]" />
          <Skeleton className="h-4 w-[82%]" />
        </div>
      </div>
    </div>
  );
}

function LibrarySkeleton() {
  return (
    <div className="w-full flex-1 flex flex-col min-h-0">
      <div className="shrink-0 px-5 py-3.5 border-b border-border bg-surface/75 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-6 w-40 rounded-lg" />
          <Skeleton className="h-4 w-16 rounded-md" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-24 rounded-lg" />
        </div>
      </div>
      <div className="shrink-0 px-5 py-2.5 border-b border-border flex items-center gap-2">
        <Skeleton className="h-8 flex-1 max-w-sm rounded-lg" />
        <Skeleton className="h-8 w-36 rounded-lg" />
        <Skeleton className="h-8 w-24 rounded-lg" />
      </div>
      <div className="flex-1 p-5 space-y-2.5 overflow-hidden">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div
            key={idx}
            className="rounded-xl border border-border/70 bg-surface/65 p-3.5 flex items-center justify-between gap-4"
          >
            <div className="space-y-2 flex-1 min-w-0">
              <Skeleton className="h-4 w-[68%]" />
              <Skeleton className="h-3 w-[44%]" />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Skeleton className="h-6 w-16 rounded-md" />
              <Skeleton className="h-6 w-12 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MatrixSkeleton() {
  return (
    <div className="w-full flex-1 p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-6 w-44 rounded-lg" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-24 rounded-lg" />
          <Skeleton className="h-7 w-28 rounded-lg" />
        </div>
      </div>
      <div className="rounded-xl border border-border overflow-hidden">
        <div className="grid grid-cols-4 gap-3 px-4 py-2.5 bg-desk border-b border-border">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3.5 w-20" />
        </div>
        {Array.from({ length: 5 }).map((_, idx) => (
          <div
            key={idx}
            className="grid grid-cols-4 gap-3 px-4 py-3 border-b border-border/60 last:border-b-0 bg-surface/60"
          >
            <Skeleton className="h-4 w-[85%]" />
            <Skeleton className="h-4 w-[70%]" />
            <Skeleton className="h-4 w-[90%]" />
            <Skeleton className="h-4 w-[60%]" />
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsSkeleton() {
  return (
    <div className="w-full max-w-[820px] mx-auto px-5 py-6 space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-7 w-48 rounded-lg" />
        <Skeleton className="h-4 w-80 rounded-md" />
      </div>
      <div className="flex items-center gap-2 border-b border-border pb-2.5">
        <Skeleton className="h-7 w-24 rounded-lg" />
        <Skeleton className="h-7 w-20 rounded-lg" />
        <Skeleton className="h-7 w-24 rounded-lg" />
        <Skeleton className="h-7 w-20 rounded-lg" />
      </div>
      <div className="space-y-3">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-28 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>
    </div>
  );
}

function PdfSkeleton() {
  return (
    <div className="w-full flex-1 flex flex-col min-h-0">
      <div className="shrink-0 h-11 px-4 border-b border-border bg-surface/75 flex items-center justify-between gap-2">
        <Skeleton className="h-5 w-48 rounded-md" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-20 rounded-lg" />
          <Skeleton className="h-7 w-20 rounded-lg" />
        </div>
      </div>
      <div className="flex-1 flex items-center justify-center p-6">
        <Skeleton className="w-full max-w-[620px] h-[min(680px,78%)] rounded-xl" />
      </div>
    </div>
  );
}

/**
 * Universal layout-matched loading fallback for every lazy-loaded workspace view across Council.
 * Automatically selects a skeleton geometry matching the target screen (Home, Chat, Studio,
 * Library, Matrix, Settings, PDF) instead of a generic blank spinner.
 */
export function WorkspaceViewFallback({
  label,
  compact = false,
  kind,
}: WorkspaceViewFallbackProps) {
  const resolvedKind = kind ?? classifyWorkspaceSkeletonKind(label);

  if (compact) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={`Loading ${label}`}
        data-testid="workspace-view-fallback"
        data-skeleton-kind={resolvedKind}
        className="flex-1 min-h-0 flex flex-col gap-3 bg-desk px-4 py-5 select-none"
      >
        <div className="flex items-center gap-2.5">
          <AnimatedCouncilMark size={22} />
          <span className="text-[12px] font-medium text-ink-secondary">
            Loading {label}…
          </span>
        </div>
        <div className="space-y-2">
          <Skeleton className="h-4 w-[82%]" />
          <Skeleton className="h-4 w-[66%]" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={`Loading ${label}`}
      data-testid="workspace-view-fallback"
      data-skeleton-kind={resolvedKind}
      className="flex-1 min-h-0 flex flex-col bg-desk select-none overflow-hidden relative"
    >
      {resolvedKind === 'home' ? (
        <HomeSkeleton />
      ) : resolvedKind === 'chat' ? (
        <ChatSkeleton />
      ) : resolvedKind === 'studio' ? (
        <StudioSkeleton />
      ) : resolvedKind === 'library' ? (
        <LibrarySkeleton />
      ) : resolvedKind === 'matrix' ? (
        <MatrixSkeleton />
      ) : resolvedKind === 'settings' ? (
        <SettingsSkeleton />
      ) : resolvedKind === 'pdf' ? (
        <PdfSkeleton />
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center px-6 py-10 text-center">
          <AnimatedCouncilMark size={36} />
          <div className="mt-3.5 inline-flex items-center gap-2 text-[13px] font-medium tracking-[-0.01em] text-ink-secondary">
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
      )}
      <span className="sr-only">Loading {label}</span>
    </div>
  );
}
