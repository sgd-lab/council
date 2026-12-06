import type {
  BoardMessage,
  ChessPiece,
  CouncilChannel,
  CouncilMember,
  CouncilSession,
  MemberRole,
  NarratorView,
  ThinkingLevelOption,
} from './types';

export interface ParsedAddressing {
  mentions: string[];
  channelMentions: string[];
  isAll: boolean;
  isDone: boolean;
  isStall: boolean;
  isQuota: boolean;
  isFeedback: boolean;
  isDefaultFeedback: boolean;
  feedbackBody?: string;
  refs: number[];
}

const VALID_ID_RE = /^[a-z0-9-]{1,40}$/;
const VALID_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;

export function roleToChessPiece(role: MemberRole): ChessPiece {
  switch (role) {
    case 'coordinator':
      return 'king';
    case 'strategist':
      return 'queen';
    case 'author':
      return 'rook';
    case 'scout':
      return 'knight';
    case 'auditor':
      return 'bishop';
    case 'extractor':
      return 'pawn';
    case 'monitor':
      return 'sentinel';
    case 'narrator':
      return 'scribe';
  }
}

export function isSystemObserver(name: string): boolean {
  return (
    name === 'narrator' ||
    /^narrator-\d+$/.test(name) ||
    name === 'monitor' ||
    /^monitor-\d+$/.test(name)
  );
}

export function isNarratorName(name: string): boolean {
  return name === 'narrator' || /^narrator-\d+$/.test(name);
}

export function isMonitorName(name: string): boolean {
  return name === 'monitor' || /^monitor-\d+$/.test(name);
}

