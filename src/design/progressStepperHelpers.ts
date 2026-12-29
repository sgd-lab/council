export type StepperStageStatus = 'completed' | 'active' | 'pending' | 'error';

export interface ProgressStepperStage {
  id: string;
  label: string;
  shortLabel?: string;
  detail?: string;
  status: StepperStageStatus;
  durationLabel?: string;
  meta?: string;
  clickable?: boolean;
}

export interface CouncilActivityLike {
  id?: string;
  kind?: string;
  title?: string;
  detail?: string;
  agentName?: string;
  status?: 'running' | 'completed' | 'error' | string;
}

export interface CouncilMemberLike {
  role?: string;
  name?: string;
  status?: string;
}

export interface DeriveCouncilStepperInput {
  activities: ReadonlyArray<CouncilActivityLike>;
  members?: ReadonlyArray<CouncilMemberLike>;
  isRunning: boolean;
  orchestrationStage?: string | null;
}

export interface StormDagNodeLike {
  id: string;
  status?: string;
}

export interface DeriveStormStepperInput {
  stateMachineState?: string | null;
  dagNodes?: ReadonlyArray<StormDagNodeLike>;
  optimisticAborted?: boolean;
}

export interface DeriveDraftAuditStepperInput {
  auditStatus?: string | null;
  preflightStreaming?: boolean;
  streaming?: boolean;
  totalSources?: number;
  resolvedSources?: number;
  completedCitations?: number;
  totalCitations?: number;
  hasSession?: boolean;
}

export interface StickyChromeBudgetResult {
  topBarPx: number;
  bottomDockPx: number;
  viewportHeightPx: number;
  totalPx: number;
  ratioPct: number;
  maxAllowedPct: number;
  withinBudget: boolean;
}

export function formatStepperElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function classifyCouncilPhase(text: string): number {
  if (!text) return -1;
  if (
    /synth|final|report|assembl|publish|conclud|deliver|writeup|reconcil/.test(
      text,
    )
  ) {
    return 4;
  }
  if (
    /critiq|review|audit|verif|disagree|fact|skeptic|cross-exam|check/.test(
      text,
    )
  ) {
    return 3;
  }
  if (
    /draft|writ|compo|apply|edit|chart|table|matrix|create|generat|build/.test(
      text,
    )
  ) {
    return 2;
  }
  if (
    /search|research|fetch|source|read|retriev|librar|paper|pubmed|arxiv|openalex|scholar|web|ground/.test(
      text,
    )
  ) {
    return 1;
  }
  if (/plan|decompos|frame|scop|route|init|prepar|brief|prompt/.test(text)) {
    return 0;
  }
  return -1;
}

/**
 * Derives an ordered 5-stage live progress stepper for multi-agent Council runs.
 * Stages: Plan -> Research -> Draft -> Critique -> Synthesize.
 */
