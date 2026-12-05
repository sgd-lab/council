import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CornerUpRight,
  Cpu,
  ExternalLink,
  Globe,
  Layers,
  Loader2,
  Lock,
  Play,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type {
  AgentStepKind,
  AgentTurnEntry,
  CouncilMember,
  ModelCatalogEntry,
} from '../council/types';
import { ChessPieceIcon } from './ChessPieceIcon';
import { SiteLogo } from './SiteLogo';

interface SubAgentChatViewProps {
  member: CouncilMember;
  allMembers: CouncilMember[];
  models: ModelCatalogEntry[];
  nowLine?: string;
  onSelectAgent: (name: string) => void;
  onSwitchModel?: (name: string, model: string) => Promise<void>;
  onRunTurn?: (name: string) => Promise<void>;
}

const ROLE_LABELS: Record<CouncilMember['role'], string> = {
  coordinator: 'Parent Orchestrator',
  strategist: 'Strategist Sub-Agent',
  scout: 'Research Scout Sub-Agent',
  extractor: 'Extractor Sub-Agent',
  author: 'Author Sub-Agent',
  auditor: 'Citation Auditor Sub-Agent',
  monitor: 'Health Monitor Sub-Agent',
  narrator: 'Overview Narrator',
};

function inferStepKind(entry: AgentTurnEntry): AgentStepKind {
  if (entry.kind) return entry.kind;
  if (entry.modelAssignments && entry.modelAssignments.length > 0) return 'model_selection';
  if (entry.auditItems && entry.auditItems.length > 0) return 'audit_check';
  if (entry.pagesRead && entry.pagesRead.length > 0) return 'page_read';
  if (entry.searchResults && entry.searchResults.length > 0) return 'search';
  if (entry.handoffTarget) return 'handoff';
  if (entry.thinkingText) return 'thinking';
  if (entry.role === 'user') return 'dispatch';
  if (entry.toolName === 'research_search') return 'search';
  if (entry.toolName === 'deep_read_pages') return 'page_read';
  if (entry.role === 'tool') return 'processing';
  return 'response';
}

