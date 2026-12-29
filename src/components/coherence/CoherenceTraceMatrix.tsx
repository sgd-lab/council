import { useMemo, useState } from 'react';
import {
  ARGUMENT_NODE_KINDS,
  ARGUMENT_NODE_KIND_META,
  MODALITY_META,
  type ArgumentEdge,
  type ArgumentModality,
  type ArgumentNode,
  type CoherenceChapterSummary,
  type CoherenceIssue,
} from '../../council/coherenceTypes';
import { AlertTriangle } from 'lucide-react';
import { OptionSelect } from '../ui';

interface CoherenceTraceMatrixProps {
  nodes: ArgumentNode[];
  edges: ArgumentEdge[];
  issues: CoherenceIssue[];
  chapters: CoherenceChapterSummary[];
  selectedNodeId: string | null;
  onJumpToNode: (node: ArgumentNode) => void;
}

interface TraceChainRow {
  id: string;
  aim: ArgumentNode | null;
  method: ArgumentNode | null;
  result: ArgumentNode | null;
  conclusion: ArgumentNode | null;
  resultToConclusionRelation?: ArgumentEdge['relation'];
  flags: Array<{
    kind: 'orphan_aim' | 'unsupported_conclusion' | 'claim_inflation' | 'contradicts';
    label: string;
    tone: 'error' | 'warn';
  }>;
}

function modalityBadgeClass(modality: ArgumentModality): string {
  switch (modality) {
    case 'tentative':
      return 'bg-desk text-ink-muted border-hairline';
    case 'moderate':
      return 'bg-surface text-ink border-hairline';
    case 'strong':
      return 'bg-warn-tint text-ink border-hairline';
  }
}

