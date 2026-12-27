/**
 * Pure projection helpers converting a subagent's orchestration `ThreadProjection`
 * (or legacy `CouncilMember`) into `MessagesTimeline`-compatible messages,
 * `parent_delegation` banner payload, and grouped `TimelineWorkEntry` arrays.
 */

import type { ChatMessage, CouncilMember, CouncilSession } from '../../council/types';
import type { ThreadProjection, TurnItem } from '../../stores/orchestrationTypes';
import type {
  ParentDelegationPayload,
  TimelineWorkEntry,
  WorkEntryItemType,
} from './TimelineWorkGroupRows.logic';

export interface ProjectedSubagentThread {
  readonly delegation: ParentDelegationPayload | null;
  readonly messages: ChatMessage[];
  readonly workEntriesByMessageId: Record<string, TimelineWorkEntry[]>;
  readonly trailingWorkEntries: TimelineWorkEntry[];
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
      title: item.title || `${item.type === 'draft_write' ? 'Drafted' : 'Edited'} ${item.sectionTitle || item.targetPath}`,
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

export function projectSubagentStreamToTimeline(params: {
  projection?: ThreadProjection | null;
  member?: CouncilMember | null;
  session?: CouncilSession | null;
}): ProjectedSubagentThread {
  const { projection, member, session } = params;

  if (projection) {
    let delegation: ParentDelegationPayload | null = null;

    // 1. Prefer structured `parent_delegation` TurnItem seeded at ordinal 0 by Phase 1 backend.
    for (const ti of projection.turnItems) {
      if (ti.type === 'parent_delegation') {
        delegation = {
          id: ti.id,
          parentThreadId: ti.parentThreadId,
          parentTitle: ti.parentTitle,
          objective: ti.objective,
          prompt: ti.prompt,
          modelLabel: ti.modelLabel ?? projection.thread.modelLabel ?? projection.thread.modelSelection.model,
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
          parentThreadId: projection.thread.lineage?.parentThreadId ?? projection.thread.parentThreadId ?? undefined,
          parentTitle: projection.thread.lineage?.parentTitle ?? undefined,
          prompt: m.text,
          objective: projection.thread.title,
          modelLabel: projection.thread.modelLabel ?? projection.thread.modelSelection.model,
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
          model: projection.thread.modelLabel ?? projection.thread.modelSelection.model,
        });
      }
    }

    if (!delegation && projection.thread.brief) {
      delegation = {
        parentThreadId: projection.thread.lineage?.parentThreadId ?? projection.thread.parentThreadId ?? undefined,
        parentTitle: projection.thread.lineage?.parentTitle ?? undefined,
        objective: projection.thread.title,
        prompt: projection.thread.brief,
        modelLabel: projection.thread.modelLabel ?? projection.thread.modelSelection.model,
        createdAt: projection.thread.createdAt,
      };
    }

    const workEntriesByMessageId: Record<string, TimelineWorkEntry[]> = {};
    const trailingWorkEntries: TimelineWorkEntry[] = [];
    const lastMsgId = messages.at(-1)?.id ?? null;
    const assistantMsgIdByRunId = new Map<string, string>();
    for (const m of projection.messages) {
      if (m.role === 'assistant' && m.runId) {
        assistantMsgIdByRunId.set(m.runId, m.id);
      }
    }

    for (const ti of projection.turnItems) {
      const entry = mapTurnItemToWorkEntry(ti);
      if (!entry) continue;
      const targetMsgId =
        (ti.runId ? assistantMsgIdByRunId.get(ti.runId) : undefined) ?? lastMsgId;
      if (targetMsgId) {
        const list = workEntriesByMessageId[targetMsgId] ?? [];
        list.push(entry);
        workEntriesByMessageId[targetMsgId] = list;
      } else {
        trailingWorkEntries.push(entry);
      }
    }

    return { delegation, messages, workEntriesByMessageId, trailingWorkEntries };
  }

  // Legacy CouncilMember fallback so existing sessions display full rich history immediately.
  if (member) {
    const delegation: ParentDelegationPayload = {
      parentThreadId: member.parentAgent ?? 'coordinator',
      parentTitle: member.parentAgent ?? 'Council Chair',
      objective: member.title || member.name,
      prompt: member.brief || 'Research assignment delegated from parent session.',
      modelLabel: member.model,
      contextItems: member.ownedSections.map((s) => ({ label: s })),
      createdAt: member.addedAt,
    };

    const messages: ChatMessage[] = [];
    const workEntries: TimelineWorkEntry[] = [];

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
      workEntries.push({
        id: `act-${act.id}`,
        itemType,
        title: act.title,
        detail: act.detail,
        reasoningText: act.thoughtText,
        query: act.searchQuery,
        provider: act.provider,
        sources: act.sources,
        status: act.status === 'running' ? 'running' : act.status === 'error' ? 'failed' : 'completed',
        durationMs: act.durationMs,
        startedAt: act.timestamp,
      });
    }

    for (const turn of member.conversation) {
      if (turn.role === 'user' || turn.role === 'assistant') {
        messages.push({
          id: turn.id,
          role: turn.role,
          text: turn.text,
          timestamp: turn.timestamp,
          model: turn.model ?? member.model,
          status: 'complete',
        });
      }
      if (turn.thinkingText) {
        workEntries.push({
          id: `think-${turn.id}`,
          itemType: 'reasoning',
          title: 'Thought',
          reasoningText: turn.thinkingText,
          status: 'completed',
          durationMs: turn.durationMs,
        });
      }
      if (turn.searchQuery) {
        workEntries.push({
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
    }

    const workEntriesByMessageId: Record<string, TimelineWorkEntry[]> = {};
    const trailingWorkEntries: TimelineWorkEntry[] = [];
    const lastMsgId = messages.at(-1)?.id ?? null;
    if (workEntries.length > 0) {
      if (lastMsgId) {
        workEntriesByMessageId[lastMsgId] = workEntries;
      } else {
        trailingWorkEntries.push(...workEntries);
      }
    }

    return { delegation, messages, workEntriesByMessageId, trailingWorkEntries };
  }

  return { delegation: null, messages: [], workEntriesByMessageId: {}, trailingWorkEntries: [] };
}
