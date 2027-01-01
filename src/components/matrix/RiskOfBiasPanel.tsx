import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Loader2,
  Star,
  X,
} from 'lucide-react';
import { SealCheckIcon } from '../icons';
import type { EvidenceRecord } from '../../council/types';
import { extractSourceLabel } from '../../council/markdownBridge';
import { OptionSelect } from '../ui';
import {
  getRiskOfBiasAssessments,
  getRiskOfBiasTemplates,
  saveRiskOfBiasAssessment,
} from './matrixApi';
import {
  DEFAULT_ROB_TEMPLATES,
  ROB_JUDGMENT_META,
  type RiskOfBiasAssessment,
  type RiskOfBiasDomainRating,
  type RiskOfBiasJudgment,
  type RiskOfBiasTemplate,
  type RiskOfBiasToolId,
  type RiskOfBiasTrafficLightSummary,
} from './matrixTypes';
import { useVirtualRows } from './useVirtualRows';

interface RiskOfBiasPanelProps {
  councilId: string;
  evidence: EvidenceRecord[];
  onInspectEvidence: (evidenceId: string) => void;
}

const TOOL_OPTIONS: Array<{ value: RiskOfBiasToolId; label: string }> = [
  { value: 'rob2', label: 'Cochrane RoB 2 (RCTs)' },
  { value: 'robins_i', label: 'ROBINS-I (Non-Randomized)' },
  { value: 'nos_cohort', label: 'Newcastle-Ottawa (Cohort)' },
  { value: 'nos_case_control', label: 'Newcastle-Ottawa (Case-Control)' },
];