export function CoherenceTraceMatrix({
  nodes,
  edges,
  issues,
  chapters,
  selectedNodeId,
  onJumpToNode,
}: CoherenceTraceMatrixProps) {
  const [chapterFilter, setChapterFilter] = useState<string>('all');
  const [issuesOnly, setIssuesOnly] = useState<boolean>(false);

  const openIssuesByNodeId = useMemo(() => {
    const map = new Map<string, CoherenceIssue[]>();
    for (const issue of issues) {
      if (issue.status !== 'open') continue;
      if (issue.sourceNodeId) {
        const list = map.get(issue.sourceNodeId) ?? [];
        list.push(issue);
        map.set(issue.sourceNodeId, list);
      }
      if (issue.targetNodeId) {
        const list = map.get(issue.targetNodeId) ?? [];
        list.push(issue);
        map.set(issue.targetNodeId, list);
      }
    }
    return map;
  }, [issues]);

  const rows = useMemo<TraceChainRow[]>(() => {
    const nodeById = new Map<string, ArgumentNode>();
    for (const n of nodes) nodeById.set(n.id, n);

    const outgoing = new Map<string, ArgumentEdge[]>();
    for (const e of edges) {
      const list = outgoing.get(e.fromId) ?? [];
      list.push(e);
      outgoing.set(e.fromId, list);
    }

    const coveredNodeIds = new Set<string>();
    const resultRows: TraceChainRow[] = [];

    const buildFlags = (
      aim: ArgumentNode | null,
      method: ArgumentNode | null,
      result: ArgumentNode | null,
      conclusion: ArgumentNode | null,
      rel?: ArgumentEdge['relation'],
    ): TraceChainRow['flags'] => {
      const flags: TraceChainRow['flags'] = [];
      if (aim && (!method || !result)) {
        flags.push({
          kind: 'orphan_aim',
          label: method ? 'Aim lacks Result' : 'Orphan Aim',
          tone: 'error',
        });
      }
      if (conclusion && !result) {
        flags.push({
          kind: 'unsupported_conclusion',
          label: 'Unsupported Conclusion',
          tone: 'warn',
        });
      }
      if (
        rel === 'inflates' ||
        (result?.modality === 'tentative' && conclusion?.modality === 'strong')
      ) {
        flags.push({
          kind: 'claim_inflation',
          label: 'Claim Inflation',
          tone: 'error',
        });
      } else if (rel === 'contradicts') {
        flags.push({
          kind: 'contradicts',
          label: 'Contradicts Result',
          tone: 'error',
        });
      }
      return flags;
    };

    // 1. Trace from every Aim forward (Aim -> Method -> Result -> Conclusion)
    const aims = nodes
      .filter((n) => n.kind === 'aim')
      .sort((a, b) => a.chapterOrder - b.chapterOrder || a.charOffset - b.charOffset);

    for (const aim of aims) {
      coveredNodeIds.add(aim.id);
      const methodEdges = (outgoing.get(aim.id) ?? []).filter(
        (e) => nodeById.get(e.toId)?.kind === 'method',
      );
      if (methodEdges.length === 0) {
        resultRows.push({
          id: `row-aim-${aim.id}`,
          aim,
          method: null,
          result: null,
          conclusion: null,
          flags: buildFlags(aim, null, null, null),
        });
        continue;
      }

      for (const me of methodEdges) {
        const method = nodeById.get(me.toId) ?? null;
        if (!method) continue;
        coveredNodeIds.add(method.id);

        const resEdges = (outgoing.get(method.id) ?? []).filter(
          (e) => nodeById.get(e.toId)?.kind === 'result',
        );
        if (resEdges.length === 0) {
          resultRows.push({
            id: `row-am-${aim.id}-${method.id}`,
            aim,
            method,
            result: null,
            conclusion: null,
            flags: buildFlags(aim, method, null, null),
          });
          continue;
        }

        for (const re of resEdges) {
          const result = nodeById.get(re.toId) ?? null;
          if (!result) continue;
          coveredNodeIds.add(result.id);

          const concEdges = (outgoing.get(result.id) ?? []).filter(
            (e) => nodeById.get(e.toId)?.kind === 'conclusion',
          );
          if (concEdges.length === 0) {
            resultRows.push({
              id: `row-amr-${aim.id}-${method.id}-${result.id}`,
              aim,
              method,
              result,
              conclusion: null,
              flags: buildFlags(aim, method, result, null),
            });
            continue;
          }

          for (const ce of concEdges) {
            const conclusion = nodeById.get(ce.toId) ?? null;
            if (!conclusion) continue;
            coveredNodeIds.add(conclusion.id);
            resultRows.push({
              id: `row-amrc-${aim.id}-${method.id}-${result.id}-${conclusion.id}`,
              aim,
              method,
              result,
              conclusion,
              resultToConclusionRelation: ce.relation,
              flags: buildFlags(aim, method, result, conclusion, ce.relation),
            });
          }
        }
      }
    }

    // 2. Uncovered Method -> Result -> Conclusion chains
    const uncoveredMethods = nodes.filter(
      (n) => n.kind === 'method' && !coveredNodeIds.has(n.id),
    );
    for (const method of uncoveredMethods) {
      coveredNodeIds.add(method.id);
      const resEdges = (outgoing.get(method.id) ?? []).filter(
        (e) => nodeById.get(e.toId)?.kind === 'result',
      );
      if (resEdges.length === 0) {
        resultRows.push({
          id: `row-m-${method.id}`,
          aim: null,
          method,
          result: null,
          conclusion: null,
          flags: [],
        });
        continue;
      }
      for (const re of resEdges) {
        const result = nodeById.get(re.toId) ?? null;
        if (!result) continue;
        coveredNodeIds.add(result.id);
        const concEdges = (outgoing.get(result.id) ?? []).filter(
          (e) => nodeById.get(e.toId)?.kind === 'conclusion',
        );
        if (concEdges.length === 0) {
          resultRows.push({
            id: `row-mr-${method.id}-${result.id}`,
            aim: null,
            method,
            result,
            conclusion: null,
            flags: [],
          });
          continue;
        }
        for (const ce of concEdges) {
          const conclusion = nodeById.get(ce.toId) ?? null;
          if (!conclusion) continue;
          coveredNodeIds.add(conclusion.id);
          resultRows.push({
            id: `row-mrc-${method.id}-${result.id}-${conclusion.id}`,
            aim: null,
            method,
            result,
            conclusion,
            resultToConclusionRelation: ce.relation,
            flags: buildFlags(null, method, result, conclusion, ce.relation),
          });
        }
      }
    }

    // 3. Uncovered Result -> Conclusion pairs
    const uncoveredResults = nodes.filter(
      (n) => n.kind === 'result' && !coveredNodeIds.has(n.id),
    );
    for (const result of uncoveredResults) {
      coveredNodeIds.add(result.id);
      const concEdges = (outgoing.get(result.id) ?? []).filter(
        (e) => nodeById.get(e.toId)?.kind === 'conclusion',
      );
      if (concEdges.length === 0) {
        resultRows.push({
          id: `row-r-${result.id}`,
          aim: null,
          method: null,
          result,
          conclusion: null,
          flags: [],
        });
        continue;
      }
      for (const ce of concEdges) {
        const conclusion = nodeById.get(ce.toId) ?? null;
        if (!conclusion) continue;
        coveredNodeIds.add(conclusion.id);
        resultRows.push({
          id: `row-rc-${result.id}-${conclusion.id}`,
          aim: null,
          method: null,
          result,
          conclusion,
          resultToConclusionRelation: ce.relation,
          flags: buildFlags(null, null, result, conclusion, ce.relation),
        });
      }
    }

    // 4. Uncovered Conclusions (typically Unsupported Conclusions!)
    const uncoveredConclusions = nodes.filter(
      (n) => n.kind === 'conclusion' && !coveredNodeIds.has(n.id),
    );
    for (const conclusion of uncoveredConclusions) {
      coveredNodeIds.add(conclusion.id);
      resultRows.push({
        id: `row-c-${conclusion.id}`,
        aim: null,
        method: null,
        result: null,
        conclusion,
        flags: buildFlags(null, null, null, conclusion),
      });
    }

    // Sort flagged rows first so coherence breakdowns stand out immediately
    return resultRows.sort((a, b) => {
      const flagDiff = (b.flags.length > 0 ? 1 : 0) - (a.flags.length > 0 ? 1 : 0);
      if (flagDiff !== 0) return flagDiff;
      const aOrder = a.aim?.chapterOrder ?? a.method?.chapterOrder ?? a.result?.chapterOrder ?? a.conclusion?.chapterOrder ?? 0;
      const bOrder = b.aim?.chapterOrder ?? b.method?.chapterOrder ?? b.result?.chapterOrder ?? b.conclusion?.chapterOrder ?? 0;
      return aOrder - bOrder;
    });
  }, [nodes, edges]);

  const filteredRows = useMemo(() => {
    return rows.filter((row) => {
      if (issuesOnly && row.flags.length === 0) return false;
      if (chapterFilter !== 'all') {
        const matchesChapter =
          row.aim?.chapterId === chapterFilter ||
          row.method?.chapterId === chapterFilter ||
          row.result?.chapterId === chapterFilter ||
          row.conclusion?.chapterId === chapterFilter;
        if (!matchesChapter) return false;
      }
      return true;
    });
  }, [rows, chapterFilter, issuesOnly]);

  const renderNodeCell = (
    node: ArgumentNode | null,
    colKind: (typeof ARGUMENT_NODE_KINDS)[number],
    row: TraceChainRow,
  ) => {
    if (!node) {
      const isMissingLink =
        (colKind === 'method' && row.aim !== null && !row.method) ||
        (colKind === 'result' &&
          ((row.aim !== null && !row.result) || (row.conclusion !== null && !row.result)));
      return (
        <div
          className={`h-full min-h-[84px] rounded-md border border-dashed px-2.5 py-2 flex items-center justify-center text-[11px] ${
            isMissingLink
              ? 'border-[var(--color-error,#dc2626)]/40 bg-error-tint/35 text-[var(--color-error,#b91c1c)]'
              : 'border-hairline/70 bg-desk/35 text-ink-muted/70'
          }`}
        >
          {isMissingLink
            ? colKind === 'method'
              ? 'No linked method'
              : 'No grounding result'
            : '—'}
        </div>
      );
    }

    const nodeIssues = openIssuesByNodeId.get(node.id) ?? [];
    const hasOrphan =
      colKind === 'aim' &&
      (row.flags.some((f) => f.kind === 'orphan_aim') ||
        nodeIssues.some((i) => i.kind === 'orphan_aim'));
    const hasInflation =
      (colKind === 'conclusion' || colKind === 'result') &&
      row.flags.some((f) => f.kind === 'claim_inflation');
    const hasUnsupported =
      colKind === 'conclusion' &&
      (row.flags.some((f) => f.kind === 'unsupported_conclusion') ||
        nodeIssues.some((i) => i.kind === 'unsupported_conclusion'));
    const isSelected = selectedNodeId === node.id;

    let cardTone = 'border-hairline bg-surface hover:border-ink/40';
    if (hasOrphan || (colKind === 'conclusion' && hasInflation)) {
      cardTone = 'border-[var(--color-error,#dc2626)]/60 bg-error-tint/55 hover:border-[var(--color-error,#dc2626)]';
    } else if (hasUnsupported) {
      cardTone = 'border-[var(--color-warn,#d97706)]/60 bg-warn-tint/55 hover:border-[var(--color-warn,#d97706)]';
    }

    return (
      <button
        type="button"
        onClick={() => onJumpToNode(node)}
        title={`Jump to Ch. ${node.chapterOrder + 1} (${node.chapterTitle}) · ${node.sectionHeading}`}
        className={`w-full h-full min-h-[84px] text-left rounded-md border px-2.5 py-2 transition-colors flex flex-col gap-1.5 cursor-pointer ${cardTone} ${
          isSelected ? 'ring-2 ring-ink/35' : ''
        }`}
      >
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-ink-muted bg-desk px-1.5 py-0.5 rounded border border-hairline/70 tabular-nums">
            Ch. {node.chapterOrder + 1}
          </span>
          <span
            className={`inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded border ${modalityBadgeClass(
              node.modality,
            )}`}
            title={
              node.modalityTriggers?.length
                ? `Modality triggers: ${node.modalityTriggers.join(', ')}`
                : MODALITY_META[node.modality].description
            }
          >
            {MODALITY_META[node.modality].label}
          </span>
        </div>

        <p className="text-[11.5px] leading-[1.45] text-ink line-clamp-3">
          {node.text}
        </p>

        <div className="mt-auto pt-1 flex items-center justify-between gap-1.5 text-[10px] text-ink-muted">
          <span className="truncate">{node.sectionHeading}</span>
          {hasOrphan && (
            <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-semibold text-[var(--color-error,#b91c1c)]">
              <AlertTriangle className="w-3 h-3" aria-hidden />
              Orphan
            </span>
          )}
          {colKind === 'conclusion' && hasInflation && (
            <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-semibold text-[var(--color-error,#b91c1c)]">
              <AlertTriangle className="w-3 h-3" aria-hidden />
              Inflated
            </span>
          )}
          {colKind === 'conclusion' && !hasInflation && hasUnsupported && (
            <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-semibold text-[var(--color-warn,#b45309)]">
              <AlertTriangle className="w-3 h-3" aria-hidden />
              Unsupported
            </span>
          )}
        </div>
      </button>
    );
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Compact filter toolbar */}
      <div className="px-4 py-2 border-b border-hairline bg-desk/50 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <label className="text-[11px] text-ink-muted" htmlFor="coherence-matrix-chapter-filter">
            Chapter
          </label>
          <OptionSelect
            id="coherence-matrix-chapter-filter"
            ariaLabel="Filter trace matrix by chapter"
            value={chapterFilter}
            onChange={setChapterFilter}
            options={[
              {
                value: 'all',
                label: 'All chapters',
                meta: `${chapters.length}`,
              },
              ...chapters.map((ch) => ({
                value: ch.chapterId,
                label: `Ch. ${ch.orderIndex + 1}: ${ch.title}`,
              })),
            ]}
            size="xs"
            minMenuWidth="w-[240px]"
            className="max-w-[220px] bg-surface"
          />

          <label className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-muted cursor-pointer ml-2 select-none">
            <input
              type="checkbox"
              checked={issuesOnly}
              onChange={(e) => setIssuesOnly(e.target.checked)}
              className="rounded border-hairline accent-ink"
            />
            Flagged chains only
          </label>
        </div>

        <span className="text-[11px] text-ink-muted tabular-nums">
          {filteredRows.length} {filteredRows.length === 1 ? 'argument thread' : 'argument threads'} · Click any cell to jump to chapter
        </span>
      </div>

      {/* 4-column Traceability Matrix */}
      <div className="flex-1 overflow-auto p-3">
        {filteredRows.length === 0 ? (
          <div className="h-48 rounded-lg border border-dashed border-hairline flex flex-col items-center justify-center text-center px-6">
            <p className="text-[13px] font-medium text-ink">
              {issuesOnly
                ? 'No flagged argument chains in this view.'
                : 'No argument nodes extracted yet.'}
            </p>
            <p className="text-[11.5px] text-ink-muted mt-1 max-w-md">
              {issuesOnly
                ? 'Uncheck "Flagged chains only" to inspect all linked Aim → Method → Result → Conclusion threads.'
                : 'Run coherence analysis to extract aims, methods, results, and conclusions across chapters.'}
            </p>
          </div>
        ) : (
          <div className="min-w-[560px]">
            {/* Sticky column headers */}
            <div className="grid grid-cols-4 gap-2 pb-2 mb-2 border-b border-hairline sticky top-0 bg-surface z-10">
              {ARGUMENT_NODE_KINDS.map((kind) => (
                <div key={kind} className="px-0.5 min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink">
                    {ARGUMENT_NODE_KIND_META[kind].label}
                  </div>
                  <div className="text-[10px] text-ink-muted truncate">
                    {ARGUMENT_NODE_KIND_META[kind].description}
                  </div>
                </div>
              ))}
            </div>

            {/* Thread rows */}
            <div className="flex flex-col gap-2">
              {filteredRows.map((row) => (
                <div
                  key={row.id}
                  className={`rounded-lg border p-2 transition-colors ${
                    row.flags.length > 0
                      ? 'border-[var(--color-error,#dc2626)]/35 bg-desk/35'
                      : 'border-hairline/70 bg-desk/20'
                  }`}
                >
                  {row.flags.length > 0 && (
                    <div className="flex items-center gap-1.5 mb-2 flex-wrap">
                      {row.flags.map((flag, idx) => (
                        <span
                          key={`${row.id}-flag-${idx}`}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium border ${
                            flag.tone === 'error'
                              ? 'bg-error-tint text-[var(--color-error,#b91c1c)] border-[var(--color-error,#dc2626)]/35'
                              : 'bg-warn-tint text-[var(--color-warn,#b45309)] border-[var(--color-warn,#d97706)]/35'
                          }`}
                        >
                          <AlertTriangle className="w-3 h-3" aria-hidden />
                          {flag.label}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-4 gap-2 items-stretch">
                    {renderNodeCell(row.aim, 'aim', row)}
                    {renderNodeCell(row.method, 'method', row)}
                    {renderNodeCell(row.result, 'result', row)}
                    {renderNodeCell(row.conclusion, 'conclusion', row)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
