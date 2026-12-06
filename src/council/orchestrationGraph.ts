import type {
  AgentTurnEntry,
  BoardMessage,
  CouncilMember,
  CouncilSession,
  EvidenceRecord,
} from './types';

export type OrchestrationEventKind = 'dispatch' | 'done' | 'handoff' | 'flag' | 'alert';

export type OrchestrationPipeKind = 'dispatch' | 'done' | 'evidence' | 'handoff' | 'flag';

export type OrchestrationPipeLane =
  | 'tier0-to-tier1'
  | 'tier1-to-tier0'
  | 'tier1-to-tier2'
  | 'tier0-to-tier2'
  | 'tier2-peer';

export type NodeVisualTone = 'working' | 'done' | 'flagged' | 'stalled' | 'queued' | 'stopped';

export interface OrchestrationStepEvent {
  id: string;
  seq: number;
  from: string;
  to: string;
  targets: string[];
  kind: OrchestrationEventKind;
  channel: string;
  actionSummary: string;
  excerpt: string;
  fullText: string;
  timestamp: string;
}

export interface OrchestrationNodeState {
  id: string;
  member: CouncilMember;
  tier: 0 | 1 | 2 | 3;
  coordinatorPrompt: string;
  promptLabel: string;
  dispatchSeq: number | null;
  dispatchTimestamp: string | null;
  statusLabel: string;
  activityLine: string;
  metricLabel: string;
  evidenceCount: number;
  sources: EvidenceRecord[];
  recentTurns: AgentTurnEntry[];
  latestBoardPost: BoardMessage | null;
  hasReportedDone: boolean;
  isDispatched: boolean;
  hasAuditFlag: boolean;
  tone: NodeVisualTone;
  currentAction?: string;
  handoffStatus?: 'assigned' | 'working' | 'submitted' | 'integrated';
  lastSearchQuery?: string;
  lastThought?: string;
}

export interface OrchestrationPipe {
  id: string;
  from: string;
  to: string;
  kind: OrchestrationPipeKind;
  lane: OrchestrationPipeLane;
  seq: number | null;
  isActivePulse: boolean;
  isCompleted: boolean;
}

export interface OrchestrationSnapshot {
  coordinator: OrchestrationNodeState | null;
  tier1Nodes: OrchestrationNodeState[];
  tier2Nodes: OrchestrationNodeState[];
  observers: OrchestrationNodeState[];
  allNodes: OrchestrationNodeState[];
  pipes: OrchestrationPipe[];
  timeline: OrchestrationStepEvent[];
  activeEvent: OrchestrationStepEvent | null;
  asOfSeq: number | null;
  isReplayMode: boolean;
  isPipelineLive: boolean;
  activeCount: number;
  doneCount: number;
  evidenceCount: number;
  defaultSelectedId: string;
}