export function deriveCouncilStepperStages(
  input: DeriveCouncilStepperInput,
): ProgressStepperStage[] {
  const baseDefs: ReadonlyArray<{ id: string; label: string; shortLabel: string }> = [
    { id: 'plan', label: 'Plan', shortLabel: 'Plan' },
    { id: 'research', label: 'Research', shortLabel: 'Research' },
    { id: 'draft', label: 'Draft', shortLabel: 'Draft' },
    { id: 'critique', label: 'Critique', shortLabel: 'Critique' },
    { id: 'synthesize', label: 'Synthesize', shortLabel: 'Synthesize' },
  ];

  const activities = input.activities ?? [];
  const members = input.members ?? [];
  const stageHint = classifyCouncilPhase(normalizeText(input.orchestrationStage));

  const stageCounts = [0, 0, 0, 0, 0];
  const stageRunning = [false, false, false, false, false];
  const stageError = [false, false, false, false, false];
  const stageLatestDetail: Array<string | undefined> = [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ];

  let highestTouched = stageHint;

  for (const act of activities) {
    const combined = `${normalizeText(act.kind)} ${normalizeText(act.title)} ${normalizeText(act.detail)} ${normalizeText(act.agentName)}`;
    let idx = classifyCouncilPhase(combined);
    if (idx < 0) {
      idx = stageHint >= 0 ? stageHint : 1;
    }
    stageCounts[idx] += 1;
    if (act.title) {
      stageLatestDetail[idx] = act.title;
    }
    if (act.status === 'running') {
      stageRunning[idx] = true;
    }
    if (act.status === 'error') {
      stageError[idx] = true;
    }
    if (idx > highestTouched) {
      highestTouched = idx;
    }
  }

  for (const member of members) {
    const combined = `${normalizeText(member.role)} ${normalizeText(member.name)}`;
    const idx = classifyCouncilPhase(combined);
    if (idx >= 0) {
      const mStatus = normalizeText(member.status);
      if (mStatus === 'working' || mStatus === 'running' || mStatus === 'active') {
        stageRunning[idx] = true;
      }
      if (mStatus === 'error' || mStatus === 'failed') {
        stageError[idx] = true;
      }
      if (idx > highestTouched) {
        highestTouched = idx;
      }
    }
  }

  // Determine the current active index when running.
  let activeIdx = -1;
  if (input.isRunning) {
    for (let i = baseDefs.length - 1; i >= 0; i -= 1) {
      if (stageRunning[i]) {
        activeIdx = i;
        break;
      }
    }
    if (activeIdx < 0) {
      activeIdx = stageHint >= 0 ? stageHint : Math.max(0, highestTouched);
    }
  }

  const hasAnySignal = activities.length > 0 || members.length > 0 || stageHint >= 0;

  return baseDefs.map((def, idx) => {
    let status: StepperStageStatus = 'pending';

    if (input.isRunning) {
      if (stageError[idx] && idx === activeIdx) {
        status = 'error';
      } else if (idx < activeIdx) {
        status = stageError[idx] ? 'error' : 'completed';
      } else if (idx === activeIdx) {
        status = 'active';
      } else {
        status = 'pending';
      }
    } else if (hasAnySignal) {
      if (stageError[idx]) {
        status = 'error';
      } else if (idx <= Math.max(highestTouched, stageHint)) {
        status = 'completed';
      } else {
        status = 'pending';
      }
    }

    const count = stageCounts[idx];
    return {
      id: def.id,
      label: def.label,
      shortLabel: def.shortLabel,
      detail: stageLatestDetail[idx],
      status,
      meta: count > 0 ? `${count}` : undefined,
    };
  });
}

/**
 * Derives an ordered 4-stage progress stepper for STORM DAG orchestration.
 * Stages: Prepare -> Decompose -> Critique -> Synthesize.
 */
export function deriveStormStepperStages(
  input: DeriveStormStepperInput,
): ProgressStepperStage[] {
  const fsm = normalizeText(input.stateMachineState).toUpperCase();
  const dagNodes = input.dagNodes ?? [];
  const completedNodes = dagNodes.filter((n) => n.status === 'completed').length;
  const totalNodes = dagNodes.length;
  const failedNodes = dagNodes.filter((n) => n.status === 'failed').length;

  const isAborted = Boolean(input.optimisticAborted) || fsm === 'ABORTED';
  const isFailed = fsm === 'FAILED';

  const stages: Array<{ id: string; label: string; shortLabel: string; meta?: string }> = [
    { id: 'prepare', label: 'Prepare', shortLabel: 'Prep' },
    {
      id: 'decompose',
      label: 'Decompose',
      shortLabel: 'Tasks',
      meta: totalNodes > 0 ? `${completedNodes}/${totalNodes}` : undefined,
    },
    { id: 'critique', label: 'Critique', shortLabel: 'Critique' },
    { id: 'synthesize', label: 'Synthesize', shortLabel: 'Synth' },
  ];

  const resolveIndex = (): { idx: number; doneAll: boolean; erroredAt: number } => {
    if (fsm === 'COMPLETED') {
      return { idx: 4, doneAll: true, erroredAt: -1 };
    }
    if (isAborted || isFailed) {
      const errorStage =
        fsm === 'SYNTHESIZING'
          ? 3
          : fsm === 'CRITIQUING'
            ? 2
            : totalNodes > 0
              ? 1
              : 0;
      return { idx: errorStage, doneAll: false, erroredAt: errorStage };
    }
    if (fsm === 'SYNTHESIZING') return { idx: 3, doneAll: false, erroredAt: -1 };
    if (fsm === 'CRITIQUING') return { idx: 2, doneAll: false, erroredAt: -1 };
    if (fsm === 'DECOMPOSING' || fsm === 'RESEARCHING' || fsm === 'EXECUTING') {
      return { idx: 1, doneAll: false, erroredAt: -1 };
    }
    if (fsm === 'INIT' || fsm === 'PLANNING' || fsm === 'PREPARING') {
      return { idx: 0, doneAll: false, erroredAt: -1 };
    }
    if (totalNodes > 0) {
      if (completedNodes === totalNodes && failedNodes === 0) {
        return { idx: 3, doneAll: false, erroredAt: -1 };
      }
      return { idx: 1, doneAll: false, erroredAt: -1 };
    }
    return { idx: 0, doneAll: false, erroredAt: -1 };
  };

  const { idx: activeIdx, doneAll, erroredAt } = resolveIndex();

  return stages.map((stage, i) => {
    let status: StepperStageStatus = 'pending';
    if (doneAll) {
      status = 'completed';
    } else if (erroredAt >= 0) {
      if (i < erroredAt) status = 'completed';
      else if (i === erroredAt) status = 'error';
      else status = 'pending';
    } else if (i < activeIdx) {
      status = 'completed';
    } else if (i === activeIdx) {
      status = 'active';
    }

    return {
      id: stage.id,
      label: stage.label,
      shortLabel: stage.shortLabel,
      status,
      meta: stage.meta,
    };
  });
}

