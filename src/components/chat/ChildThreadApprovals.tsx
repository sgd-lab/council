/**
 * ChildThreadApprovals: calm banner rendered inside the parent chat whenever any
 * child subagent is blocked waiting for user input or approval — with 1-click
 * inline Approve / Reject / option buttons AND a 1-click jump to that subagent's pane.
 */

import { memo, useState } from 'react';
import { ArrowRight, Check, HelpCircle, Loader2, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { RuntimeRequest } from '../../stores/orchestrationTypes';
import type { SubagentEntry } from './SubagentsPanel.logic';

export interface ChildThreadApprovalItem {
  readonly id: string;
  readonly requestId?: string;
  readonly kind?: 'approval' | 'clarification' | string;
  readonly options?: ReadonlyArray<string>;
  readonly subagentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly prompt: string;
  readonly modelLabel?: string;
}

export function deriveChildThreadApprovals(
  entries: ReadonlyArray<SubagentEntry>,
  pendingRequests: ReadonlyArray<RuntimeRequest> = [],
): ChildThreadApprovalItem[] {
  const out: ChildThreadApprovalItem[] = [];
  const seenSubagentIds = new Set<string>();

  for (const req of pendingRequests) {
    if (req.status !== 'pending') continue;
    const subagentId = req.sourceThreadId || req.threadId;
    seenSubagentIds.add(subagentId);
    const matching = entries.find((e) => e.id === subagentId || e.threadId === subagentId);
    out.push({
      id: `req:${req.id}`,
      requestId: req.id,
      kind: req.kind,
      options: req.options,
      subagentId,
      threadId: subagentId,
      title: req.sourceThreadTitle || matching?.title || subagentId,
      prompt: req.prompt || req.detail || 'Waiting for your input or approval.',
      modelLabel: matching?.modelLabel,
    });
  }

  for (const entry of entries) {
    if (seenSubagentIds.has(entry.id)) continue;
    if (entry.status !== 'waiting' && !entry.pendingQuestion && !entry.pendingApprovalLabel) {
      continue;
    }
    out.push({
      id: `approval:${entry.id}`,
      requestId: entry.pendingRequestId ?? undefined,
      kind: entry.pendingApprovalLabel ?? undefined,
      options: entry.pendingRequestOptions,
      subagentId: entry.id,
      threadId: entry.threadId,
      title: entry.title,
      prompt:
        entry.pendingQuestion ||
        entry.pendingApprovalLabel ||
        entry.currentActionPreview ||
        'Waiting for your input or approval.',
      modelLabel: entry.modelLabel,
    });
  }
  return out;
}

export interface ChildThreadApprovalsProps {
  approvals: ReadonlyArray<ChildThreadApprovalItem>;
  onJumpToSubagent: (subagentId: string) => void;
  onRespondToApproval?: (
    item: ChildThreadApprovalItem,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => Promise<void> | void;
  className?: string;
}

export const ChildThreadApprovals = memo(function ChildThreadApprovals({
  approvals,
  onJumpToSubagent,
  onRespondToApproval,
  className,
}: ChildThreadApprovalsProps) {
  const [busyId, setBusyId] = useState<string | null>(null);

  if (approvals.length === 0) return null;

  const handleQuickRespond = async (
    item: ChildThreadApprovalItem,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => {
    if (!onRespondToApproval || busyId) return;
    setBusyId(item.id);
    try {
      await onRespondToApproval(item, decision, response);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-slot="child-thread-approvals"
      data-testid="child-thread-approvals"
      role="status"
      className={cn('px-4 pt-2 space-y-1.5', className)}
    >
      {approvals.map((item) => {
        const isBusy = busyId === item.id;
        const canQuickAct = Boolean(onRespondToApproval && item.requestId);
        const hasOptions = Boolean(item.options && item.options.length > 0);
        return (
          <section
            key={item.id}
            aria-label={`Input needed from ${item.title}`}
            data-testid={`child-approval-${item.subagentId}`}
            className="rounded-xl border border-warn-border bg-warn-tint/80 px-3 py-2 space-y-1.5 text-[12px]"
          >
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <HelpCircle className="size-3.5 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-medium text-ink truncate">{item.title}</span>
                    {item.modelLabel && (
                      <span className="font-mono text-[10px] text-ink-muted shrink-0 hidden sm:inline">
                        {item.modelLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] text-ink-secondary line-clamp-2">{item.prompt}</p>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {canQuickAct && !hasOptions && (
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleQuickRespond(item, 'approved', 'Approved')}
                      data-testid={`child-approval-approve-${item.subagentId}`}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-done-tint border border-done-border text-signal-done hover:opacity-90 text-[11px] font-medium disabled:opacity-50"
                    >
                      {isBusy ? <Loader2 className="size-3 council-spinner-step" /> : <Check className="size-3" />}
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleQuickRespond(item, 'rejected', 'Rejected')}
                      data-testid={`child-approval-reject-${item.subagentId}`}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-error-tint border border-error-border text-signal-error hover:opacity-90 text-[11px] font-medium disabled:opacity-50"
                    >
                      <X className="size-3" />
                      <span>Reject</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onJumpToSubagent(item.subagentId)}
                  data-testid={`child-approval-jump-${item.subagentId}`}
                  className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap"
                >
                  <span>Open</span>
                  <ArrowRight className="size-3" aria-hidden="true" />
                </button>
              </div>
            </div>
            {canQuickAct && hasOptions && (
              <div className="pl-5 flex flex-wrap items-center gap-1.5">
                {item.options!.slice(0, 4).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleQuickRespond(item, 'answered', opt)}
                    className="rounded-md border border-hairline-strong bg-paper hover:bg-accent-tint hover:text-accent hover:border-accent/40 px-2 py-0.5 text-[11px] text-ink transition-colors disabled:opacity-50"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
});