function truncateLine(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function stripMentionsPrefix(text: string): string {
  return text
    .replace(/^(@[a-z0-9_-]+\s+)+/i, '')
    .replace(/^\[(done|stall|quota)\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isCrypticStatusText(text: string | undefined): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  return /^waiting\s+(after|since|for)\s*#?\d+/i.test(trimmed) || /^idle$/i.test(trimmed);
}

function classifyBoardEvent(post: BoardMessage, membersMap: Map<string, CouncilMember>): OrchestrationEventKind {
  if (post.isStall || post.isQuota) return 'alert';
  const authorRole = membersMap.get(post.author)?.role;
  const lower = post.text.toLowerCase();
  if (
    authorRole === 'auditor' &&
    (lower.includes('flag') ||
      lower.includes('unsupported') ||
      lower.includes('contradict') ||
      lower.includes('need') ||
      lower.includes('verify'))
  ) {
    return 'flag';
  }
  if (post.isDone) return 'done';
  if (post.author === 'coordinator') return 'dispatch';
  return 'handoff';
}

function describeBoardEvent(
  post: BoardMessage,
  kind: OrchestrationEventKind,
  targets: string[],
): string {
  const cleaned = stripMentionsPrefix(post.text);
  const targetLabel = targets.length > 0 ? targets.join(', ') : `#${post.channel}`;
  if (kind === 'dispatch') {
    return `Dispatched brief to ${targetLabel}`;
  }
  if (kind === 'done') {
    return cleaned ? truncateLine(cleaned, 86) : `Reported completion to ${targetLabel}`;
  }
  if (kind === 'flag') {
    return cleaned ? truncateLine(cleaned, 86) : `Flagged verification item for ${targetLabel}`;
  }
  if (kind === 'alert') {
    return cleaned ? truncateLine(cleaned, 86) : `System alert posted to ${targetLabel}`;
  }
  return cleaned ? truncateLine(cleaned, 86) : `Handed off update to ${targetLabel}`;
}

export function buildOrchestrationTimeline(session: CouncilSession): OrchestrationStepEvent[] {
  const membersMap = new Map(session.members.map((m) => [m.name, m]));
  const visibleNames = new Set(session.members.map((m) => m.name));

  return [...session.board]
    .filter((b) => b.author !== 'user' && b.author !== 'narrator')
    .sort((a, b) => a.seq - b.seq)
    .map((post) => {
      const kind = classifyBoardEvent(post, membersMap);
      const validMentions = post.mentions.filter(
        (m) => m !== post.author && visibleNames.has(m),
      );
      const targets =
        validMentions.length > 0
          ? validMentions
          : post.isAll
            ? session.members
                .filter((m) => m.name !== post.author && m.role !== 'monitor' && m.role !== 'narrator')
                .map((m) => m.name)
            : post.isDone && post.author !== 'coordinator'
              ? ['coordinator']
              : [];

      const primaryTarget = targets[0] || (post.isAll ? 'all' : `#${post.channel}`);
      const cleaned = stripMentionsPrefix(post.text);

      return {
        id: `step-${post.seq}`,
        seq: post.seq,
        from: post.author,
        to: primaryTarget,
        targets,
        kind,
        channel: post.channel,
        actionSummary: describeBoardEvent(post, kind, targets),
        excerpt: truncateLine(cleaned || post.text, 118),
        fullText: post.text,
        timestamp: post.timestamp,
      };
    });
}

function findCoordinatorDispatch(
  member: CouncilMember,
  session: CouncilSession,
  visibleBoard: BoardMessage[],
): { prompt: string; label: string; seq: number | null; timestamp: string | null } {
  if (member.role === 'coordinator') {
    const firstUserChat = session.chat.find((c) => c.role === 'user');
    return {
      prompt: session.researchBrief || firstUserChat?.text || member.brief,
      label: 'Research Mandate Received by Coordinator',
      seq: visibleBoard.find((b) => b.author === 'coordinator')?.seq ?? null,
      timestamp: session.createdAt,
    };
  }

  const directMention = visibleBoard.find(
    (b) =>
      b.author === 'coordinator' &&
      (b.mentions.includes(member.name) ||
        b.text.toLowerCase().includes(`@${member.name.toLowerCase()}`)),
  );
  if (directMention) {
    return {
      prompt: directMention.text,
      label: `Prompt Dispatched by Coordinator (#${directMention.seq})`,
      seq: directMention.seq,
      timestamp: directMention.timestamp,
    };
  }

  const anyMention = visibleBoard.find(
    (b) =>
      b.author === member.addedBy &&
      (b.mentions.includes(member.name) || b.isAll),
  );
  if (anyMention && member.brief.length < anyMention.text.length) {
    return {
      prompt: anyMention.text,
      label: `Directive Dispatched by ${anyMention.author} (#${anyMention.seq})`,
      seq: anyMention.seq,
      timestamp: anyMention.timestamp,
    };
  }

  return {
    prompt: member.brief,
    label: `Spawn Brief Assigned by ${member.addedBy || 'coordinator'}`,
    seq: null,
    timestamp: member.addedAt,
  };
}

function computeMetricLabel(
  member: CouncilMember,
  memberEvidence: EvidenceRecord[],
  session: CouncilSession,
): string {
  if (member.role === 'coordinator') {
    const subCount = session.members.filter(
      (m) => m.role !== 'coordinator' && m.role !== 'monitor' && m.role !== 'narrator',
    ).length;
    return `${subCount} piece${subCount === 1 ? '' : 's'} · ${session.evidence.length} sources`;
  }
  if (member.role === 'scout' || member.role === 'extractor' || member.role === 'strategist') {
    const deepCount = memberEvidence.filter((e) => (e.pageWordCount || 0) > 0).length;
    if (deepCount > 0) {
      return `${memberEvidence.length} sources · ${deepCount} read`;
    }
    return `${memberEvidence.length} source${memberEvidence.length === 1 ? '' : 's'}`;
  }
  if (member.role === 'author') {
    const ownedSections = session.sections.filter((s) => s.owner === member.name);
    const ownedWords = ownedSections.reduce((acc, s) => acc + (s.wordCount || 0), 0);
    const words = ownedWords || session.report.wordCount || 0;
    if (ownedSections.length > 0) {
      return `${ownedSections.length} sec · ${words.toLocaleString()}w`;
    }
    return `${words.toLocaleString()} words`;
  }
  if (member.role === 'auditor') {
    const verified = session.citations.filter((c) => c.verdict === 'verified').length;
    return `${verified}/${session.citations.length} verified`;
  }
  if (member.role === 'monitor') {
    return `${session.monitor.tickCount} tick${session.monitor.tickCount === 1 ? '' : 's'}`;
  }
  return `synced #${session.view.as_of_seq}`;
}

function buildHumanActivity(
  member: CouncilMember,
  tone: NodeVisualTone,
  session: CouncilSession,
  memberEvidence: EvidenceRecord[],
  latestBoardPost: BoardMessage | null,
  activeEvent: OrchestrationStepEvent | null,
  isReplayMode: boolean,
): { statusLabel: string; activityLine: string } {

  if (isReplayMode && activeEvent) {
    if (activeEvent.from === member.name) {
      if (activeEvent.kind === 'dispatch') {
        return {
          statusLabel: 'Dispatching',
          activityLine: truncateLine(activeEvent.actionSummary, 84),
        };
      }
      if (activeEvent.kind === 'flag') {
        return {
          statusLabel: 'Flagged review',
          activityLine: truncateLine(activeEvent.excerpt, 84),
        };
      }
      if (activeEvent.kind === 'done') {
        return {
          statusLabel: 'Completed',
          activityLine: truncateLine(activeEvent.excerpt, 84),
        };
      }
    }
    if (activeEvent.targets.includes(member.name) && activeEvent.kind === 'dispatch') {
      return {
        statusLabel: 'Executing brief',
        activityLine: truncateLine(activeEvent.excerpt, 84),
      };
    }
    if (activeEvent.targets.includes(member.name) && activeEvent.kind === 'flag') {
      return {
        statusLabel: 'Needs revision',
        activityLine: truncateLine(activeEvent.excerpt, 84),
      };
    }
  }

  if (tone === 'working') {
    if (!isReplayMode) {
      const fromNow = session.view.now?.[member.name]?.trim();
      if (!isCrypticStatusText(fromNow)) {
        return { statusLabel: 'Running live', activityLine: truncateLine(fromNow!, 86) };
      }
      const lastTurn = member.conversation[member.conversation.length - 1];
      if (lastTurn) {
        const label = lastTurn.toolName ? `${lastTurn.toolName}: ${lastTurn.text}` : lastTurn.text;
        return { statusLabel: 'Running live', activityLine: truncateLine(label, 86) };
      }
    }
    if (latestBoardPost) {
      return {
        statusLabel: isReplayMode ? 'Active' : 'Running live',
        activityLine: truncateLine(stripMentionsPrefix(latestBoardPost.text), 86),
      };
    }
    return {
      statusLabel: isReplayMode ? 'Active' : 'Running live',
      activityLine: truncateLine(member.brief || `Executing ${member.title.toLowerCase()}`, 86),
    };
  }

  if (tone === 'stalled') {
    return {
      statusLabel: 'Stalled',
      activityLine: member.lastError
        ? truncateLine(member.lastError, 86)
        : 'No progress since last check; awaiting monitor reping',
    };
  }

  if (tone === 'flagged') {
    const needsReview = session.citations.filter((c) => c.verdict !== 'verified');
    if (member.role === 'auditor') {
      return {
        statusLabel: `${needsReview.length || 1} flagged`,
        activityLine:
          latestBoardPost
            ? truncateLine(stripMentionsPrefix(latestBoardPost.text), 86)
            : `Audited ${session.citations.length} claims; flagged ${needsReview.length} for follow-up`,
      };
    }
    return {
      statusLabel: 'Audit note',
      activityLine:
        latestBoardPost
          ? truncateLine(stripMentionsPrefix(latestBoardPost.text), 86)
          : 'Citation verification follow-up requested by auditor',
    };
  }

  if (tone === 'done') {
    if (member.role === 'coordinator') {
      return {
        statusLabel: 'Complete',
        activityLine: `Synthesized ${session.evidence.length} sources across ${session.sections.length || 1} manuscript tracks`,
      };
    }
    if (member.role === 'scout' || member.role === 'extractor' || member.role === 'strategist') {
      if (memberEvidence.length > 0) {
        const primaryDomains = Array.from(
          new Set(
            memberEvidence
              .map((e) => {
                try {
                  return new URL(e.url).hostname.replace(/^www\./, '');
                } catch {
                  return '';
                }
              })
              .filter(Boolean),
          ),
        ).slice(0, 3);
        return {
          statusLabel: 'Completed',
          activityLine:
            primaryDomains.length > 0
              ? `Indexed ${memberEvidence.length} sources (${primaryDomains.join(', ')})`
              : `Indexed ${memberEvidence.length} primary sources and reported done`,
        };
      }
      if (latestBoardPost) {
        return {
          statusLabel: 'Completed',
          activityLine: truncateLine(stripMentionsPrefix(latestBoardPost.text), 86),
        };
      }
      return { statusLabel: 'Completed', activityLine: 'Research track completed' };
    }
    if (member.role === 'author') {
      const owned = session.sections.filter((s) => s.owner === member.name);
      if (owned.length > 0) {
        return {
          statusLabel: 'Draft submitted',
          activityLine: `Drafted ${owned.map((s) => s.title).slice(0, 2).join(' & ')}`,
        };
      }
      return {
        statusLabel: 'Draft submitted',
        activityLine: latestBoardPost
          ? truncateLine(stripMentionsPrefix(latestBoardPost.text), 86)
          : 'Manuscript section drafted and submitted',
      };
    }
    if (member.role === 'auditor') {
      const verified = session.citations.filter((c) => c.verdict === 'verified').length;
      return {
        statusLabel: 'Audit complete',
        activityLine: `Verified ${verified} of ${session.citations.length} cited manuscript claims`,
      };
    }
    return {
      statusLabel: 'Completed',
      activityLine: latestBoardPost
        ? truncateLine(stripMentionsPrefix(latestBoardPost.text), 86)
        : member.title,
    };
  }

  if (tone === 'stopped') {
    return { statusLabel: 'Stopped', activityLine: 'Halted before completion' };
  }

  const fromNow = session.view.now?.[member.name]?.trim();
  if (!isReplayMode && !isCrypticStatusText(fromNow)) {
    return { statusLabel: 'Ready', activityLine: truncateLine(fromNow!, 86) };
  }
  if (member.role === 'coordinator') {
    return {
      statusLabel: 'Orchestrating',
      activityLine: truncateLine(session.view.headline || member.title, 86),
    };
  }
  return {
    statusLabel: isReplayMode ? 'Queued' : 'Standby',
    activityLine: isReplayMode ? 'Awaiting Coordinator dispatch' : member.title,
  };
}

export function buildOrchestrationSnapshot(
  session: CouncilSession,
  asOfSeq?: number | null,
): OrchestrationSnapshot {
  const timeline = buildOrchestrationTimeline(session);
  const maxSeq = timeline.length > 0 ? timeline[timeline.length - 1].seq : session.boardSeq;
  const isReplayMode = typeof asOfSeq === 'number' && asOfSeq >= 0;
  const effectiveSeq = isReplayMode ? asOfSeq : maxSeq;

  const visibleBoard = session.board.filter((b) => b.seq <= effectiveSeq);
  const visibleTimeline = timeline.filter((ev) => ev.seq <= effectiveSeq);
  const activeEvent =
    visibleTimeline.length > 0 ? visibleTimeline[visibleTimeline.length - 1] : null;

  const isPipelineLive =
    !isReplayMode &&
    (session.orchestrationStage === 'planning' ||
      session.orchestrationStage === 'researching' ||
      session.orchestrationStage === 'synthesizing' ||
      session.members.some((m) => m.state === 'working'));

  const coordinatorMember =
    session.members.find((m) => m.role === 'coordinator') || session.members[0] || null;

  const researchMembers = session.members.filter(
    (m) =>
      m.name !== coordinatorMember?.name &&
      (m.role === 'scout' || m.role === 'extractor' || m.role === 'strategist'),
  );
  const synthesisMembers = session.members.filter(
    (m) =>
      m.name !== coordinatorMember?.name &&
      (m.role === 'author' || m.role === 'auditor'),
  );
  const observerMembers = session.members.filter(
    (m) =>
      m.name !== coordinatorMember?.name &&
      (m.role === 'monitor' || m.role === 'narrator'),
  );

  const flaggedTargets = new Set<string>();
  let auditorPostedFlag = false;
  for (const ev of visibleTimeline) {
    if (ev.kind === 'flag') {
      auditorPostedFlag = true;
      ev.targets.forEach((t) => flaggedTargets.add(t));
    }
  }

  const buildNodeState = (
    member: CouncilMember,
    tier: 0 | 1 | 2 | 3,
  ): OrchestrationNodeState => {
    const memberEvidence = session.evidence.filter((e) => e.retrievedBy === member.name);
    const displaySources =
      memberEvidence.length > 0
        ? memberEvidence.slice(0, 14)
        : member.role === 'coordinator' || member.role === 'author'
          ? session.evidence.slice(0, 14)
          : [];

    const memberBoardPosts = visibleBoard.filter((b) => b.author === member.name);
    const latestBoardPost = memberBoardPosts[memberBoardPosts.length - 1] ?? null;
    const hasReportedDone = memberBoardPosts.some((b) => b.isDone);
    const dispatch = findCoordinatorDispatch(member, session, visibleBoard);

    const wasMentionedByAny = visibleTimeline.some(
      (ev) => ev.targets.includes(member.name) || ev.from === member.name,
    );
    const isDispatched =
      tier === 0 ||
      !isReplayMode ||
      dispatch.seq !== null ||
      wasMentionedByAny ||
      memberBoardPosts.length > 0;

    const hasAuditFlag =
      flaggedTargets.has(member.name) || (member.role === 'auditor' && auditorPostedFlag);

    let tone: NodeVisualTone = 'queued';
    if (isReplayMode) {
      const isFiringNow =
        activeEvent !== null &&
        (activeEvent.from === member.name ||
          (activeEvent.kind === 'dispatch' && activeEvent.targets.includes(member.name)));
      if (isFiringNow && activeEvent.kind === 'flag') {
        tone = 'flagged';
      } else if (isFiringNow && activeEvent.kind === 'dispatch') {
        tone = 'working';
      } else if (hasAuditFlag && member.role === 'auditor' && activeEvent?.kind === 'flag') {
        tone = 'flagged';
      } else if (hasReportedDone || (tier === 0 && effectiveSeq >= maxSeq && session.status === 'done')) {
        tone = hasAuditFlag && member.role !== 'coordinator' ? 'flagged' : 'done';
      } else if (isDispatched) {
        tone = tier === 0 ? 'working' : 'working';
      } else {
        tone = 'queued';
      }
    } else {
      if (member.state === 'working') {
        tone = 'working';
      } else if (member.state === 'stalled') {
        tone = 'stalled';
      } else if (member.state === 'stopped' || member.state === 'killed') {
        tone = 'stopped';
      } else if (
        member.role === 'auditor' &&
        (auditorPostedFlag || session.citations.some((c) => c.verdict !== 'verified'))
      ) {
        tone = 'flagged';
      } else if (hasReportedDone || (tier === 0 && session.status === 'done')) {
        tone = 'done';
      } else if (tier === 0 && isPipelineLive) {
        tone = 'working';
      } else {
        tone = 'queued';
      }
    }

    const { statusLabel, activityLine } = buildHumanActivity(
      member,
      tone,
      session,
      memberEvidence,
      latestBoardPost,
      activeEvent,
      isReplayMode,
    );

    const memberActivities = (session.liveActivities ?? []).filter(
      (a) => a.agentName === member.name,
    );
    const latestActivity = memberActivities[memberActivities.length - 1];
    const latestSearchAct = [...memberActivities].reverse().find((a) => a.kind === 'search' && a.searchQuery);
    const latestThoughtAct = [...memberActivities].reverse().find((a) => a.thoughtText);

    const currentAction =
      member.currentAction ||
      (latestActivity?.status === 'running' ? latestActivity.title : undefined) ||
      (tone === 'working' ? activityLine : undefined);
    const handoffStatus =
      member.handoffStatus ||
      (memberActivities.some((a) => a.kind === 'handoff_report')
        ? session.status === 'done'
          ? 'integrated'
          : 'submitted'
        : tone === 'working'
          ? 'working'
          : hasReportedDone
            ? session.status === 'done'
              ? 'integrated'
              : 'submitted'
            : isDispatched && tier > 0
              ? 'assigned'
              : undefined);

    return {
      id: member.name,
      member,
      tier,
      coordinatorPrompt: dispatch.prompt,
      promptLabel: dispatch.label,
      dispatchSeq: dispatch.seq,
      dispatchTimestamp: dispatch.timestamp,
      statusLabel,
      activityLine: currentAction && tone === 'working' ? truncateLine(currentAction, 110) : activityLine,
      metricLabel: computeMetricLabel(member, memberEvidence, session),
      evidenceCount: memberEvidence.length,
      sources: displaySources,
      recentTurns: member.conversation.slice(-8),
      latestBoardPost,
      hasReportedDone,
      isDispatched,
      hasAuditFlag,
      tone,
      ...(currentAction ? { currentAction } : {}),
      ...(handoffStatus ? { handoffStatus } : {}),
      ...(member.lastSearchQuery || latestSearchAct?.searchQuery
        ? { lastSearchQuery: member.lastSearchQuery || latestSearchAct?.searchQuery }
        : {}),
      ...(member.lastThought || latestThoughtAct?.thoughtText
        ? { lastThought: member.lastThought || latestThoughtAct?.thoughtText }
        : {}),
    };
  };

  const coordinator = coordinatorMember ? buildNodeState(coordinatorMember, 0) : null;
  const tier1Nodes = researchMembers.map((m) => buildNodeState(m, 1));
  const tier2Nodes = synthesisMembers.map((m) => buildNodeState(m, 2));
  const observers = observerMembers.map((m) => buildNodeState(m, 3));
  const allNodes = [
    ...(coordinator ? [coordinator] : []),
    ...tier1Nodes,
    ...tier2Nodes,
    ...observers,
  ];
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));

  const pipes: OrchestrationPipe[] = [];
  const pipeKeys = new Set<string>();

  const addPipe = (pipe: OrchestrationPipe) => {
    if (pipeKeys.has(pipe.id)) return;
    pipeKeys.add(pipe.id);
    pipes.push(pipe);
  };

  if (coordinator) {

    for (const scout of tier1Nodes) {
      if (isReplayMode && !scout.isDispatched) continue;
      const isFiringDispatch =
        activeEvent?.kind === 'dispatch' &&
        activeEvent.from === coordinator.id &&
        activeEvent.targets.includes(scout.id);

      addPipe({
        id: `dispatch:${coordinator.id}->${scout.id}`,
        from: coordinator.id,
        to: scout.id,
        kind: 'dispatch',
        lane: 'tier0-to-tier1',
        seq: scout.dispatchSeq,
        isActivePulse: Boolean(isFiringDispatch || scout.tone === 'working'),
        isCompleted: scout.hasReportedDone,
      });

      if (scout.hasReportedDone) {
        const doneEv = visibleTimeline.find((e) => e.from === scout.id && e.kind === 'done');
        const isFiringDone = activeEvent?.id === doneEv?.id;
        addPipe({
          id: `done:${scout.id}->${coordinator.id}`,
          from: scout.id,
          to: coordinator.id,
          kind: 'done',
          lane: 'tier1-to-tier0',
          seq: doneEv?.seq ?? null,
          isActivePulse: Boolean(
            isFiringDone ||
              (!isReplayMode && session.orchestrationStage === 'synthesizing'),
          ),
          isCompleted: true,
        });
      }
    }

    if (tier1Nodes.length === 0) {
      for (const t2 of tier2Nodes) {
        if (isReplayMode && !t2.isDispatched) continue;
        addPipe({
          id: `dispatch:${coordinator.id}->${t2.id}`,
          from: coordinator.id,
          to: t2.id,
          kind: 'dispatch',
          lane: 'tier0-to-tier2',
          seq: t2.dispatchSeq,
          isActivePulse: t2.tone === 'working',
          isCompleted: t2.hasReportedDone,
        });
      }
    }
  }

  const completedScouts = tier1Nodes.filter((s) => s.hasReportedDone || !isReplayMode);
  const authorTargets = tier2Nodes.filter((n) => n.member.role === 'author');
  const mergeTargets = authorTargets.length > 0 ? authorTargets : tier2Nodes;

  if (completedScouts.length > 0 && mergeTargets.length > 0) {
    const anyTier2Active = mergeTargets.some((n) => n.isDispatched);
    if (!isReplayMode || anyTier2Active) {
      for (const scout of completedScouts) {
        for (const target of mergeTargets) {
          if (isReplayMode && !target.isDispatched) continue;
          const isFiringToAuthor =
            activeEvent !== null &&
            (activeEvent.targets.includes(target.id) || activeEvent.from === target.id);
          addPipe({
            id: `evidence:${scout.id}->${target.id}`,
            from: scout.id,
            to: target.id,
            kind: 'evidence',
            lane: 'tier1-to-tier2',
            seq: target.dispatchSeq,
            isActivePulse: Boolean(
              isFiringToAuthor ||
                target.tone === 'working' ||
                (!isReplayMode && session.orchestrationStage === 'synthesizing'),
            ),
            isCompleted: target.hasReportedDone,
          });
        }
      }
    }
  }

  for (const ev of visibleTimeline) {
    const src = nodeMap.get(ev.from);
    if (!src || src.tier !== 2) continue;
    for (const targetName of ev.targets) {
      const dst = nodeMap.get(targetName);
      if (!dst || dst.tier !== 2 || dst.id === src.id) continue;
      const pipeKind: OrchestrationPipeKind =
        ev.kind === 'flag' ? 'flag' : ev.kind === 'done' ? 'done' : 'handoff';
      addPipe({
        id: `${pipeKind}:${src.id}->${dst.id}`,
        from: src.id,
        to: dst.id,
        kind: pipeKind,
        lane: 'tier2-peer',
        seq: ev.seq,
        isActivePulse: activeEvent?.id === ev.id || pipeKind === 'flag',
        isCompleted: pipeKind === 'done',
      });
    }
  }

  const subNodes = [...tier1Nodes, ...tier2Nodes];
  const activeCount = [coordinator, ...subNodes].filter((n) => n && n.tone === 'working').length;
  const doneCount = subNodes.filter((n) => n.hasReportedDone).length;

  const workingSub = subNodes.find((n) => n.tone === 'working');
  const flaggedNode = subNodes.find((n) => n.tone === 'flagged');
  const defaultSelectedId =
    workingSub?.id ||
    flaggedNode?.id ||
    tier1Nodes[0]?.id ||
    tier2Nodes[0]?.id ||
    coordinator?.id ||
    '';

  return {
    coordinator,
    tier1Nodes,
    tier2Nodes,
    observers,
    allNodes,
    pipes,
    timeline,
    activeEvent,
    asOfSeq: isReplayMode ? effectiveSeq : null,
    isReplayMode,
    isPipelineLive,
    activeCount,
    doneCount,
    evidenceCount: session.evidence.length,
    defaultSelectedId,
  };
}
