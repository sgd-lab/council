import type {
  LimitRecoveryState,
  OrchestrationCommand,
  OrchestrationProviderFailureClass,
  RunId,
  ThreadId,
  ThreadStatus,
} from './types';

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

export interface LimitRecoveryCandidate {
  readonly id: ThreadId;
  readonly status: ThreadStatus;
  readonly lastErrorClass: OrchestrationProviderFailureClass | null;
  readonly latestRunId: RunId | null;
  readonly latestRunCompletedAt: string | null;
  readonly latestRunRequestedAt: string | null;
  readonly usageLimitResetAt: string | null;
  readonly archivedAt: string | null;
  readonly settledOverride: 'settled' | null;
  readonly hasPendingRuntimeRequest: boolean;
  readonly limitRecovery: LimitRecoveryState | null;
  readonly refusedContinuationOfRunId: RunId | null;
  readonly snoozedUntil: string | null;
  readonly updatedAt: string;
}

export function limitRecoveryCommand(
  thread: LimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationCommand | null {
  if (
    thread.status !== 'failed' ||
    thread.lastErrorClass !== 'usage_limit' ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === 'settled' ||
    thread.hasPendingRuntimeRequest
  ) {
    return null;
  }
  const resetMs = Date.parse(thread.usageLimitResetAt);
  const completedRef =
    Date.parse(thread.latestRunCompletedAt ?? thread.latestRunRequestedAt ?? thread.updatedAt) || 0;
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (!Number.isFinite(resetMs) || resetMs <= completedRef) {
    return null;
  }
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    const resumes =
      autoResume ||
      (recovery?.autoResume === true && recovery.runId === thread.refusedContinuationOfRunId);
    if (!resumes && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: 'thread.metadata.update',
      commandId: `limit-arm:${identity}`,
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume: resumes,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && Date.parse(thread.snoozedUntil) > nowMs)
  ) {
    return null;
  }
  const deliveryIdentity = `${identity}:${recovery.requestId ?? 'legacy'}`;
  return {
    type: 'message.dispatch',
    commandId: `limit-resume:${deliveryIdentity}`,
    messageId: `limit-resume:${deliveryIdentity}`,
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: 'Continue where you left off.',
    attachments: [],
    dispatchMode: { type: 'start_immediately' },
    createdBy: 'agent',
    creationSource: 'server',
  };
}
