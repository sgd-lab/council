/**
 * Pure projection helpers converting a subagent's orchestration `ThreadProjection`
 * (or legacy `CouncilMember`) into `MessagesTimeline`-compatible messages,
 * `parent_delegation` prompt payload, grouped `TimelineWorkEntry` arrays,
 * live activity status (`thinking`, `reading`, `searching`, `writing`),
 * and structured parent brief parsing.
 */

import type { ChatMessage, CouncilMember, CouncilSession } from '../../council/types';
import type { ThreadProjection, TurnItem } from '../../stores/orchestrationTypes';
import {
  formatDisplayModelName,
  inferSubagentActivityKind,
  type SubagentActivityKind,
  type SubagentEntry,
} from './SubagentsPanel.logic';
import type {
  ParentDelegationPayload,
  TimelineWorkEntry,
  WorkEntryItemType,
} from './TimelineWorkGroupRows.logic';

export interface SubagentActivityStats {
  readonly thoughts: number;
  readonly searches: number;
  readonly reads: number;
  readonly edits: number;
  readonly tools: number;
  readonly failed: number;
}

export interface SubagentLiveActivity {
  readonly phase: SubagentActivityKind;
  readonly isLive: boolean;
  readonly verb: string;
  readonly detail: string | null;
  readonly activeThought: string | null;
  readonly stats: SubagentActivityStats;
}

export interface ProjectedSubagentThread {
  readonly delegation: ParentDelegationPayload | null;
  readonly messages: ChatMessage[];
  readonly workEntriesByMessageId: Record<string, TimelineWorkEntry[]>;
  readonly trailingWorkEntries: TimelineWorkEntry[];
  readonly liveActivity: SubagentLiveActivity;
}

export interface ParsedParentDelegationPrompt {
  readonly lead: string;
  readonly questions: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly plannedQueries: ReadonlyArray<{ readonly label: string; readonly items: ReadonlyArray<string> }>;
  readonly extraLines: ReadonlyArray<string>;
  readonly hasStructure: boolean;
}

/**
 * Parses structured parent delegation prompts (e.g., Research Questions Q1..Qn +
 * Planned Web/Academic Queries) so the chat bubble can present them with crisp
 * editorial readability while preserving 100% verbatim copy access.
 */
export function parseParentDelegationPrompt(rawPrompt: string): ParsedParentDelegationPrompt {
  const normalized = rawPrompt.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return { lead: '', questions: [], plannedQueries: [], extraLines: [], hasStructure: false };
  }

  const lines = normalized.split('\n');
  const leadLines: string[] = [];
  const questions: Array<{ id: string; text: string }> = [];
  const plannedQueries: Array<{ label: string; items: string[] }> = [];
  const extraLines: string[] = [];

  let section: 'lead' | 'questions' | 'extra' = 'lead';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (section === 'lead' && leadLines.length > 0) {
        leadLines.push('');
      }
      continue;
    }

    if (/^research questions?:?$/i.test(line)) {
      section = 'questions';
      continue;
    }

    const qMatch = line.match(/^(Q\d+|Question\s+\d+|\d+\.)\s*[:.)-]?\s*(.+)$/i);
    if (qMatch && (section === 'questions' || /^Q\d+/i.test(qMatch[1]!))) {
      section = 'questions';
      questions.push({
        id: qMatch[1]!.replace(/[:.)-]+$/, '').toUpperCase(),
        text: qMatch[2]!.trim(),
      });
      continue;
    }

    const queryMatch = line.match(
      /^(Planned\s+(?:Web|Academic|Search|Literature)\s+Queries(?:\s*\([^)]*\))?)\s*:\s*(.+)$/i,
    );
    if (queryMatch) {
      section = 'extra';
      const label = queryMatch[1]!.trim();
      const items = queryMatch[2]!
        .split(/[;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length > 0) {
        plannedQueries.push({ label, items });
        continue;
      }
    }

    if (section === 'lead') {
      leadLines.push(line);
    } else if (section === 'questions' && questions.length > 0 && !/^[A-Z][a-z]+\s*:/.test(line)) {
      // Continuation line of the previous question
      const last = questions[questions.length - 1]!;
      questions[questions.length - 1] = { id: last.id, text: `${last.text} ${line}` };
    } else {
      section = 'extra';
      extraLines.push(line);
    }
  }

  // Collapse trailing empty lines in lead
  while (leadLines.length > 0 && leadLines[leadLines.length - 1] === '') {
    leadLines.pop();
  }

  const hasStructure = questions.length > 0 || plannedQueries.length > 0;
  return {
    lead: leadLines.join('\n').trim(),
    questions,
    plannedQueries,
    extraLines,
    hasStructure,
  };
}

