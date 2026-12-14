import type {
  AgentActivityEvent,
  AgentTurnEntry,
  BoardMessage,
  CouncilMember,
  CouncilSession,
  NarratorAttentionItem,
  NarratorThread,
  NarratorView,
  NarratorWorkstream,
} from '../../src/council/types';
import {
  isMonitorName,
  isNarratorName,
  isSystemObserver,
  parseBoardAddressing,
  resolveWakeTargets,
  validateNarratorView,
  validateSafeSlug,
} from '../../src/council/protocol';
import {
  loadDefaultPrefs,
  saveDefaultPrefs,
} from '../workspaceStore';
import { nowIso, uid } from './engineUtils';

export interface BoardRuntimeCallbacks {
  broadcastSession: (session: CouncilSession, options?: { immediate?: boolean }) => void;
  ensureMonitorTimer: (councilId: string) => void;
  stopMonitorTimer: (councilId: string) => void;
  scheduleMemberWake: (councilId: string, memberName: string) => void;
}

let runtimeCallbacks: BoardRuntimeCallbacks | null = null;

export function setBoardRuntimeCallbacks(callbacks: BoardRuntimeCallbacks): void {
  runtimeCallbacks = callbacks;
}

export function recordLiveActivity(
  session: CouncilSession,
  input: Omit<AgentActivityEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: string },
): AgentActivityEvent {
  if (!Array.isArray(session.liveActivities)) {
    session.liveActivities = [];
  }
  const event: AgentActivityEvent = {
    id: input.id || uid('act'),
    timestamp: input.timestamp || nowIso(),
    agentName: input.agentName,
    role: input.role,
    model: input.model,
    kind: input.kind,
    status: input.status,
    title: input.title,
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
    ...(input.thoughtText !== undefined ? { thoughtText: input.thoughtText } : {}),
    ...(input.searchQuery !== undefined ? { searchQuery: input.searchQuery } : {}),
    ...(input.provider !== undefined ? { provider: input.provider } : {}),
    ...(input.sources !== undefined ? { sources: input.sources } : {}),
    ...(input.targetAgent !== undefined ? { targetAgent: input.targetAgent } : {}),
    ...(input.sectionSlug !== undefined ? { sectionSlug: input.sectionSlug } : {}),
    ...(input.wordCount !== undefined ? { wordCount: input.wordCount } : {}),
    ...(input.citationCount !== undefined ? { citationCount: input.citationCount } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
  };

  session.liveActivities.push(event);
  if (session.liveActivities.length > 80) {
    session.liveActivities = session.liveActivities.slice(-80);
  }

  const actor = session.members.find((m) => m.name === event.agentName);
  if (actor) {
    actor.currentAction = event.status === 'running' ? event.title : undefined;
    if (event.thoughtText) actor.lastThought = event.thoughtText.slice(0, 600);
    if (event.searchQuery) actor.lastSearchQuery = event.searchQuery.slice(0, 220);
    if (event.kind === 'handoff_report' && event.status === 'done') {
      actor.handoffStatus = 'submitted';
    } else if (event.status === 'running' && actor.role !== 'coordinator') {
      actor.handoffStatus = 'working';
    }
  }
  if (event.kind === 'delegation' && event.targetAgent) {
    const target = session.members.find((m) => m.name === event.targetAgent);
    if (target) {
      target.handoffStatus = 'assigned';
      target.currentAction = event.title;
    }
  }
  if (event.kind === 'synthesis' && event.status === 'done') {
    for (const m of session.members) {
      if (m.state !== 'killed' && m.role !== 'coordinator' && !isSystemObserver(m.name)) {
        m.handoffStatus = 'integrated';
        m.currentAction = undefined;
      }
    }
  }

  session.updatedAt = event.timestamp;
  runtimeCallbacks?.broadcastSession(session, { immediate: true });
  return event;
}

export function updateLiveActivity(
  session: CouncilSession,
  activityId: string,
  patch: Partial<Omit<AgentActivityEvent, 'id'>>,
): AgentActivityEvent | null {
  const target = (session.liveActivities ?? []).find((a) => a.id === activityId);
  if (!target) return null;
  Object.assign(target, patch);

  const actor = session.members.find((m) => m.name === target.agentName);
  if (actor) {
    if (patch.status === 'done' || patch.status === 'error') {
      actor.currentAction = undefined;
    } else if (patch.title) {
      actor.currentAction = patch.title;
    }
    if (patch.thoughtText) actor.lastThought = patch.thoughtText.slice(0, 600);
    if (patch.searchQuery) actor.lastSearchQuery = patch.searchQuery.slice(0, 220);
    if (target.kind === 'handoff_report' && patch.status === 'done') {
      actor.handoffStatus = 'submitted';
    }
  }
  if (target.kind === 'synthesis' && patch.status === 'done') {
    for (const m of session.members) {
      if (m.state !== 'killed' && m.role !== 'coordinator' && !isSystemObserver(m.name)) {
        m.handoffStatus = 'integrated';
        m.currentAction = undefined;
      }
    }
  }

  session.updatedAt = nowIso();
  runtimeCallbacks?.broadcastSession(session, { immediate: true });
  return target;
}

export function appendConversation(
  member: CouncilMember,
  entry: Omit<AgentTurnEntry, 'id' | 'timestamp'>,
): void {
  member.conversation.push({
    id: uid('turn'),
    timestamp: nowIso(),
    ...entry,
  });
  if (member.conversation.length > 60) {
    member.conversation = member.conversation.slice(-60);
  }
}

export function postBoardInternal(
  session: CouncilSession,
  author: string,
  text: string,
  channel?: string,
  options?: { skipWake?: boolean },
): BoardMessage {
  const member = session.members.find((m) => m.name === author);
  const targetChannel = channel || member?.channels[0] || 'main';
  const chObj = session.channels.find((c) => c.name === targetChannel);
  if (chObj?.archived) {
    throw new Error(`Channel #${targetChannel} is archived and cannot accept new posts.`);
  }
  if (!chObj && targetChannel !== 'main') {
    session.channels.push({
      name: targetChannel,
      topic: `Workstream channel #${targetChannel}`,
      createdBy: author,
      createdAt: nowIso(),
      archived: false,
    });
  }

  const parsed = parseBoardAddressing(text, author);
  session.boardSeq += 1;
  const msg: BoardMessage = {
    seq: session.boardSeq,
    channel: targetChannel,
    author,
    text: text.trim(),
    timestamp: nowIso(),
    ...parsed,
  };

  session.board.push(msg);
  session.updatedAt = msg.timestamp;
  session.monitor.quietTicks = 0;

  if (member) {
    member.lastPostSeq = msg.seq;
    member.lastPostTime = msg.timestamp;
    member.lastReadSeq = Math.max(member.lastReadSeq, msg.seq);

    if (member.state === 'stalled') {
      member.state = 'waiting';
    }
    session.monitor.repingedMembers = session.monitor.repingedMembers.filter((n) => n !== member.name);
  }

  if (author === 'coordinator' && msg.isDone && msg.mentions.length === 0 && !msg.isAll) {
    session.status = 'done';
    session.monitor.dormant = true;
    session.monitor.cronActive = false;
    runtimeCallbacks?.stopMonitorTimer(session.id);
  } else if (session.status === 'stalled') {
    session.status = 'active';
  }

  if (msg.isFeedback && msg.feedbackBody) {
    const rule = msg.feedbackBody.replace(/\s+/g, ' ').trim();
    if (rule && !session.prefs.includes(rule)) {
      session.prefs.push(rule);
    }
    if (msg.isDefaultFeedback && rule) {
      const defaults = loadDefaultPrefs();
      if (!defaults.includes(rule)) {
        defaults.push(rule);
        saveDefaultPrefs(defaults);
      }
    }
    session.view.feedback_ack = {
      through_seq: msg.seq,
      text: msg.isDefaultFeedback
        ? `Applied "${rule.slice(0, 72)}" and saved to default preferences.`
        : `Applied "${rule.slice(0, 72)}" to Overview.`,
    };
  }

  if (msg.mentions.some((m) => isMonitorName(m)) && /\bresume\b/i.test(msg.text)) {
    session.monitor.dormant = false;
    session.monitor.cronActive = true;
    runtimeCallbacks?.ensureMonitorTimer(session.id);
  }

  if (session.monitor.dormant && session.status !== 'done') {
    session.monitor.dormant = false;
    session.monitor.cronActive = true;
    runtimeCallbacks?.ensureMonitorTimer(session.id);
  }

  rebuildNarratorView(session);
  runtimeCallbacks?.broadcastSession(session);

  if (!options?.skipWake) {
    const targets = resolveWakeTargets(msg, session.members, session.channels);
    for (const targetName of targets) {
      if (isNarratorName(targetName) || isMonitorName(targetName)) {
        const observer = session.members.find((m) => m.name === targetName);
        if (observer) {
          observer.lastReadSeq = session.boardSeq;
          observer.waitSince = session.boardSeq;
        }
        continue;
      }
      runtimeCallbacks?.scheduleMemberWake(session.id, targetName);
    }
  }

  return msg;
}

export function rebuildNarratorView(session: CouncilSession): void {
  const prevFeedbackAck = session.view?.feedback_ack;
  const latestSeq = session.boardSeq;
  const nonObservers = session.members.filter((m) => !isSystemObserver(m.name));
  const workers = nonObservers.filter((m) => m.name !== 'coordinator');

  const workstreams: NarratorWorkstream[] = [];
  const attention: NarratorAttentionItem[] = [];

  for (const w of workers) {
    const wsId = validateSafeSlug(`ws-${w.name}`) ?? 'ws-worker';
    const memberPosts = session.board.filter((b) => b.author === w.name);
    const lastPost = memberPosts[memberPosts.length - 1];
    const hasDone = memberPosts.some((b) => b.isDone);
    const ownedSecObjs = session.sections.filter((s) => s.owner === w.name);

    let wsState: NarratorWorkstream['state'] = 'queued';
    if (w.state === 'killed') wsState = hasDone ? 'done' : 'failed';
    else if (w.state === 'working') wsState = 'active';
    else if (w.state === 'stalled') wsState = 'blocked';
    else if (hasDone) {
      const hasPendingAudit = ownedSecObjs.some((s) => s.status === 'in_audit');
      wsState = hasPendingAudit ? 'review' : 'done';
    } else if (memberPosts.length > 0) {
      wsState = 'active';
    }

    const refs: Array<{ seq?: number; member?: string }> = [];
    if (lastPost) refs.push({ seq: lastPost.seq });
    refs.push({ member: w.name });

    const doneCount =
      w.role === 'scout' || w.role === 'extractor'
        ? session.evidence.filter((e) => e.retrievedBy === w.name).length
        : w.role === 'author'
          ? ownedSecObjs.filter((s) => s.status === 'verified' || s.status === 'in_audit').length
          : w.role === 'auditor'
            ? session.citations.filter((c) => c.verdict === 'verified').length
            : hasDone
              ? 1
              : 0;
    const totalCount =
      w.role === 'author'
        ? Math.max(w.ownedSections.length, ownedSecObjs.length, 1)
        : w.role === 'auditor'
          ? Math.max(session.citations.length, 1)
          : Math.max(doneCount, 1);

    const primaryChannel = w.channels[0] ?? 'main';
    const note = lastPost
      ? `#${primaryChannel}: ${lastPost.text.replace(/@[a-z0-9#-]+/gi, '').trim().slice(0, 90)}`
      : `#${primaryChannel}: ${w.brief.slice(0, 85)}`;

    workstreams.push({
      id: wsId,
      title: `${w.title} (${w.name})`,
      owners: [w.name],
      state: wsState,
      channel: primaryChannel,
      note,
      progress: { done: doneCount, total: totalCount },
      short: {
        title: w.title.slice(0, 34),
        line: (lastPost
          ? lastPost.text.replace(/@[a-z0-9#-]+/gi, '').replace(/\[done\]/gi, '').trim()
          : w.brief
        ).slice(0, 56),
      },
      refs,
    });
  }

  const flaggedCitations = session.citations.filter(
    (c) => c.verdict === 'unsupported' || c.verdict === 'contradicted',
  );
  for (const cit of flaggedCitations.slice(0, 4)) {
    const attId = validateSafeSlug(`att-${cit.id}`) ?? 'att-cit';
    attention.push({
      id: attId,
      kind: cit.verdict === 'contradicted' ? 'failure' : 'decision',
      severity: 'high',
      title: `Citation audit flagged on ${cit.sectionSlug}`,
      why: cit.auditorNote,
      short: {
        title: `Audit flag: ${cit.sectionSlug}`,
        line: cit.auditorNote.slice(0, 58),
      },
      refs: [
        ...(cit.boardSeq ? [{ seq: cit.boardSeq }] : []),
        { member: cit.auditor },
      ],
      actions: [
        ...(cit.boardSeq
          ? [{ type: 'board_post' as const, target: cit.boardSeq, label: `Jump to #${cit.boardSeq}` }]
          : []),
        { type: 'open_conv' as const, target: cit.auditor, label: `Open ${cit.auditor}` },
      ],
    });
  }

  for (const m of nonObservers) {
    if (m.state === 'stalled') {
      const attId = validateSafeSlug(`att-stall-${m.name}`) ?? 'att-stall';
      attention.push({
        id: attId,
        kind: 'stuck',
        severity: 'high',
        title: `${m.name} flagged stalled by monitor`,
        why: 'No reply after monitor check; inspect conversation or re-brief.',
        short: {
          title: `${m.name} stalled`,
          line: 'Monitor alerted on unanswered assignment',
        },
        refs: [{ seq: latestSeq || 1 }, { member: m.name }],
        actions: [
          { type: 'open_conv', target: m.name, label: `Open ${m.name}` },
          { type: 'board_post', target: latestSeq || 1, label: `Jump to #${latestSeq || 1}` },
        ],
      });
    } else if (m.quotaWarning) {
      const attId = validateSafeSlug(`att-quota-${m.name}`) ?? 'att-quota';
      attention.push({
        id: attId,
        kind: 'quota',
        severity: 'med',
        title: `${m.name} hit model quota limit`,
        why: m.quotaWarning,
        short: {
          title: `Switch model for ${m.name}`,
          line: 'Model quota exhausted; switch to Flash Lite',
        },
        refs: [{ seq: latestSeq || 1 }, { member: m.name }],
        actions: [{ type: 'open_conv', target: m.name, label: `Switch ${m.name}` }],
      });
    }
  }

  const channelGroups = new Map<string, NarratorWorkstream[]>();
  for (const ws of workstreams) {
    const key = ws.channel || 'main';
    const arr = channelGroups.get(key) ?? [];
    arr.push(ws);
    channelGroups.set(key, arr);
  }

  const threads: NarratorThread[] = [];
  const assignedAttention = new Set<string>();

  for (const [chName, wsList] of channelGroups.entries()) {
    const chObj = session.channels.find((c) => c.name === chName);
    const matchingAtt = attention
      .filter((a) => !assignedAttention.has(a.id))
      .filter((a) => {
        if (chName === 'verification' || chName === 'drafting') {
          return a.id.startsWith('att-cit');
        }
        return wsList.some((w) => a.refs.some((r) => r.member && w.owners.includes(r.member)));
      });
    for (const a of matchingAtt) assignedAttention.add(a.id);

    const anyBlocked = wsList.some((w) => w.state === 'blocked' || w.state === 'failed') || matchingAtt.length > 0;
    const anyActive = wsList.some((w) => w.state === 'active' || w.state === 'review');
    const allDone = wsList.length > 0 && wsList.every((w) => w.state === 'done');

    const titleMap: Record<string, string> = {
      sources: 'Source Discovery',
      drafting: 'Manuscript Drafting',
      verification: 'Citation Verification',
      main: 'Council Coordination',
    };

    threads.push({
      id: validateSafeSlug(`t-${chName}`) ?? 't-main',
      title: titleMap[chName] ?? `#${chName} Workstream`,
      goal: (chObj?.topic ?? `Complete #${chName} research deliverables`).slice(0, 62),
      now: anyBlocked
        ? 'Attention required before sign-off'
        : anyActive
          ? 'Pieces actively processing tasks'
          : allDone
            ? `Delivered ${wsList.length} completed workstream${wsList.length === 1 ? '' : 's'}`
            : 'Queued for coordinator brief',
      workstreams: wsList.map((w) => w.id),
      attention: matchingAtt.map((a) => a.id),
    });
  }

  const remainingAtt = attention.filter((a) => a.kind !== 'fyi' && !assignedAttention.has(a.id));
  if (remainingAtt.length > 0) {
    if (threads.length === 0) {
      threads.push({
        id: 't-coordination',
        title: 'Council Coordination',
        goal: 'Resolve open council flags and assign next pieces.',
        now: 'Awaiting coordinator action',
        workstreams: [],
        attention: remainingAtt.map((a) => a.id),
      });
    } else {
      threads[0].attention.push(...remainingAtt.map((a) => a.id));
    }
  }

  const threadRank = (th: NarratorThread): number => {
    if (th.attention.length > 0) return 0;
    const ws = workstreams.filter((w) => th.workstreams.includes(w.id));
    if (ws.some((w) => w.state === 'blocked' || w.state === 'failed')) return 0;
    if (ws.some((w) => w.state === 'active' || w.state === 'review')) return 1;
    if (ws.some((w) => w.state === 'queued')) return 2;
    return 3;
  };
  threads.sort((a, b) => threadRank(a) - threadRank(b));

  const milestones = session.board
    .filter((b) => b.isDone)
    .slice(-5)
    .map((b) => ({
      id: `m-${b.seq}`,
      text: `${b.author}: ${b.text.replace(/@[a-z0-9#-]+/gi, '').replace(/\[done\]/gi, '').trim().slice(0, 72)} (#${b.seq})`,
      refs: [{ seq: b.seq }],
    }));

  const risks = flaggedCitations.slice(0, 3).map((c) => ({
    id: validateSafeSlug(`r-${c.id}`) ?? 'r-cit',
    text: `${c.sectionSlug}: ${c.auditorNote.slice(0, 82)}`,
    refs: [...(c.boardSeq ? [{ seq: c.boardSeq }] : []), { member: c.auditor }],
  }));

  const nowMap: Record<string, string> = {};
  for (const m of session.members) {
    if (m.state === 'killed') {
      nowMap[m.name] = 'Retired';
    } else if (m.state === 'working') {
      nowMap[m.name] = 'Running active turn';
    } else if (m.state === 'stalled') {
      nowMap[m.name] = 'Stalled on board';
    } else if (isMonitorName(m.name)) {
      nowMap[m.name] = session.monitor.dormant ? 'Dormant until next post' : `Watching every ${session.monitor.intervalSeconds}s`;
    } else if (isNarratorName(m.name)) {
      nowMap[m.name] = `Overview synced at #${latestSeq}`;
    } else {
      nowMap[m.name] = m.lastPostSeq ? `Waiting after #${m.lastPostSeq}` : 'Waiting for assignment';
    }
  }

  const verifiedCount = session.citations.filter((c) => c.verdict === 'verified').length;
  const phaseIndex =
    session.status === 'done'
      ? 4
      : session.citations.length > 0
        ? 3
        : session.sections.length > 0
          ? 2
          : 1;
  const phaseLabels = ['Source Discovery', 'Section Drafting', 'Citation Audit', 'Publication Ready'];

  const safeGoalTitle =
    session.title.length <= 76
      ? session.title
      : `${session.title.slice(0, 75).replace(/\s+\S*$/, '')}…`;

  const candidateView: NarratorView = {
    version: 1,
    as_of_seq: latestSeq,
    updated_at: nowIso(),
    goal: {
      title: safeGoalTitle,
      line:
        session.status === 'done'
          ? `Completed ${session.sections.length} sections with ${verifiedCount} verified citations.`
          : `${session.evidence.length} sources indexed; ${session.sections.length} drafts; ${verifiedCount}/${session.citations.length} citations verified.`,
    },
    headline:
      session.status === 'done'
        ? `Council completed "${session.title}" across ${session.sections.length} verified manuscript sections.`
        : `Orchestrating "${session.title}" — ${phaseLabels[phaseIndex - 1]} in progress with ${workers.filter((w) => w.state !== 'killed').length} active pieces.`,
    running_summary:
      nonObservers.some((m) => m.state === 'working')
        ? `Active pieces running: ${nonObservers.filter((m) => m.state === 'working').map((m) => m.name).join(', ')}.`
        : `${session.sections.length} manuscript sections and ${session.evidence.length} grounded sources persisted at #${latestSeq}.`,
    phase: {
      label: phaseLabels[phaseIndex - 1],
      index: phaseIndex,
      total: 4,
    },
    threads: threads.slice(0, 6),
    workstreams,
    attention,
    milestones,
    risks,
    now: nowMap,
    ...(prevFeedbackAck ? { feedback_ack: prevFeedbackAck } : {}),
  };

  const validation = validateNarratorView(candidateView);
  if (validation.valid) {
    session.view = candidateView;
  } else if (prevFeedbackAck && session.view) {
    session.view.feedback_ack = prevFeedbackAck;
  }
}