function formatDuration(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatClock(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function renderSimpleBoldBullets(markdown: string) {
  const lines = markdown
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  return (
    <ul className="space-y-1.5 text-[12.5px] leading-[1.55] text-ink-secondary">
      {lines.map((line, idx) => {
        const stripped = line.replace(/^[-*]\s+/, '');
        const parts = stripped.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
        return (
          <li key={idx} className="flex items-start gap-2">
            <span className="mt-[7px] h-1 w-1 rounded-full bg-ink-faint shrink-0" aria-hidden="true" />
            <span className="min-w-0">
              {parts.map((part, pIdx) => {
                if (part.startsWith('**') && part.endsWith('**')) {
                  return (
                    <strong key={pIdx} className="font-semibold text-ink">
                      {part.slice(2, -2)}
                    </strong>
                  );
                }
                if (part.startsWith('`') && part.endsWith('`')) {
                  return (
                    <code
                      key={pIdx}
                      className="font-mono text-[11.5px] bg-recessed text-ink px-1 py-0.5 rounded"
                    >
                      {part.slice(1, -1)}
                    </code>
                  );
                }
                return <span key={pIdx}>{part}</span>;
              })}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export const SubAgentChatView = memo(function SubAgentChatView({
  member,
  allMembers,
  models,
  nowLine,
  onSelectAgent,
  onSwitchModel,
  onRunTurn,
}: SubAgentChatViewProps) {
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [switchingModel, setSwitchingModel] = useState(false);
  const [runningTurn, setRunningTurn] = useState(false);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const memberNameSet = useMemo(() => new Set(allMembers.map((m) => m.name)), [allMembers]);

  const configuredModels = useMemo(() => {
    const callable = models.filter((m) => m.available);
    if (callable.some((m) => m.id === member.model)) return callable;
    const currentInCatalog = models.find((m) => m.id === member.model);
    if (currentInCatalog) return [currentInCatalog, ...callable];
    const fallbackEntry: ModelCatalogEntry = {
      id: member.model,
      label: member.model,
      shortLabel: member.model,
      provider: 'gemini',
      tier: 'default',
      available: true,
      supportedThinkingLevels: ['HIGH'],
      defaultThinkingLevel: 'HIGH',
      quotaRemaining: 100,
      quotaResets: '',
      visibleInChat: false,
      description: 'Currently assigned model',
    };
    return [fallbackEntry, ...callable];
  }, [models, member.model]);

  const modelDisplayMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of models) map.set(m.id, m.shortLabel || m.label);
    return map;
  }, [models]);

  const isExpanded = (id: string, defaultOpen: boolean): boolean => {
    return id in expandedSteps ? expandedSteps[id] : defaultOpen;
  };

  const toggleStep = (id: string, defaultOpen: boolean) => {
    setExpandedSteps((prev) => ({
      ...prev,
      [id]: !(id in prev ? prev[id] : defaultOpen),
    }));
  };

  useEffect(() => {
    if (member.state === 'working') {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [member.conversation.length, member.state]);

  const parentName =
    member.name === 'coordinator'
      ? null
      : member.parentAgent || (member.addedBy && member.addedBy !== 'user' ? member.addedBy : 'coordinator');

  const handleModelChange = async (nextModel: string) => {
    if (!onSwitchModel || nextModel === member.model) return;
    setSwitchingModel(true);
    try {
      await onSwitchModel(member.name, nextModel);
    } finally {
      setSwitchingModel(false);
    }
  };

  const handleRunTurn = async () => {
    if (!onRunTurn || runningTurn || member.state === 'working' || member.state === 'killed') return;
    setRunningTurn(true);
    try {
      await onRunTurn(member.name);
    } finally {
      setRunningTurn(false);
    }
  };

  const statusText =
    member.state === 'working'
      ? 'Running live'
      : member.state === 'stalled'
        ? 'Stalled'
        : member.state === 'killed'
          ? 'Retired'
          : 'Ready';

  const statusColor =
    member.state === 'working'
      ? 'text-signal-active'
      : member.state === 'stalled'
        ? 'text-signal-error'
        : member.state === 'killed'
          ? 'text-ink-faint'
          : 'text-signal-done';

  return (
    <section
      aria-label={`Live sub-agent stream for ${member.name}`}
      data-testid="sub-agent-chat-view"
      className="flex flex-col h-full min-h-0 bg-paper"
    >
      {/* Crisp Single-Row Sub-Agent Stream Header */}
      <header className="shrink-0 border-b border-hairline px-5 py-2.5 bg-paper space-y-1">
        <div className="flex items-center justify-between gap-3 min-w-0">
          <div className="min-w-0 flex items-center gap-2.5">
            <div
              className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                member.state === 'working'
                  ? 'radar-ring border-signal-active/45 bg-accent-tint text-signal-active'
                  : 'border-hairline bg-desk text-ink'
              }`}
            >
              <ChessPieceIcon piece={member.chessPiece} className="w-3.5 h-3.5" />
            </div>
            <h2 className="text-[14px] font-semibold text-ink font-mono tracking-tight truncate">
              {member.name}
            </h2>
            <span className="hidden sm:inline text-[11.5px] text-ink-muted truncate">
              {ROLE_LABELS[member.role] || member.role}
            </span>
            <span className="text-hairline-strong" aria-hidden="true">·</span>
            <span className={`inline-flex items-center gap-1 text-[11.5px] font-medium whitespace-nowrap shrink-0 ${statusColor}`}>
              {member.state === 'working' && (
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              )}
              {statusText}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onSwitchModel && member.state !== 'killed' && (
              <label className="inline-flex items-center">
                <span className="sr-only">Assigned model for {member.name}</span>
                <select
                  aria-label={`Assigned model for ${member.name}`}
                  value={member.model}
                  disabled={switchingModel}
                  onChange={(e) => void handleModelChange(e.target.value)}
                  className="h-7 max-w-[168px] bg-desk hover:bg-recessed border border-hairline rounded-lg px-2 text-[11px] font-mono text-ink focus:outline-none focus:border-accent transition-colors cursor-pointer"
                >
                  {configuredModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.shortLabel || m.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {onRunTurn && member.state !== 'killed' && (
              <button
                type="button"
                onClick={() => void handleRunTurn()}
                disabled={runningTurn || member.state === 'working'}
                className="btn-subtle h-7 inline-flex items-center gap-1 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {runningTurn || member.state === 'working' ? (
                  <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                ) : (
                  <Play className="w-3 h-3 text-ink" aria-hidden="true" />
                )}
                Run Turn
              </button>
            )}
          </div>
        </div>

        <div className="pl-9.5 flex items-center gap-2 text-[11.5px] text-ink-muted min-w-0">
          {parentName && memberNameSet.has(parentName) && (
            <>
              <button
                type="button"
                onClick={() => onSelectAgent(parentName)}
                className="font-mono text-accent hover:underline whitespace-nowrap shrink-0"
              >
                parent: {parentName}
              </button>
              <span className="text-hairline-strong" aria-hidden="true">·</span>
            </>
          )}
          <p className="truncate">{member.modelRationale || nowLine || member.brief}</p>
        </div>
      </header>

      {/* Scrollable Read-Only Chat Execution Stream */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-7 py-5 bg-paper">
        <div className="max-w-3xl mx-auto space-y-4">
          {member.conversation.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="font-editorial text-[16px] font-medium text-ink">
                {member.name} is standing by
              </p>
              <p className="text-[12.5px] text-ink-muted max-w-md mx-auto">
                {member.brief}
              </p>
            </div>
          ) : (
            member.conversation.map((entry, index) => {
              const kind = inferStepKind(entry);
              const duration = formatDuration(entry.durationMs);
              const clock = formatClock(entry.timestamp);
              const entryModelLabel = entry.model
                ? modelDisplayMap.get(entry.model) || entry.model
                : null;

              if (kind === 'dispatch') {
                const from = entry.parentAgent || parentName || 'coordinator';
                return (
                  <div
                    key={entry.id}
                    data-step-kind="dispatch"
                    className="rounded-xl bg-desk border border-hairline px-4 py-3.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-ink-muted">
                      <span className="inline-flex items-center gap-1.5 text-ink-secondary font-medium">
                        <ArrowUpRight className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                        <span>{entry.title || `Assignment from ${from}`}</span>
                        <span className="text-ink-faint font-normal">· from {from}</span>
                      </span>
                      {clock && <span className="tabular-nums">{clock}</span>}
                    </div>
                    <p className="text-[13px] text-ink leading-[1.6] whitespace-pre-wrap">
                      {entry.text}
                    </p>
                  </div>
                );
              }

              if (kind === 'model_selection') {
                const open = isExpanded(entry.id, true);
                const pool = entry.modelPool ?? [];
                const assignments = entry.modelAssignments ?? [];
                return (
                  <div
                    key={entry.id}
                    data-step-kind="model_selection"
                    className="border border-hairline rounded-xl overflow-hidden bg-paper"
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleStep(entry.id, true)}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-desk/60 transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Cpu className="w-4 h-4 text-ink shrink-0" aria-hidden="true" />
                        <span className="text-[13px] font-semibold text-ink truncate">
                          {entry.title || 'Configured API-Key Model Allocation'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11.5px] font-mono tabular-nums text-ink-muted shrink-0">
                        <span>{assignments.length} assigned</span>
                        {open ? (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </div>
                    </button>

                    {open && (
                      <div className="border-t border-hairline px-4 py-3.5 space-y-3 bg-desk/50">
                        <p className="text-[12.5px] text-ink-secondary leading-relaxed">
                          {entry.text}
                        </p>

                        {pool.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-mono text-ink-secondary pb-2 border-b border-hairline">
                            <span className="text-ink-faint">Configured pool:</span>
                            {pool.map((m, idx) => (
                              <span key={m.id} className="inline-flex items-center gap-1 text-ink">
                                <span>{m.shortLabel}</span>
                                <span className="text-ink-faint">({m.provider})</span>
                                {idx < pool.length - 1 && (
                                  <span className="text-hairline-strong ml-1.5" aria-hidden="true">·</span>
                                )}
                              </span>
                            ))}
                          </div>
                        )}

                        {assignments.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-[12px]">
                              <thead>
                                <tr className="border-b border-hairline text-[11px] font-mono text-ink-muted">
                                  <th className="py-1.5 pr-3 font-medium">Sub-Agent</th>
                                  <th className="py-1.5 pr-3 font-medium">Assigned Model</th>
                                  <th className="py-1.5 font-medium">Selection Rationale</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-hairline">
                                {assignments.map((a) => {
                                  const clickable = memberNameSet.has(a.agentName) && a.agentName !== member.name;
                                  return (
                                    <tr key={a.agentName} className="hover:bg-paper/70">
                                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                                        {clickable ? (
                                          <button
                                            type="button"
                                            onClick={() => onSelectAgent(a.agentName)}
                                            className="text-accent hover:underline font-medium"
                                          >
                                            {a.agentName}
                                          </button>
                                        ) : (
                                          <span className="text-ink font-medium">{a.agentName}</span>
                                        )}
                                      </td>
                                      <td className="py-2 pr-3 font-mono text-ink whitespace-nowrap">
                                        {a.shortLabel || a.model}
                                      </td>
                                      <td className="py-2 text-ink-secondary leading-snug">
                                        {a.rationale}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              }

              if (kind === 'thinking') {
                const defaultOpen = index === member.conversation.length - 1 && member.state === 'working';
                const open = isExpanded(entry.id, defaultOpen);
                return (
                  <div key={entry.id} data-step-kind="thinking" className="space-y-1.5">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleStep(entry.id, defaultOpen)}
                      className="group inline-flex items-center gap-2 text-left text-[12.5px] font-medium text-ink-secondary hover:text-ink transition-colors"
                    >
                      <Brain className="w-3.5 h-3.5 text-ink-muted group-hover:text-ink shrink-0" aria-hidden="true" />
                      <span>
                        {duration ? `Thought for ${duration}` : entry.title || 'Reasoning step'}
                      </span>
                      {entry.title && duration && (
                        <span className="text-ink-faint font-normal">· {entry.title}</span>
                      )}
                      {open ? (
                        <ChevronDown className="w-3.5 h-3.5 text-ink-faint" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-ink-faint" aria-hidden="true" />
                      )}
                    </button>

                    {open && entry.thinkingText && (
                      <div className="ml-1.5 pl-4 border-l border-hairline-strong py-1 space-y-1.5">
                        <p className="text-[12.5px] text-ink-secondary leading-[1.65] whitespace-pre-wrap">
                          {entry.thinkingText}
                        </p>
                        {entryModelLabel && (
                          <div className="text-[11px] font-mono text-ink-faint">
                            Model: {entryModelLabel}
                          </div>
                        )}
                      </div>
                    )}

                    {entry.text && (
                      <p className="pl-5.5 text-[13px] text-ink leading-[1.6]">{entry.text}</p>
                    )}
                  </div>
                );
              }

              if (kind === 'search') {
                const results = entry.searchResults ?? [];
                const open = isExpanded(entry.id, results.length > 0);
                const queryLabel =
                  entry.searchQuery ||
                  (typeof entry.toolArgs?.query === 'string' ? entry.toolArgs.query : entry.title);
                const providerLabel =
                  entry.searchProvider ||
                  (typeof entry.toolArgs?.provider === 'string' ? entry.toolArgs.provider : undefined);

                return (
                  <div
                    key={entry.id}
                    data-step-kind="search"
                    className="border-l border-hairline ml-1.5 pl-4 space-y-2"
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleStep(entry.id, results.length > 0)}
                      className="w-full flex items-center justify-between gap-2 text-left group"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 text-[12.5px] text-ink-secondary group-hover:text-ink">
                        <Search className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                        <span className="font-medium truncate">
                          {queryLabel ? `Searched "${queryLabel}"` : entry.title || 'Web search'}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-2 text-[11px] font-mono tabular-nums text-ink-muted shrink-0">
                        {providerLabel && <span>{providerLabel}</span>}
                        {duration && <span>{duration}</span>}
                        {results.length > 0 && (
                          <span>
                            {results.length} source{results.length === 1 ? '' : 's'}
                          </span>
                        )}
                        {open ? (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </span>
                    </button>

                    {open && (
                      <div className="space-y-1.5">
                        {results.length > 0 ? (
                          <ul className="divide-y divide-hairline border border-hairline rounded-lg bg-desk/60 overflow-hidden">
                            {results.map((r, rIdx) => (
                              <li key={`${r.url}-${rIdx}`} className="px-3 py-2 hover:bg-paper transition-colors">
                                <div className="flex items-start justify-between gap-2">
                                  <a
                                    href={r.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-2 min-w-0 text-[12.5px] font-medium text-ink hover:text-accent"
                                  >
                                    <SiteLogo url={r.url} domain={r.domain} size="xs" />
                                    <span className="truncate">{r.title}</span>
                                    <ExternalLink className="w-3 h-3 text-ink-faint shrink-0" aria-hidden="true" />
                                  </a>
                                  <span className="text-[11px] font-mono text-ink-muted whitespace-nowrap shrink-0">
                                    {r.evidenceId ? `[${r.evidenceId}] · ` : ''}
                                    {r.domain}
                                  </span>
                                </div>
                                {r.snippet && (
                                  <p className="text-[12px] text-ink-secondary mt-1 pl-5.5 line-clamp-2 leading-relaxed">
                                    {r.snippet}
                                  </p>
                                )}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[12.5px] text-ink-secondary">{entry.text}</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              }

              if (kind === 'page_read') {
                const pages = entry.pagesRead ?? [];
                const open = isExpanded(entry.id, pages.length > 0);
                const totalWords = pages.reduce((acc, p) => acc + (p.wordCount ?? 0), 0);

                return (
                  <div
                    key={entry.id}
                    data-step-kind="page_read"
                    className="border-l border-hairline ml-1.5 pl-4 space-y-2"
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleStep(entry.id, pages.length > 0)}
                      className="w-full flex items-center justify-between gap-2 text-left group"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 text-[12.5px] text-ink-secondary group-hover:text-ink">
                        <BookOpen className="w-3.5 h-3.5 text-accent-bright shrink-0" aria-hidden="true" />
                        <span className="font-medium truncate">
                          {entry.title || `Read ${pages.length} full page${pages.length === 1 ? '' : 's'}`}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-2 text-[11px] font-mono tabular-nums text-ink-muted shrink-0">
                        {totalWords > 0 && <span>{totalWords.toLocaleString()}w</span>}
                        {duration && <span>{duration}</span>}
                        {open ? (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </span>
                    </button>

                    {open && (
                      <div className="space-y-1.5">
                        {pages.length > 0 ? (
                          <ul className="divide-y divide-hairline border border-hairline rounded-lg bg-desk/60 overflow-hidden">
                            {pages.map((p, pIdx) => (
                              <li key={`${p.url}-${pIdx}`} className="px-3 py-2.5 hover:bg-paper transition-colors">
                                <div className="flex items-center justify-between gap-2">
                                  <a
                                    href={p.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-2 min-w-0 text-[12.5px] font-medium text-ink hover:text-accent"
                                  >
                                    <SiteLogo url={p.url} domain={p.domain} size="xs" />
                                    <span className="truncate">{p.title}</span>
                                    <ExternalLink className="w-3 h-3 text-ink-faint shrink-0" aria-hidden="true" />
                                  </a>
                                  <span className="text-[11px] font-mono tabular-nums text-ink-muted whitespace-nowrap shrink-0">
                                    {p.evidenceId ? `[${p.evidenceId}] · ` : ''}
                                    {p.wordCount ? `${p.wordCount.toLocaleString()}w` : p.domain}
                                  </span>
                                </div>
                                {p.excerpt && (
                                  <p className="text-[12px] text-ink-secondary mt-1 pl-5.5 leading-relaxed">
                                    {p.excerpt}
                                  </p>
                                )}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[12.5px] text-ink-secondary">{entry.text}</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              }

              if (kind === 'audit_check') {
                const items = entry.auditItems ?? [];
                const open = isExpanded(entry.id, true);
                return (
                  <div
                    key={entry.id}
                    data-step-kind="audit_check"
                    className="border border-hairline rounded-xl overflow-hidden bg-paper"
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleStep(entry.id, true)}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-desk/60 transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 text-[13px] font-semibold text-ink">
                        <ShieldCheck className="w-4 h-4 text-signal-done shrink-0" aria-hidden="true" />
                        <span className="truncate">{entry.title || 'Claim Verification Ledger'}</span>
                      </span>
                      <span className="inline-flex items-center gap-2 text-[11px] font-mono tabular-nums text-ink-muted shrink-0">
                        {duration && <span>{duration}</span>}
                        {open ? (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </span>
                    </button>

                    {open && items.length > 0 && (
                      <div className="border-t border-hairline divide-y divide-hairline">
                        {items.map((item, iIdx) => {
                          const vColor =
                            item.verdict === 'verified'
                              ? 'text-signal-done'
                              : item.verdict === 'contradicted'
                                ? 'text-signal-error'
                                : 'text-signal-warn';
                          const vLabel =
                            item.verdict === 'verified'
                              ? 'Verified'
                              : item.verdict === 'contradicted'
                                ? 'Contradicted'
                                : 'Needs review';
                          return (
                            <div key={iIdx} className="px-4 py-2.5 text-[12.5px] space-y-1">
                              <div className="flex items-baseline justify-between gap-3">
                                <span className="font-medium text-ink leading-snug">
                                  {item.claimText}
                                </span>
                                <span className="font-mono text-[11.5px] whitespace-nowrap shrink-0 flex items-center gap-2">
                                  <span className="text-ink-muted">[{item.evidenceId}]</span>
                                  <span className={`font-semibold ${vColor}`}>{vLabel}</span>
                                </span>
                              </div>
                              <p className="text-[12px] text-ink-secondary leading-relaxed">
                                {item.note}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              if (kind === 'handoff') {
                const target = entry.handoffTarget || parentName || 'coordinator';
                const targetClickable = memberNameSet.has(target);
                return (
                  <div
                    key={entry.id}
                    data-step-kind="handoff"
                    className="rounded-xl border border-hairline-strong bg-desk/60 px-4 py-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                        <CheckCircle2 className="w-4 h-4 text-signal-done shrink-0" aria-hidden="true" />
                        <span>{entry.title || `Submitted report to ${target}`}</span>
                      </div>
                      <div className="inline-flex items-center gap-2 text-[11px] font-mono text-ink-muted">
                        {targetClickable ? (
                          <button
                            type="button"
                            onClick={() => onSelectAgent(target)}
                            className="inline-flex items-center gap-1 text-accent hover:underline"
                          >
                            <CornerUpRight className="w-3 h-3" aria-hidden="true" />
                            open {target}
                          </button>
                        ) : (
                          <span>→ {target}</span>
                        )}
                      </div>
                    </div>

                    {entry.handoffArtifactTitle && (
                      <div className="text-[12.5px] font-medium text-ink pb-1 border-b border-hairline">
                        {entry.handoffArtifactTitle}
                      </div>
                    )}

                    {entry.handoffReportMarkdown ? (
                      renderSimpleBoldBullets(entry.handoffReportMarkdown)
                    ) : (
                      <p className="text-[12.5px] text-ink-secondary leading-relaxed">
                        {entry.text}
                      </p>
                    )}
                  </div>
                );
              }

              if (kind === 'processing') {
                return (
                  <div
                    key={entry.id}
                    data-step-kind="processing"
                    className="border-l border-hairline ml-1.5 pl-4 py-0.5 space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-ink-secondary">
                      <span className="inline-flex items-center gap-2">
                        <Layers className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        <span>{entry.title || 'Processed findings'}</span>
                      </span>
                      {duration && (
                        <span className="text-[11px] font-mono tabular-nums text-ink-faint">
                          {duration}
                        </span>
                      )}
                    </div>
                    <p className="text-[12.5px] text-ink-secondary leading-relaxed pl-5.5">
                      {entry.text}
                    </p>
                  </div>
                );
              }

              if (kind === 'error') {
                return (
                  <div
                    key={entry.id}
                    data-step-kind="error"
                    className="rounded-lg border border-error-border bg-error-tint px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-signal-error"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      {entry.title && <div className="font-medium">{entry.title}</div>}
                      <p className="leading-relaxed">{entry.text}</p>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={entry.id}
                  data-step-kind="response"
                  className="text-[13px] text-ink leading-[1.65] whitespace-pre-wrap"
                >
                  {entry.text}
                </div>
              );
            })
          )}

          {member.state === 'working' && (
            <div className="flex items-center gap-2.5 py-2 text-[12.5px] text-signal-active font-medium">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
              <span>
                {member.name} is actively thinking, searching, and preparing its report…
              </span>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>
      </div>

      {/* Strict Read-Only Footer */}
      <footer className="shrink-0 h-9 border-t border-hairline bg-desk px-5 flex items-center justify-between gap-3 text-[11.5px] text-ink-muted">
        <div className="inline-flex items-center gap-1.5 min-w-0">
          <Lock className="w-3 h-3 text-ink-faint shrink-0" aria-hidden="true" />
          <span className="truncate">Read-only live stream · Direct messaging disabled</span>
        </div>
        <div className="inline-flex items-center gap-2.5 font-mono tabular-nums shrink-0 text-[11px]">
          <span className="hidden sm:inline-flex items-center gap-1 text-ink-secondary">
            <Globe className="w-3 h-3 text-ink-faint" aria-hidden="true" />
            {member.channels.slice(0, 2).map((c) => `#${c}`).join(' ')}
            {member.channels.length > 2 ? ` +${member.channels.length - 2}` : ''}
          </span>
          <span>
            {member.conversation.length} step{member.conversation.length === 1 ? '' : 's'}
          </span>
        </div>
      </footer>
    </section>
  );
});