function mapTurnItemToWorkEntry(item: TurnItem): TimelineWorkEntry | null {
  if (
    item.type === 'user_message' ||
    item.type === 'assistant_message' ||
    item.type === 'parent_delegation'
  ) {
    return null;
  }

  if (item.type === 'reasoning') {
    return {
      id: item.id,
      itemType: 'reasoning',
      title: item.title || (item.streaming ? 'Thinking…' : 'Thought'),
      detail: item.text,
      reasoningText: item.text,
      streaming: item.streaming,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'resource_read') {
    return {
      id: item.id,
      itemType: 'resource_read',
      title: item.title || `Read ${item.uri || item.docId || item.resourceKind}`,
      resourcePath: item.uri || item.docId || item.resourceKind,
      resourceKind: item.resourceKind,
      resourceDocId: item.docId,
      resourceUrl: item.uri && /^https?:\/\//i.test(item.uri) ? item.uri : undefined,
      resourcePage: item.pageNumber,
      snippet: item.snippet,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'search') {
    return {
      id: item.id,
      itemType: 'search',
      title: item.title || `Search “${item.query}”`,
      query: item.query,
      provider: item.provider ?? item.engine,
      resultCount: item.resultCount,
      sources: item.sources.map((s) => ({
        title: s.title,
        url: s.url,
        domain: s.domain,
        snippet: s.snippet,
      })),
      durationMs: item.durationMs,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'file_edit' || item.type === 'draft_write') {
    return {
      id: item.id,
      itemType: item.type,
      title:
        item.title ||
        `${item.type === 'draft_write' ? 'Drafted' : 'Edited'} ${item.sectionTitle || item.targetPath}`,
      targetPath: item.targetPath,
      sectionTitle: item.sectionTitle,
      diff: item.diff,
      beforeSnippet: item.beforeSnippet,
      afterSnippet: item.afterSnippet,
      snippet: item.afterSnippet,
      additions: item.additions,
      deletions: item.deletions,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'tool_call') {
    return {
      id: item.id,
      itemType: 'tool_call',
      title: item.title || item.toolName,
      toolName: item.toolName,
      toolInput: item.input,
      toolOutput: item.output,
      detail: item.error,
      durationMs: item.durationMs,
      status: item.callStatus === 'failed' ? 'failed' : item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'question_answer') {
    const qaStatus =
      item.decision === 'approved' || item.decision === 'answered'
        ? 'answered'
        : item.decision === 'rejected'
          ? 'dismissed'
          : item.answer && item.answer.trim().length > 0
            ? 'answered'
            : 'pending';
    return {
      id: item.id,
      itemType: 'question_answer',
      title: item.title || item.question,
      status: qaStatus === 'pending' ? 'waiting' : 'completed',
      questionAnswer: {
        questionId: item.requestId ?? item.id,
        requestId: item.requestId,
        kind: item.kind,
        question: item.question,
        askedBy: item.askedBy,
        answeredBy: item.answeredBy,
        answer: item.answer,
        status: qaStatus,
        attachments: item.attachments?.map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          url: a.path,
          mimeType: a.mimeType,
        })),
      },
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'web_search' || item.type === 'file_search') {
    const query = item.type === 'file_search' ? item.query : item.patterns?.[0];
    const sources =
      item.type === 'web_search'
        ? item.results?.map((r) => ({
            title: r.title || r.url || 'Source',
            url: r.url || '',
            snippet: r.snippet,
          }))
        : undefined;
    return {
      id: item.id,
      itemType: 'search',
      title: item.title || (query ? `Search “${query}”` : 'Search'),
      query,
      resultCount: sources?.length,
      sources,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'file_change') {
    return {
      id: item.id,
      itemType: 'file_edit',
      title: item.title || `Edit ${item.fileName}`,
      targetPath: item.fileName,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'dynamic_tool') {
    return {
      id: item.id,
      itemType: 'tool_call',
      title: item.title || item.toolName,
      toolName: item.toolName,
      toolInput: item.input,
      toolOutput: item.output,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'command_execution') {
    return {
      id: item.id,
      itemType: 'tool_call',
      title: item.title || 'Command',
      toolName: 'command',
      toolInput: item.input,
      toolOutput: item.output,
      status: item.status,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  if (item.type === 'error') {
    return {
      id: item.id,
      itemType: 'tool_call',
      title: item.title || item.failure.message || 'Subagent error',
      detail: item.failure.message,
      status: 'failed',
      startedAt: item.startedAt,
      completedAt: item.completedAt,
    };
  }

  return null;
}

function computeActivityStats(allEntries: ReadonlyArray<TimelineWorkEntry>): SubagentActivityStats {
  let thoughts = 0;
  let searches = 0;
  let reads = 0;
  let edits = 0;
  let tools = 0;
  let failed = 0;

  for (const e of allEntries) {
    if (e.status === 'failed' || e.status === 'interrupted') failed += 1;
    if (e.itemType === 'reasoning') thoughts += 1;
    else if (e.itemType === 'search' || e.itemType === 'web_search' || e.itemType === 'file_search') {
      searches += 1;
    } else if (e.itemType === 'resource_read') reads += 1;
    else if (e.itemType === 'file_edit' || e.itemType === 'draft_write' || e.itemType === 'file_change') {
      edits += 1;
    } else {
      tools += 1;
    }
  }

  return { thoughts, searches, reads, edits, tools, failed };
}

function deriveLiveActivity(params: {
  allWorkEntries: ReadonlyArray<TimelineWorkEntry>;
  messages: ReadonlyArray<ChatMessage>;
  entryStatus?: SubagentEntry['status'];
  fallbackPreview?: string | null;
  fallbackThought?: string | null;
}): SubagentLiveActivity {
  const { allWorkEntries, messages, entryStatus, fallbackPreview, fallbackThought } = params;
  const stats = computeActivityStats(allWorkEntries);

  // Latest active work entry wins (scanning from newest to oldest)
  let activeWork: TimelineWorkEntry | null = null;
  let latestReasoning: TimelineWorkEntry | null = null;
  for (let i = allWorkEntries.length - 1; i >= 0; i--) {
    const item = allWorkEntries[i]!;
    if (!latestReasoning && item.itemType === 'reasoning' && (item.reasoningText || item.detail)) {
      latestReasoning = item;
    }
    if (!activeWork && (item.streaming || item.status === 'running' || item.status === 'waiting')) {
      activeWork = item;
    }
  }

  const streamingMsg = [...messages].reverse().find((m) => m.status === 'streaming');
  const activeThought =
    (activeWork?.itemType === 'reasoning' ? activeWork.reasoningText || activeWork.detail : null) ??
    (latestReasoning?.streaming || latestReasoning?.status === 'running'
      ? latestReasoning.reasoningText || latestReasoning.detail
      : null) ??
    (entryStatus === 'running' && fallbackThought?.trim() ? fallbackThought.trim() : null);

  if (activeWork) {
    if (activeWork.status === 'waiting' || activeWork.itemType === 'question_answer') {
      return {
        phase: 'waiting',
        isLive: true,
        verb: 'Waiting for your input',
        detail: activeWork.questionAnswer?.question || activeWork.title,
        activeThought,
        stats,
      };
    }
    if (activeWork.itemType === 'reasoning') {
      return {
        phase: 'thinking',
        isLive: true,
        verb: 'Thinking',
        detail:
          (activeWork.reasoningText || activeWork.detail || '').replace(/\s+/g, ' ').trim().slice(0, 140) ||
          activeWork.title ||
          'Reasoning through the research brief…',
        activeThought,
        stats,
      };
    }
    if (activeWork.itemType === 'resource_read') {
      const pageSuffix = activeWork.resourcePage ? ` (p. ${activeWork.resourcePage})` : '';
      return {
        phase: 'reading',
        isLive: true,
        verb: 'Reading',
        detail: `${activeWork.resourcePath || activeWork.title}${pageSuffix}`,
        activeThought,
        stats,
      };
    }
    if (
      activeWork.itemType === 'search' ||
      activeWork.itemType === 'web_search' ||
      activeWork.itemType === 'file_search'
    ) {
      return {
        phase: 'searching',
        isLive: true,
        verb: 'Searching',
        detail: activeWork.query ? `“${activeWork.query}”` : activeWork.title,
        activeThought,
        stats,
      };
    }
    if (activeWork.itemType === 'file_edit' || activeWork.itemType === 'draft_write') {
      return {
        phase: 'writing',
        isLive: true,
        verb: 'Drafting',
        detail: activeWork.sectionTitle || activeWork.targetPath || activeWork.title,
        activeThought,
        stats,
      };
    }
    return {
      phase: 'tool',
      isLive: true,
      verb: 'Running tool',
      detail: activeWork.toolName || activeWork.title,
      activeThought,
      stats,
    };
  }

  if (streamingMsg) {
    return {
      phase: 'writing',
      isLive: true,
      verb: 'Writing response',
      detail: null,
      activeThought,
      stats,
    };
  }

  if (entryStatus === 'running' || entryStatus === 'queued') {
    const inferred = inferSubagentActivityKind(fallbackPreview, entryStatus);
    const verb =
      inferred === 'thinking'
        ? 'Thinking'
        : inferred === 'reading'
          ? 'Reading'
          : inferred === 'searching'
            ? 'Searching'
            : inferred === 'writing'
              ? 'Drafting'
              : entryStatus === 'queued'
                ? 'Queued'
                : 'Working';
    return {
      phase: inferred,
      isLive: true,
      verb,
      detail: fallbackPreview?.trim() || null,
      activeThought,
      stats,
    };
  }

  if (entryStatus === 'waiting') {
    return {
      phase: 'waiting',
      isLive: true,
      verb: 'Waiting for your input',
      detail: fallbackPreview?.trim() || null,
      activeThought: null,
      stats,
    };
  }

  if (entryStatus === 'failed') {
    return {
      phase: 'failed',
      isLive: false,
      verb: 'Failed',
      detail: fallbackPreview?.trim() || null,
      activeThought: null,
      stats,
    };
  }

  if (entryStatus === 'completed') {
    return {
      phase: 'done',
      isLive: false,
      verb: 'Completed',
      detail: null,
      activeThought: null,
      stats,
    };
  }

  return {
    phase: 'idle',
    isLive: false,
    verb: entryStatus === 'cancelled' ? 'Stopped' : 'Idle',
    detail: null,
    activeThought: null,
    stats,
  };
}

export function projectSubagentStreamToTimeline(params: {
  projection?: ThreadProjection | null;
  member?: CouncilMember | null;
  session?: CouncilSession | null;
  entry?: SubagentEntry | null;
}): ProjectedSubagentThread {
  const { projection, member, session, entry } = params;

  if (projection) {
    let delegation: ParentDelegationPayload | null = null;
    const rawModelId = projection.thread.modelSelection.model;
    const displayModel = formatDisplayModelName(rawModelId, projection.thread.modelLabel);

    // 1. Prefer structured `parent_delegation` TurnItem seeded at ordinal 0 by Phase 1 backend.
    for (const ti of projection.turnItems) {
      if (ti.type === 'parent_delegation') {
        delegation = {
          id: ti.id,
          parentThreadId: ti.parentThreadId,
          parentTitle: ti.parentTitle,
          objective: ti.objective,
          prompt: ti.prompt,
          modelLabel: formatDisplayModelName(rawModelId, ti.modelLabel ?? displayModel),
          contextItems: ti.attachedContext.map((c) => ({
            label: c.label,
            detail: c.snippet || c.url || c.refId,
          })),
          createdAt: ti.startedAt,
        };
        break;
      }
    }

    const messages: ChatMessage[] = [];
    for (const m of projection.messages) {
      if (m.creationSource === 'delegation' && !delegation) {
        delegation = {
          id: m.id,
          parentThreadId:
            projection.thread.lineage?.parentThreadId ?? projection.thread.parentThreadId ?? undefined,
          parentTitle: projection.thread.lineage?.parentTitle ?? undefined,
          prompt: m.text,
          objective: projection.thread.title,
          modelLabel: displayModel,
          createdAt: m.createdAt,
        };
        continue;
      }
      if (m.role === 'user' || m.role === 'assistant') {
        messages.push({
          id: m.id,
          role: m.role,
          text: m.text,
          timestamp: m.createdAt,
          status: m.streaming ? 'streaming' : 'complete',
          model: displayModel,
        });
      }
    }

    if (!delegation && projection.thread.brief) {
      delegation = {
        parentThreadId:
          projection.thread.lineage?.parentThreadId ?? projection.thread.parentThreadId ?? undefined,
        parentTitle: projection.thread.lineage?.parentTitle ?? undefined,
        objective: projection.thread.title,
        prompt: projection.thread.brief,
        modelLabel: displayModel,
        createdAt: projection.thread.createdAt,
      };
    }

    const workEntriesByMessageId: Record<string, TimelineWorkEntry[]> = {};
    const trailingWorkEntries: TimelineWorkEntry[] = [];
    const allWorkEntries: TimelineWorkEntry[] = [];
    const lastAssistantMsgId = [...messages].reverse().find((m) => m.role === 'assistant')?.id ?? null;
    const assistantMsgIdByRunId = new Map<string, string>();
    for (const m of projection.messages) {
      if (m.role === 'assistant' && m.runId) {
        assistantMsgIdByRunId.set(m.runId, m.id);
      }
    }

    for (const ti of projection.turnItems) {
      const workEntry = mapTurnItemToWorkEntry(ti);
      if (!workEntry) continue;
      allWorkEntries.push(workEntry);

      // Keep actively running items for an in-flight run (that has no assistant message yet) in trailingWorkEntries
      const matchedRunMsgId = ti.runId ? assistantMsgIdByRunId.get(ti.runId) : undefined;
      const targetMsgId =
        matchedRunMsgId ??
        (workEntry.status === 'running' || workEntry.streaming ? null : lastAssistantMsgId);

      if (targetMsgId) {
        const list = workEntriesByMessageId[targetMsgId] ?? [];
        list.push(workEntry);
        workEntriesByMessageId[targetMsgId] = list;
      } else {
        trailingWorkEntries.push(workEntry);
      }
    }

    const effectiveStatus: SubagentEntry['status'] =
      entry?.status ??
      (projection.thread.status === 'running'
        ? 'running'
        : projection.thread.status === 'waiting'
          ? 'waiting'
          : projection.thread.status === 'failed'
            ? 'failed'
            : projection.thread.status === 'completed'
              ? 'completed'
              : 'queued');

    const liveActivity = deriveLiveActivity({
      allWorkEntries,
      messages,
      entryStatus: effectiveStatus,
      fallbackPreview: entry?.currentActionPreview ?? projection.thread.currentActionPreview,
      fallbackThought: member?.lastThought,
    });

    return { delegation, messages, workEntriesByMessageId, trailingWorkEntries, liveActivity };
  }

  // Legacy CouncilMember fallback so existing sessions display full rich history & live thoughts immediately.
  if (member) {
    const displayModel = formatDisplayModelName(member.model, entry?.modelLabel);
    const delegation: ParentDelegationPayload = {
      parentThreadId: member.parentAgent ?? 'coordinator',
      parentTitle: member.parentAgent ?? 'Council Chair',
      objective: member.title || member.name,
      prompt: member.brief || 'Research assignment delegated from parent session.',
      modelLabel: displayModel,
      contextItems: member.ownedSections.map((s) => ({ label: s })),
      createdAt: member.addedAt,
    };

    const messages: ChatMessage[] = [];
    const workEntriesByMessageId: Record<string, TimelineWorkEntry[]> = {};
    const trailingWorkEntries: TimelineWorkEntry[] = [];
    const allWorkEntries: TimelineWorkEntry[] = [];

    const sessionActivities: TimelineWorkEntry[] = [];
    for (const act of session?.liveActivities ?? []) {
      if (act.agentName !== member.name && act.targetAgent !== member.name) continue;
      const itemType: WorkEntryItemType =
        act.kind === 'thinking'
          ? 'reasoning'
          : act.kind === 'search'
            ? 'search'
            : act.kind === 'read'
              ? 'resource_read'
              : act.kind === 'draft'
                ? 'draft_write'
                : 'tool_call';
      sessionActivities.push({
        id: `act-${act.id}`,
        itemType,
        title: act.title,
        detail: act.detail,
        reasoningText: act.thoughtText,
        query: act.searchQuery,
        provider: act.provider,
        sources: act.sources,
        streaming: act.status === 'running' && itemType === 'reasoning',
        status:
          act.status === 'running' ? 'running' : act.status === 'error' ? 'failed' : 'completed',
        durationMs: act.durationMs,
        startedAt: act.timestamp,
      });
    }

    for (const turn of member.conversation) {
      const turnWork: TimelineWorkEntry[] = [];
      if (turn.thinkingText) {
        turnWork.push({
          id: `think-${turn.id}`,
          itemType: 'reasoning',
          title: 'Thought',
          reasoningText: turn.thinkingText,
          status: 'completed',
          durationMs: turn.durationMs,
        });
      }
      if (turn.searchQuery) {
        turnWork.push({
          id: `search-${turn.id}`,
          itemType: 'search',
          title: `Search “${turn.searchQuery}”`,
          query: turn.searchQuery,
          provider: turn.searchProvider,
          resultCount: turn.searchResults?.length,
          sources: turn.searchResults,
          status: 'completed',
        });
      }

      if (turn.role === 'user' || turn.role === 'assistant') {
        messages.push({
          id: turn.id,
          role: turn.role,
          text: turn.text,
          timestamp: turn.timestamp,
          model: formatDisplayModelName(turn.model ?? member.model),
          status: 'complete',
        });
        if (turnWork.length > 0) {
          workEntriesByMessageId[turn.id] = [
            ...(workEntriesByMessageId[turn.id] ?? []),
            ...turnWork,
          ];
          allWorkEntries.push(...turnWork);
        }
      } else if (turnWork.length > 0) {
        trailingWorkEntries.push(...turnWork);
        allWorkEntries.push(...turnWork);
      }
    }

    // Attach session liveActivities to the latest assistant message (or trailing if live / no messages yet)
    const lastAssistantMsgId = [...messages].reverse().find((m) => m.role === 'assistant')?.id ?? null;
    for (const actEntry of sessionActivities) {
      allWorkEntries.push(actEntry);
      if (actEntry.status === 'running' || !lastAssistantMsgId) {
        trailingWorkEntries.push(actEntry);
      } else {
        workEntriesByMessageId[lastAssistantMsgId] = [
          ...(workEntriesByMessageId[lastAssistantMsgId] ?? []),
          actEntry,
        ];
      }
    }

    // Surface live thinking / reading / searching directly from CouncilMember when working
    if (member.state === 'working') {
      const hasLiveThought = trailingWorkEntries.some(
        (e) => e.itemType === 'reasoning' && (e.status === 'running' || e.streaming),
      );
      if (member.lastThought?.trim() && !hasLiveThought) {
        const liveThoughtEntry: TimelineWorkEntry = {
          id: `live-thought-${member.name}`,
          itemType: 'reasoning',
          title: 'Thinking…',
          reasoningText: member.lastThought.trim(),
          streaming: true,
          status: 'running',
        };
        trailingWorkEntries.push(liveThoughtEntry);
        allWorkEntries.push(liveThoughtEntry);
      }
      const hasLiveAction = trailingWorkEntries.some(
        (e) => e.itemType !== 'reasoning' && e.status === 'running',
      );
      if ((member.currentAction || member.lastSearchQuery) && !hasLiveAction) {
        const actionText = member.currentAction || `Searching “${member.lastSearchQuery}”`;
        const inferred = inferSubagentActivityKind(actionText, 'running');
        const liveActionEntry: TimelineWorkEntry = {
          id: `live-action-${member.name}`,
          itemType:
            inferred === 'reading'
              ? 'resource_read'
              : inferred === 'searching'
                ? 'search'
                : inferred === 'writing'
                  ? 'draft_write'
                  : 'tool_call',
          title: actionText,
          query: member.lastSearchQuery || undefined,
          status: 'running',
        };
        trailingWorkEntries.push(liveActionEntry);
        allWorkEntries.push(liveActionEntry);
      }
    }

    const effectiveStatus: SubagentEntry['status'] =
      entry?.status ??
      (member.state === 'working'
        ? 'running'
        : member.state === 'stalled'
          ? 'failed'
          : member.state === 'killed'
            ? 'cancelled'
            : 'completed');

    const liveActivity = deriveLiveActivity({
      allWorkEntries,
      messages,
      entryStatus: effectiveStatus,
      fallbackPreview: member.currentAction || entry?.currentActionPreview,
      fallbackThought: member.lastThought,
    });

    return { delegation, messages, workEntriesByMessageId, trailingWorkEntries, liveActivity };
  }

  return {
    delegation: null,
    messages: [],
    workEntriesByMessageId: {},
    trailingWorkEntries: [],
    liveActivity: deriveLiveActivity({
      allWorkEntries: [],
      messages: [],
      entryStatus: entry?.status,
      fallbackPreview: entry?.currentActionPreview,
    }),
  };
}