export function validateSafeSlug(input: string): string | null {
  const normalized = input.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!normalized || !VALID_SLUG_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.startsWith('169.254.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function parseBoardAddressing(text: string, author?: string): ParsedAddressing {
  const mentions = new Set<string>();
  const channelMentions = new Set<string>();
  const refs = new Set<number>();
  let isAll = false;

  // Match @#channel mentions first
  const channelMentionRe = /(?:^|[\s(])@#([a-z0-9][a-z0-9-]{0,31})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = channelMentionRe.exec(text)) !== null) {
    const ch = match[1].toLowerCase();
    // Per protocol: @#main is refused (use @all instead)
    if (ch !== 'main') {
      channelMentions.add(ch);
    }
  }

  // Match @name mentions (excluding @#channel)
  const nameMentionRe = /(?:^|[\s(])@([a-z0-9][a-z0-9-]{0,31})\b/gi;
  while ((match = nameMentionRe.exec(text)) !== null) {
    const name = match[1].toLowerCase();
    if (name === 'all') {
      isAll = true;
    } else {
      mentions.add(name);
    }
  }

  // Match #seq references like #4, #12
  const seqRefRe = /(?:^|[\s(,])#(\d+)\b/g;
  while ((match = seqRefRe.exec(text)) !== null) {
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num > 0) {
      refs.add(num);
    }
  }

  const trimmed = text.trim();
  const isDone = /(?:^|\s)\[done\]/i.test(trimmed);
  const isStall = /(?:^|\s)\[stall\]/i.test(trimmed);
  const isQuota = /(?:^|\s)\[quota\]/i.test(trimmed);

  let isFeedback = false;
  let isDefaultFeedback = false;
  let feedbackBody: string | undefined;

  // Only coordinator posts starting with @narrator user feedback: or (default): count as feedback
  if (!author || author === 'coordinator') {
    const defaultFbMatch = trimmed.match(/^@narrator\s+user feedback\s*\(default\)\s*:\s*([\s\S]+)$/i);
    const regularFbMatch = trimmed.match(/^@narrator\s+user feedback\s*:\s*([\s\S]+)$/i);
    if (defaultFbMatch) {
      isFeedback = true;
      isDefaultFeedback = true;
      feedbackBody = defaultFbMatch[1].trim();
    } else if (regularFbMatch) {
      isFeedback = true;
      feedbackBody = regularFbMatch[1].trim();
    }
  }

  return {
    mentions: Array.from(mentions),
    channelMentions: Array.from(channelMentions),
    isAll,
    isDone,
    isStall,
    isQuota,
    isFeedback,
    isDefaultFeedback,
    feedbackBody,
    refs: Array.from(refs).sort((a, b) => a - b),
  };
}

export function memberSeesChannel(member: CouncilMember, channel: string): boolean {
  if (channel === 'main') return true;
  if (member.name === 'coordinator' || isSystemObserver(member.name)) return true;
  return member.channels.includes(channel);
}

export function resolveWakeTargets(
  msg: BoardMessage,
  members: CouncilMember[],
  channels: CouncilChannel[],
): string[] {
  const targets = new Set<string>();
  const activeChannels = new Map(channels.map((c) => [c.name, c]));

  for (const member of members) {
    if (member.state === 'killed') continue;
    if (member.name === msg.author) continue;

    // 1. Direct @name or numbered group prefix (@extractor wakes extractor-1..N)
    const directlyMentioned = msg.mentions.some(
      (mention) =>
        mention === member.name ||
        (member.groupPrefix && mention === member.groupPrefix) ||
        (mention === 'narrator' && isNarratorName(member.name)) ||
        (mention === 'monitor' && isMonitorName(member.name)),
    );
    if (directlyMentioned) {
      targets.add(member.name);
      continue;
    }

    // 2. @all wakes every live member (except narrator/monitor if needed — actually narrator wakes on any anyway)
    if (msg.isAll) {
      targets.add(member.name);
      continue;
    }

    // 3. @#channel wakes every subscriber + coordinator, narrator, monitor (unless archived/unknown)
    const channelWoken = msg.channelMentions.some((chName) => {
      const ch = activeChannels.get(chName);
      if (!ch || ch.archived) return false;
      return (
        member.name === 'coordinator' ||
        isSystemObserver(member.name) ||
        member.channels.includes(chName)
      );
    });
    if (channelWoken) {
      targets.add(member.name);
      continue;
    }

    // 4. Members parked with wakeMode === 'any' (mentions_only: false) wake for posts in their visible channels
    if (member.wakeMode === 'any' && memberSeesChannel(member, msg.channel)) {
      targets.add(member.name);
    }
  }

  return Array.from(targets);
}

export interface MonitorDecision {
  action: 'none' | 'post_alert' | 'go_dormant';
  target?: string;
  message?: string;
  reason: string;
  stallSignature?: string;
  repingedMember?: string;
}

export function evaluateMonitorTick(
  session: CouncilSession,
  nowIso: string = new Date().toISOString(),
): MonitorDecision {
  const liveNonObservers = session.members.filter(
    (m) => m.state !== 'killed' && !isSystemObserver(m.name),
  );

  // Dormancy rule 1: coordinator posted [done] with no @mention
  const latestCoordinatorDone = [...session.board]
    .reverse()
    .find((m) => m.author === 'coordinator' && m.isDone && m.mentions.length === 0 && !m.isAll);
  if (latestCoordinatorDone && latestCoordinatorDone.seq === session.boardSeq) {
    return {
      action: 'go_dormant',
      reason: `Coordinator posted final [done] at #${latestCoordinatorDone.seq}.`,
    };
  }

  // Dormancy rule 2: no live member left except monitor & narrator (or only coordinator with done status)
  if (liveNonObservers.length === 0 || session.status === 'done') {
    return {
      action: 'go_dormant',
      reason: 'No active workers remaining to watch.',
    };
  }

  // Not stalled if anyone (excluding monitor/narrator) is actively working
  const workingMembers = liveNonObservers.filter((m) => m.state === 'working');
  if (workingMembers.length > 0) {
    return {
      action: 'none',
      reason: `Active work in progress (${workingMembers.map((m) => m.name).join(', ')}).`,
    };
  }

  // Dormancy rule 3: 5 quiet ticks with nothing moving and not mid-alerting
  if (
    session.monitor.quietTicks >= 5 &&
    (session.monitor.alertsForCurrentStall === 0 || session.monitor.alertsForCurrentStall >= 3)
  ) {
    return {
      action: 'go_dormant',
      reason: 'Board head unchanged for 5 ticks; going dormant.',
    };
  }

  const workers = liveNonObservers.filter((m) => m.name !== 'coordinator');
  const coordinator = liveNonObservers.find((m) => m.name === 'coordinator');

  // Helper to enforce anti-repeat rule (cooldown 3 ticks, max 3 alerts per signature)
  const applyRepeatGuard = (
    signature: string,
    target: string,
    message: string,
    reason: string,
    repingedMember?: string,
  ): MonitorDecision => {
    const sameStall = session.monitor.lastStallSignature === signature;
    if (sameStall) {
      if (session.monitor.alertsForCurrentStall >= 3) {
        return {
          action: 'none',
          reason: 'Alert cap (3) reached for current stall signature.',
          stallSignature: signature,
        };
      }
      if (session.monitor.ticksSinceLastAlert < 3) {
        return {
          action: 'none',
          reason: `Suppressing duplicate alert (${session.monitor.ticksSinceLastAlert}/3 ticks elapsed).`,
          stallSignature: signature,
        };
      }
    }
    return {
      action: 'post_alert',
      target,
      message,
      reason,
      stallSignature: signature,
      repingedMember,
    };
  };

  // Cause 1: An @mention to a waiting/stopped worker went unanswered
  for (const worker of workers) {
    const unanswered = [...session.board]
      .reverse()
      .find((msg) => {
        if (msg.author === worker.name || isMonitorName(msg.author)) return false;
        const mentioned =
          msg.mentions.includes(worker.name) ||
          (worker.groupPrefix ? msg.mentions.includes(worker.groupPrefix) : false);
        if (!mentioned) return false;
        return worker.lastPostSeq === null || msg.seq > worker.lastPostSeq;
      });

    if (unanswered) {
      const alreadyRepinged = session.monitor.repingedMembers.includes(worker.name);
      if (alreadyRepinged) {
        const sig = `unanswered-escalate:${worker.name}:${unanswered.seq}`;
        return applyRepeatGuard(
          sig,
          'coordinator',
          `@coordinator [stall] ${worker.name} did not respond after re-ping for #${unanswered.seq} (${unanswered.timestamp.slice(11, 16)} UTC); check quota or switch model.`,
          `Escalating unresponsive worker ${worker.name} to coordinator.`,
        );
      }
      const sig = `unanswered-ping:${worker.name}:${unanswered.seq}`;
      return applyRepeatGuard(
        sig,
        worker.name,
        `@${worker.name} [stall] #${unanswered.seq} is for you.`,
        `Re-pinging ${worker.name} for unanswered #${unanswered.seq}.`,
        worker.name,
      );
    }
  }

  // Cause 2: A result went to nobody or coordinator has unread posts
  if (coordinator) {
    const unreadForCoord = session.board.filter(
      (msg) =>
        msg.seq > coordinator.lastReadSeq &&
        msg.author !== 'coordinator' &&
        !isMonitorName(msg.author),
    );
    const unaddressedResults = unreadForCoord.filter(
      (msg) => msg.mentions.length === 0 && msg.channelMentions.length === 0 && !msg.isAll,
    );
    if (unaddressedResults.length > 0) {
      const seqList = unaddressedResults.map((m) => `#${m.seq} (${m.author})`).join(', ');
      const since = unaddressedResults[0].timestamp.slice(11, 16);
      const sig = `unaddressed:${unaddressedResults.map((m) => m.seq).join(',')}`;
      return applyRepeatGuard(
        sig,
        'coordinator',
        `@coordinator [stall] ${seqList} addressed to nobody; council waiting since ${since} UTC.`,
        'Unaddressed worker result detected.',
      );
    }
    if (unreadForCoord.length > 0) {
      const seqList = unreadForCoord.map((m) => `#${m.seq}`).join(', ');
      const sig = `coord-unread:${unreadForCoord[unreadForCoord.length - 1].seq}`;
      return applyRepeatGuard(
        sig,
        'coordinator',
        `@coordinator [stall] Unread posts ${seqList} while every piece is waiting.`,
        'Coordinator has unread posts while all pieces wait.',
      );
    }
  }

  // Cause 3: Everyone waiting with no active work handed out
  if (session.boardSeq > 0) {
    const summary = workers
      .map((w) => `${w.name} (${w.lastPostSeq ? `#${w.lastPostSeq}` : 'no posts'})`)
      .join(', ');
    const sig = `idle-all:${session.boardSeq}`;
    return applyRepeatGuard(
      sig,
      'coordinator',
      `@coordinator [stall] All pieces waiting at board #${session.boardSeq} (${nowIso.slice(11, 16)} UTC): ${summary || 'no workers spawned'}.`,
      'All live council pieces idle without [done].',
    );
  }

  return { action: 'none', reason: 'Empty council board.' };
}

const ALLOWED_WS_STATES = new Set(['queued', 'active', 'blocked', 'review', 'done', 'failed']);
const ALLOWED_ATT_KINDS = new Set(['decision', 'failure', 'review', 'stuck', 'quota', 'error', 'fyi']);
const ALLOWED_ATT_SEV = new Set(['high', 'med', 'low']);
const ALLOWED_ACTION_TYPES = new Set(['open_conv', 'board_post', 'url', 'file']);

export function validateNarratorView(view: NarratorView): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  const serialized = JSON.stringify(view);
  if (serialized.length > 64 * 1024) {
    errors.push('view.json exceeds 64 KB limit');
  }
  if (view.version !== 1) {
    errors.push('view.version must be 1');
  }
  if (!view.goal?.title || !view.goal?.line) {
    errors.push('view.goal.title and view.goal.line are required');
  }

  const wsIds = new Set<string>();
  for (const ws of view.workstreams ?? []) {
    if (!VALID_ID_RE.test(ws.id)) errors.push(`Invalid workstream id: ${ws.id}`);
    if (!ALLOWED_WS_STATES.has(ws.state)) errors.push(`Invalid workstream state: ${ws.state}`);
    if (!ws.refs || ws.refs.length === 0) errors.push(`Workstream ${ws.id} must cite >= 1 ref`);
    wsIds.add(ws.id);
  }

  const nonFyiAttIds = new Set<string>();
  for (const att of view.attention ?? []) {
    if (!VALID_ID_RE.test(att.id)) errors.push(`Invalid attention id: ${att.id}`);
    if (!ALLOWED_ATT_KINDS.has(att.kind)) errors.push(`Invalid attention kind: ${att.kind}`);
    if (!ALLOWED_ATT_SEV.has(att.severity)) errors.push(`Invalid attention severity: ${att.severity}`);
    if (!att.refs || att.refs.length === 0) errors.push(`Attention ${att.id} must cite >= 1 ref`);
    for (const act of att.actions ?? []) {
      if (!ALLOWED_ACTION_TYPES.has(act.type)) {
        errors.push(`Disallowed action type ${act.type} on ${att.id}`);
      }
      if (act.type === 'url' && !isSafeExternalUrl(String(act.target))) {
        errors.push(`Unsafe action url on ${att.id}`);
      }
    }
    if (att.kind !== 'fyi') {
      nonFyiAttIds.add(att.id);
    }
  }

  const seenWsInThreads = new Set<string>();
  const seenAttInThreads = new Set<string>();
  for (const thread of view.threads ?? []) {
    if (!VALID_ID_RE.test(thread.id)) errors.push(`Invalid thread id: ${thread.id}`);
    for (const wsId of thread.workstreams) {
      if (!wsIds.has(wsId)) errors.push(`Thread ${thread.id} references unknown workstream ${wsId}`);
      if (seenWsInThreads.has(wsId)) errors.push(`Workstream ${wsId} assigned to multiple threads`);
      seenWsInThreads.add(wsId);
    }
    for (const attId of thread.attention) {
      if (seenAttInThreads.has(attId)) errors.push(`Attention ${attId} assigned to multiple threads`);
      seenAttInThreads.add(attId);
    }
  }

  for (const wsId of wsIds) {
    if (!seenWsInThreads.has(wsId)) {
      errors.push(`Workstream ${wsId} is not listed in any thread`);
    }
  }
  for (const attId of nonFyiAttIds) {
    if (!seenAttInThreads.has(attId)) {
      errors.push(`Non-FYI attention ${attId} is not listed in any thread`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function isValidPublicDomain(domain: string): boolean {
  const host = domain.trim().toLowerCase().replace(/^www\./, '');
  if (!host || host.length > 253) return false;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) {
    return false;
  }
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home') ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host)
  ) {
    return false;
  }
  return true;
}

const TITLE_SMALL_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'per', 'the', 'to', 'vs', 'with',
]);

const LEADING_FILLER_RE =
  /^(?:(?:hey|hi|hello|yo|ok|okay|please|pls|can you|could you|would you|i want you to|i need you to|i want to|i would like you to|help me|tell me|give me|show me|do a|do|run a|run|make a|make|create a|create|write a|write me a|write|generate a|generate|conduct a|conduct|perform a|perform|deep research on|deep research about|research on|research about|research|investigate|analyze|analyse|explore|compare|study|explain|summarize|report on|report about|overview of|breakdown of|what(?:'s| is| are) happening with|what(?:'s| is| are) going on with|what(?:'s| is| are)|how does|how do|why is|why are)\s+)+/i;

export function deriveCleanTopicTitle(prompt: string): string {
  const singleLine = prompt.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!singleLine) return 'Untitled Research Brief';

  let stripped = singleLine
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\bwhat\s+the\s+(?:fuck|hell|heck)\b/gi, 'what')
    .replace(/\b(?:fuck|fucking|shit|damn|wtf|bro|dude)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LEADING_FILLER_RE, '')
    .replace(/^(?:the\s+)?(?:is|are)\s+happening\s+with\s+/i, '')
    .replace(/\b(?:for me|please|thanks|thank you|with citations|in detail|fully|thoroughly)\b[.!?]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!stripped || stripped.length < 4) {
    stripped = singleLine;
  }

  // Split at first sentence or clause break if very long
  const firstClause = stripped.split(/(?:[.?!]\s+|;\s+|\s+—\s+|\s+-\s+)/)[0]?.trim() || stripped;
  const words = firstClause
    .replace(/[,:;!?]+$/, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);

  if (words.length === 0) return 'Research Investigation';

  const formatted = words
    .map((word, idx) => {
      // Preserve acronyms, years, or hyphenated model/tech codes like AI, SMR, 2026, U.S., B2B
      if (/^[A-Z0-9]{2,}$/.test(word) || /\d/.test(word) || /[A-Z].*[A-Z]/.test(word)) {
        return word;
      }
      const lower = word.toLowerCase();
      if (idx > 0 && idx < words.length - 1 && TITLE_SMALL_WORDS.has(lower)) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');

  return formatted.length <= 68
    ? formatted
    : `${formatted.slice(0, 67).replace(/\s+\S*$/, '')}…`;
}

export function getSupportedThinkingLevels(modelId: string): ThinkingLevelOption[] {
  const lower = modelId.toLowerCase();
  if (lower === 'gemini-4-hydrogen' || lower === 'gemini-4-neon') {
    return ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'];
  }
  if (lower === 'gemini-4-carbon' || lower === 'gemini-4-argon') {
    return ['LOW', 'MEDIUM', 'HIGH'];
  }
  if (lower === 'gemini-3.1-flash-lite' || lower.includes('flash-lite')) {
    return ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];
  }
  if (lower.startsWith('gemini-3') || lower.startsWith('gemini-4') || lower.startsWith('gemini-2.5')) {
    return ['LOW', 'MEDIUM', 'HIGH'];
  }
  return ['LOW', 'MEDIUM', 'HIGH'];
}

export function getDefaultThinkingLevel(modelId: string): ThinkingLevelOption {
  const lower = modelId.toLowerCase();
  if (lower === 'gemini-4-hydrogen' || lower === 'gemini-4-neon') {
    return 'HIGH';
  }
  if (lower === 'gemini-4-carbon' || lower === 'gemini-4-argon') {
    return 'MEDIUM';
  }
  if (lower === 'gemini-3.1-flash-lite' || lower.includes('flash-lite')) {
    return 'LOW';
  }
  return 'HIGH';
}

export function normalizeThinkingLevel(
  modelId: string,
  requested?: string | null,
): ThinkingLevelOption {
  const upper = String(requested ?? '').trim().toUpperCase();
  if (upper === 'AUTO') {
    return 'AUTO';
  }
  const supported = getSupportedThinkingLevels(modelId);
  if (supported.includes(upper as ThinkingLevelOption)) {
    return upper as ThinkingLevelOption;
  }
  if (upper === 'MAX' || upper === 'ON' || upper === 'OFF' || upper === 'FAST' || upper === 'ULTRA_FAST') {
    if (modelId.startsWith('subq:') || modelId.startsWith('coarena:') || modelId.startsWith('crowllm:')) {
      return upper as ThinkingLevelOption;
    }
  }
  if (upper === 'XHIGH' && supported.includes('HIGH')) {
    return 'HIGH';
  }
  if (upper === 'MINIMAL' && supported.includes('LOW')) {
    return 'LOW';
  }
  return getDefaultThinkingLevel(modelId);
}

export function countMarkdownWords(markdown: string): number {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`[\]()|]/g, ' ')
    .trim();
  if (!stripped) return 0;
  return stripped.split(/\s+/).filter(Boolean).length;
}

export interface MarkdownHeadingItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
}

export function extractMarkdownHeadings(markdown: string): MarkdownHeadingItem[] {
  const headings: MarkdownHeadingItem[] = [];
  const usedIds = new Map<string, number>();
  let inCodeBlock = false;

  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;

    const match = line.match(/^(#{1,3})\s+(.+)$/);
    if (!match) continue;
    const level = match[1].length as 1 | 2 | 3;
    const text = match[2].replace(/\s*#+\s*$/, '').trim();
    const base = validateSafeSlug(text) ?? `section-${headings.length + 1}`;
    const seen = usedIds.get(base) ?? 0;
    usedIds.set(base, seen + 1);
    const id = seen === 0 ? base : `${base}-${seen + 1}`;
    headings.push({ id, level, text });
  }

  return headings;
}