/**
 * Derives an ordered 3-stage workflow stepper for Draft Audit.
 * Stages: Intake -> Sources Preflight -> Claim Audit.
 */
export function deriveDraftAuditStepperStages(
  input: DeriveDraftAuditStepperInput,
): ProgressStepperStage[] {
  const statusStr = normalizeText(input.auditStatus);
  const totalSources = Math.max(0, input.totalSources ?? 0);
  const resolvedSources = Math.max(0, input.resolvedSources ?? 0);
  const totalCitations = Math.max(0, input.totalCitations ?? 0);
  const completedCitations = Math.max(0, input.completedCitations ?? 0);

  const hasSession = Boolean(input.hasSession) || statusStr.length > 0;
  const isPreflightRunning =
    Boolean(input.preflightStreaming) || statusStr === 'preflighting';
  const isPreflightDone =
    statusStr === 'preflight_ready' ||
    statusStr === 'running' ||
    statusStr === 'completed' ||
    statusStr === 'auditing';
  const isClaimsRunning =
    Boolean(input.streaming) || statusStr === 'running' || statusStr === 'auditing';
  const isClaimsDone = statusStr === 'completed';
  const isError = statusStr === 'error' || statusStr === 'failed';

  const intakeStatus: StepperStageStatus = !hasSession ? 'active' : 'completed';

  let preflightStatus: StepperStageStatus = 'pending';
  if (isPreflightRunning) preflightStatus = 'active';
  else if (isPreflightDone) preflightStatus = 'completed';
  else if (isError && !isClaimsDone && totalCitations === 0) preflightStatus = 'error';

  let claimsStatus: StepperStageStatus = 'pending';
  if (isClaimsDone) claimsStatus = 'completed';
  else if (isClaimsRunning) claimsStatus = 'active';
  else if (isError && isPreflightDone) claimsStatus = 'error';

  return [
    {
      id: 'intake',
      label: 'Manuscript Intake',
      shortLabel: 'Intake',
      status: intakeStatus,
      clickable: false,
    },
    {
      id: 'preflight',
      label: 'Sources Preflight',
      shortLabel: 'Sources',
      status: preflightStatus,
      meta: totalSources > 0 ? `${resolvedSources}/${totalSources}` : undefined,
      clickable: hasSession,
    },
    {
      id: 'claims',
      label: 'Claim Audit',
      shortLabel: 'Claims',
      status: claimsStatus,
      meta: totalCitations > 0 ? `${completedCitations}/${totalCitations}` : undefined,
      clickable: isPreflightDone || isClaimsRunning || isClaimsDone,
    },
  ];
}

/**
 * Validates that aggregate sticky chrome (floating top bar + floating mobile dock)
 * stays strictly within the <= 15% mobile viewport budget.
 */
export function computeStickyChromeRatio(
  topBarPx: number,
  bottomDockPx: number,
  viewportHeightPx: number,
  maxAllowedPct = 15,
): StickyChromeBudgetResult {
  const safeTop = Math.max(0, topBarPx);
  const safeBottom = Math.max(0, bottomDockPx);
  const safeViewport = Math.max(1, viewportHeightPx);
  const totalPx = safeTop + safeBottom;
  const ratioPct = Math.round((totalPx / safeViewport) * 1000) / 10;
  return {
    topBarPx: safeTop,
    bottomDockPx: safeBottom,
    viewportHeightPx: safeViewport,
    totalPx,
    ratioPct,
    maxAllowedPct,
    withinBudget: ratioPct <= maxAllowedPct,
  };
}