export const RiskOfBiasPanel = memo(function RiskOfBiasPanel({
  councilId,
  evidence,
  onInspectEvidence,
}: RiskOfBiasPanelProps) {
  const [selectedTool, setSelectedTool] = useState<RiskOfBiasToolId>('rob2');
  const [templates, setTemplates] = useState<Record<RiskOfBiasToolId, RiskOfBiasTemplate>>(
    DEFAULT_ROB_TEMPLATES,
  );
  const [assessments, setAssessments] = useState<RiskOfBiasAssessment[]>([]);
  const [summary, setSummary] = useState<RiskOfBiasTrafficLightSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [editingTarget, setEditingTarget] = useState<{
    evidenceId: string;
    domainId: string;
    judgment: RiskOfBiasJudgment;
    stars: number;
    rationale: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getRiskOfBiasTemplates(councilId)
      .then((res) => {
        if (cancelled || !res.templates?.length) return;
        const map = { ...DEFAULT_ROB_TEMPLATES };
        for (const tpl of res.templates) {
          const fallback = DEFAULT_ROB_TEMPLATES[tpl.tool];
          const domainAllowed = tpl.domains?.find((d) => d.allowedJudgments?.length)?.allowedJudgments;
          map[tpl.tool] = {
            ...fallback,
            ...tpl,
            description: tpl.description ?? tpl.studyDesign ?? fallback?.description,
            starBased: tpl.starBased ?? tpl.scoringMode === 'stars',
            allowedJudgments:
              tpl.allowedJudgments?.length
                ? tpl.allowedJudgments
                : domainAllowed ?? fallback?.allowedJudgments,
          };
        }
        setTemplates(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [councilId]);

  const activeKeyRef = useRef(`${councilId}:${selectedTool}`);
  activeKeyRef.current = `${councilId}:${selectedTool}`;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErrorMessage(null);
    setEditingTarget(null);
    setSavingKey(null);
    getRiskOfBiasAssessments(councilId, selectedTool)
      .then((res) => {
        if (cancelled) return;
        setAssessments(res.assessments ?? []);
        setSummary(res.summary ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setAssessments([]);
        setSummary(null);
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to load Risk of Bias assessments.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [councilId, selectedTool]);

  const activeTemplate = templates[selectedTool] ?? DEFAULT_ROB_TEMPLATES[selectedTool];

  const assessmentMap = useMemo(() => {
    const map = new Map<string, RiskOfBiasAssessment>();
    for (const item of assessments) {
      map.set(item.evidenceId, item);
    }
    return map;
  }, [assessments]);

  const virtual = useVirtualRows({
    totalCount: evidence.length,
    estimatedRowHeight: 72,
    overscan: 6,
    defaultViewportHeight: 460,
  });

  const allowedJudgments = activeTemplate.allowedJudgments ?? [
    'low',
    'some_concerns',
    'high',
    'no_information',
  ];

  const handleSaveDomain = useCallback(async () => {
    if (!editingTarget) return;
    const targetKey = `${councilId}:${selectedTool}`;
    const key = `${editingTarget.evidenceId}:${editingTarget.domainId}`;
    setSavingKey(key);
    setErrorMessage(null);
    try {
      const existing = assessmentMap.get(editingTarget.evidenceId);
      const nextDomains: Record<string, RiskOfBiasDomainRating> = {
        ...(existing?.domains ?? {}),
        [editingTarget.domainId]: activeTemplate.starBased
          ? {
              stars: editingTarget.stars,
              judgment: editingTarget.judgment,
              rationale: editingTarget.rationale.trim() || undefined,
            }
          : {
              judgment: editingTarget.judgment,
              rationale: editingTarget.rationale.trim() || undefined,
            },
      };
      const res = await saveRiskOfBiasAssessment(councilId, editingTarget.evidenceId, {
        tool: selectedTool,
        domains: nextDomains,
      });
      if (activeKeyRef.current !== targetKey) return;
      setAssessments((prev) => {
        const idx = prev.findIndex((a) => a.evidenceId === res.assessment.evidenceId);
        if (idx === -1) return [...prev, res.assessment];
        const copy = [...prev];
        copy[idx] = res.assessment;
        return copy;
      });
      setSummary(res.summary);
      setEditingTarget(null);
    } catch (err) {
      if (activeKeyRef.current === targetKey) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to save Risk-of-Bias rating.');
      }
    } finally {
      if (activeKeyRef.current === targetKey) {
        setSavingKey(null);
      }
    }
  }, [activeTemplate.starBased, assessmentMap, councilId, editingTarget, selectedTool]);

  const visibleEvidence =
    virtual.endIndex >= virtual.startIndex
      ? evidence.slice(virtual.startIndex, virtual.endIndex + 1)
      : [];

  return (
    <div className="p-5 space-y-4 bg-paper" data-testid="rob-panel-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <SealCheckIcon className="w-4 h-4 text-accent" aria-hidden="true" />
            <h3 className="text-[14px] font-semibold text-ink">{activeTemplate.name}</h3>
          </div>
          {activeTemplate.description && (
            <p className="text-[12px] text-ink-muted">{activeTemplate.description}</p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <OptionSelect<RiskOfBiasToolId>
            ariaLabel="Risk of bias appraisal tool"
            value={selectedTool}
            onChange={(tool) => {
              setSelectedTool(tool);
              setEditingTarget(null);
            }}
            size="sm"
            minMenuWidth="w-60"
            options={TOOL_OPTIONS}
          />
          {loading && <Loader2 className="w-4 h-4 council-spinner-step text-accent" aria-hidden="true" />}
        </div>
      </div>

      {summary && summary.totalStudies > 0 && (
        <div className="rounded-xl border border-hairline bg-desk p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <span className="font-semibold text-ink-secondary">
              Overall Traffic-Light Distribution ({summary.totalStudies} appraised)
            </span>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
              {Object.entries(summary.overallCounts)
                .filter(([, count]) => count > 0)
                .map(([judgment, count]) => {
                  const meta =
                    ROB_JUDGMENT_META[judgment as RiskOfBiasJudgment] ??
                    ROB_JUDGMENT_META.no_information;
                  return (
                    <span
                      key={judgment}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${meta.badgeClass}`}
                    >
                      <span className={`w-2 h-2 rounded-full ${meta.dotClass}`} aria-hidden="true" />
                      {meta.short}: {count}
                    </span>
                  );
                })}
            </div>
          </div>

          <div className="h-2 w-full rounded-full bg-recessed overflow-hidden flex">
            {(['low', 'some_concerns', 'moderate', 'high', 'serious', 'critical', 'no_information'] as const).map(
              (judgment) => {
                const count = summary.overallCounts[judgment] ?? 0;
                if (count <= 0) return null;
                const widthPct = (count / Math.max(1, summary.totalStudies)) * 100;
                return (
                  <div
                    key={judgment}
                    title={`${ROB_JUDGMENT_META[judgment].label}: ${count}`}
                    className={ROB_JUDGMENT_META[judgment].dotClass}
                    style={{ width: `${widthPct}%` }}
                  />
                );
              },
            )}
          </div>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="text-[12px] text-signal-error bg-error-tint border border-error-border rounded-lg px-3 py-2"
        >
          {errorMessage}
        </div>
      )}

      <div
        ref={virtual.containerRef}
        onScroll={virtual.onScroll}
        className="virtualized-scroller overflow-auto max-h-[56vh] rounded-xl border border-hairline"
      >
        <table className="w-full border-collapse text-left min-w-[760px]">
          <thead className="sticky top-0 z-20">
            <tr className="border-b border-hairline bg-desk text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
              <th className="sticky left-0 z-30 bg-desk py-2.5 pl-4 pr-3 w-[250px] border-r border-hairline sticky-col-shadow">
                Study
              </th>
              {activeTemplate.domains.map((domain) => (
                <th
                  key={domain.id}
                  title={domain.label}
                  className="py-2.5 px-2.5 text-center border-l border-hairline min-w-[110px]"
                >
                  {domain.shortLabel ?? domain.label}
                </th>
              ))}
              <th className="py-2.5 px-3 text-center border-l border-hairline min-w-[115px]">
                Overall
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-hairline bg-paper">
            {virtual.topSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td
                  colSpan={activeTemplate.domains.length + 2}
                  style={{ height: virtual.topSpacerHeight, padding: 0 }}
                />
              </tr>
            )}

            {visibleEvidence.map((ev) => {
              const assessment = assessmentMap.get(ev.id);
              const overall = assessment?.overallJudgment ?? 'no_information';
              const overallMeta =
                ROB_JUDGMENT_META[overall] ?? ROB_JUDGMENT_META.no_information;

              return (
                <tr key={ev.id} className="align-middle hover:bg-desk/40 transition-colors">
                  <td className="sticky left-0 z-10 bg-paper py-2.5 pl-4 pr-3 border-r border-hairline sticky-col-shadow">
                    <button
                      type="button"
                      onClick={() => onInspectEvidence(ev.id)}
                      className="text-left text-[12px] font-medium text-ink hover:text-accent line-clamp-2 leading-snug"
                    >
                      {ev.title}
                    </button>
                    <div className="text-[10.5px] text-ink-muted">
                      {extractSourceLabel(ev.url, ev.title, ev.provider)}
                      {ev.publicationYear ? ` · ${ev.publicationYear}` : ''}
                    </div>
                  </td>

                  {activeTemplate.domains.map((domain) => {
                    const rating = assessment?.domains?.[domain.id];
                    const judgment = rating?.judgment ?? 'no_information';
                    const meta =
                      ROB_JUDGMENT_META[judgment] ?? ROB_JUDGMENT_META.no_information;
                    const isEditing =
                      editingTarget?.evidenceId === ev.id &&
                      editingTarget?.domainId === domain.id;
                    const isSaving = savingKey === `${ev.id}:${domain.id}`;

                    return (
                      <td
                        key={domain.id}
                        className="py-2 px-2 text-center border-l border-hairline"
                      >
                        {isEditing ? (
                          <div className="space-y-1.5 text-left min-w-[155px] p-1.5 rounded-lg bg-desk border border-accent">
                            {activeTemplate.starBased ? (
                              <div className="flex items-center gap-1">
                                {Array.from({ length: domain.maxStars ?? 3 }, (_, i) => i + 1).map(
                                  (starVal) => (
                                    <button
                                      key={starVal}
                                      type="button"
                                      onClick={() =>
                                        setEditingTarget((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                stars: prev.stars === starVal ? starVal - 1 : starVal,
                                              }
                                            : prev,
                                        )
                                      }
                                      className="p-0.5 text-signal-warn"
                                      aria-label={`${starVal} stars`}
                                    >
                                      <Star
                                        className={`w-3.5 h-3.5 ${
                                          starVal <= editingTarget.stars ? 'fill-current' : 'opacity-30'
                                        }`}
                                      />
                                    </button>
                                  ),
                                )}
                              </div>
                            ) : (
                              <OptionSelect<RiskOfBiasJudgment>
                                ariaLabel={`Judgment for ${domain.label}`}
                                value={editingTarget.judgment}
                                onChange={(val) =>
                                  setEditingTarget((prev) =>
                                    prev ? { ...prev, judgment: val } : prev,
                                  )
                                }
                                size="xs"
                                minMenuWidth="w-36"
                                options={allowedJudgments.map((j) => ({
                                  value: j,
                                  label: ROB_JUDGMENT_META[j].label,
                                }))}
                              />
                            )}
                            <input
                              type="text"
                              autoFocus
                              value={editingTarget.rationale}
                              onChange={(e) =>
                                setEditingTarget((prev) =>
                                  prev ? { ...prev, rationale: e.target.value } : prev,
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !isSaving) {
                                  e.preventDefault();
                                  void handleSaveDomain();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingTarget(null);
                                }
                              }}
                              placeholder="Rationale…"
                              className="w-full px-2 py-1 text-[11px] bg-paper border border-hairline rounded text-ink focus:outline-none focus:border-accent"
                            />
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingTarget(null)}
                                className="p-1 text-ink-muted hover:text-ink"
                              >
                                <X className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => void handleSaveDomain()}
                                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2 py-0.5 text-[10.5px] rounded disabled:opacity-50"
                              >
                                {isSaving ? '…' : 'Save'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setEditingTarget({
                                evidenceId: ev.id,
                                domainId: domain.id,
                                judgment,
                                stars: rating?.stars ?? 0,
                                rationale: rating?.rationale ?? '',
                              })
                            }
                            title={rating?.rationale || `Rate ${domain.label}`}
                            data-testid={`rob-cell-${ev.id}-${domain.id}`}
                            className={`inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md border font-mono text-[10.5px] transition-colors hover:opacity-90 ${meta.badgeClass}`}
                          >
                            {activeTemplate.starBased ? (
                              <>
                                <Star className="w-3 h-3 fill-current" aria-hidden="true" />
                                <span>
                                  {rating?.stars ?? 0}/{domain.maxStars ?? 3}
                                </span>
                              </>
                            ) : (
                              <>
                                <span
                                  className={`w-2 h-2 rounded-full ${meta.dotClass}`}
                                  aria-hidden="true"
                                />
                                <span>{meta.short}</span>
                              </>
                            )}
                          </button>
                        )}
                      </td>
                    );
                  })}

                  <td className="py-2 px-3 text-center border-l border-hairline">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border font-mono text-[10.5px] font-medium ${overallMeta.badgeClass}`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${overallMeta.dotClass}`}
                        aria-hidden="true"
                      />
                      {activeTemplate.starBased && typeof assessment?.totalStars === 'number'
                        ? `${assessment.totalStars}/${assessment.maxTotalStars ?? assessment.maxStars ?? 9}★`
                        : overallMeta.short}
                    </span>
                  </td>
                </tr>
              );
            })}

            {virtual.bottomSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td
                  colSpan={activeTemplate.domains.length + 2}
                  style={{ height: virtual.bottomSpacerHeight, padding: 0 }}
                />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
});
