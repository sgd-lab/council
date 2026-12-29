import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, FileText, GitMerge, RefreshCw } from 'lucide-react';
import {
  councilClient,
  type LibraryDocument,
  type LibraryDuplicateCandidate,
  type LibraryDuplicateCluster,
  type LibraryMergeResponse,
} from '../../council/client';
import type { LibraryReadingStatus } from '../../council/types';
import {
  getReadingStatusMeta,
  normalizeReadingStatus,
  pickHighestReadingStatus,
} from '../../council/libraryReadingStatus';
import {
  Button,
  DisclosurePanel,
  EmptyState,
  ResponsiveDrawer,
  Skeleton,
  Spinner,
  StatusBanner,
} from '../ui';

export interface MergeDuplicatesDrawerProps {
  open: boolean;
  /** Optional manually-selected documents to merge directly (when user picks 2+ rows). */
  manualDocs?: LibraryDocument[] | null;
  onClose: () => void;
  onMerged: (result: LibraryMergeResponse) => void;
}

interface FieldSelections {
  primaryId: string;
  title: string;
  authorsKey: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  readingStatus: LibraryReadingStatus;
}

function formatAuthorsShort(authors?: string[] | string | null): string {
  if (!authors) return 'No authors';
  const arr = Array.isArray(authors) ? authors : [authors];
  const clean = arr.map((a) => String(a).trim()).filter(Boolean);
  if (clean.length === 0) return 'No authors';
  if (clean.length <= 2) return clean.join(', ');
  return `${clean[0]} et al. (${clean.length})`;
}

function buildManualCluster(docs: LibraryDocument[]): LibraryDuplicateCluster {
  const candidates: LibraryDuplicateCandidate[] = docs.map((d) => ({
    ...d,
    sha256: '',
    authors: Array.isArray(d.authors)
      ? d.authors
      : typeof d.authors === 'string' && d.authors.trim()
        ? [d.authors.trim()]
        : [],
    year:
      typeof d.year === 'number'
        ? d.year
        : typeof d.year === 'string' && /^\d{4}$/.test(d.year.trim())
          ? Number(d.year.trim())
          : null,
    venue: d.venue ?? null,
    doi: d.doi ?? null,
    arxivId: d.arxivId ?? null,
    pmid: d.pmid ?? null,
    sourceUrl: d.sourceUrl ?? null,
    executiveSummary: d.executiveSummary ?? '',
    readingStatus: normalizeReadingStatus(d.readingStatus),
    hasFile: Boolean(d.hasFile),
    pageCount: d.pageCount ?? 0,
    wordCount: d.wordCount ?? 0,
    createdAt: d.createdAt ?? d.addedAt ?? '',
    updatedAt: d.updatedAt ?? d.createdAt ?? '',
  }));

  const sorted = [...candidates].sort((a, b) => {
    if (a.hasFile !== b.hasFile) return a.hasFile ? -1 : 1;
    if (a.pageCount !== b.pageCount) return b.pageCount - a.pageCount;
    return b.authors.length - a.authors.length;
  });
  const primary = sorted[0]!;
  const tags = Array.from(new Set(candidates.flatMap((c) => c.tags ?? []))).sort();
  const collectionIds = Array.from(new Set(candidates.flatMap((c) => c.collectionIds ?? [])));
  const linkedCouncilIds = Array.from(new Set(candidates.flatMap((c) => c.linkedCouncilIds ?? [])));

  return {
    clusterId: `manual-${sorted.map((c) => c.id).join('-')}`,
    matchReason: 'similar_title',
    matchLabel: 'Selected manually',
    confidence: 1,
    suggestedPrimaryId: primary.id,
    documents: sorted,
    suggestedMerged: {
      title: primary.title,
      authors: sorted.find((c) => c.authors.length > 0)?.authors ?? [],
      year: sorted.find((c) => c.year != null)?.year ?? null,
      venue: sorted.find((c) => c.venue)?.venue ?? null,
      doi: sorted.find((c) => c.doi)?.doi ?? null,
      arxivId: sorted.find((c) => c.arxivId)?.arxivId ?? null,
      pmid: sorted.find((c) => c.pmid)?.pmid ?? null,
      sourceUrl: sorted.find((c) => c.sourceUrl)?.sourceUrl ?? null,
      executiveSummary:
        sorted.reduce((best, c) => ((c.executiveSummary ?? '').length > best.length ? (c.executiveSummary ?? '') : best), ''),
      readingStatus: pickHighestReadingStatus(candidates.map((c) => c.readingStatus)),
      tags,
      collectionIds,
      linkedCouncilIds,
    },
  };
}

function defaultSelectionsForCluster(cluster: LibraryDuplicateCluster): FieldSelections {
  const m = cluster.suggestedMerged;
  return {
    primaryId: cluster.suggestedPrimaryId,
    title: m.title,
    authorsKey: JSON.stringify(m.authors),
    authors: m.authors,
    year: m.year,
    venue: m.venue,
    doi: m.doi,
    readingStatus: m.readingStatus,
  };
}

export function MergeDuplicatesDrawer({
  open,
  manualDocs = null,
  onClose,
  onMerged,
}: MergeDuplicatesDrawerProps) {
  const isManualMode = Boolean(manualDocs && manualDocs.length >= 2);
  const abortRef = useRef<AbortController | null>(null);

  const [loading, setLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [clusters, setClusters] = useState<LibraryDuplicateCluster[]>([]);
  const [activeClusterIndex, setActiveClusterIndex] = useState(0);
  const [selections, setSelections] = useState<FieldSelections | null>(null);
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergedSummary, setMergedSummary] = useState<string | null>(null);

  const loadScan = useCallback(async (refresh = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setScanError(null);
    try {
      const res = await councilClient.scanLibraryDuplicates({ refresh, signal: controller.signal });
      if (controller.signal.aborted) return;
      setClusters(res.clusters);
      setActiveClusterIndex(0);
      setSelections(res.clusters[0] ? defaultSelectionsForCluster(res.clusters[0]) : null);
    } catch (err) {
      if (controller.signal.aborted) return;
      setScanError(err instanceof Error ? err.message : 'Unable to scan library for duplicates.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      setMergeError(null);
      setMergedSummary(null);
      return;
    }
    setMergeError(null);
    setMergedSummary(null);
    if (isManualMode && manualDocs) {
      const manualCluster = buildManualCluster(manualDocs);
      setClusters([manualCluster]);
      setActiveClusterIndex(0);
      setSelections(defaultSelectionsForCluster(manualCluster));
      setLoading(false);
      setScanError(null);
    } else {
      void loadScan(false);
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [open, isManualMode, manualDocs, loadScan]);

  const activeCluster = clusters[activeClusterIndex] ?? null;

  const selectCluster = (idx: number) => {
    const next = clusters[idx];
    if (!next) return;
    setActiveClusterIndex(idx);
    setSelections(defaultSelectionsForCluster(next));
    setMergeError(null);
  };

  // Collect distinct values per field so user only has to choose when papers disagree
  const distinctOptions = useMemo(() => {
    if (!activeCluster) return null;
    const docs = activeCluster.documents;
    const titles = Array.from(new Set(docs.map((d) => d.title.trim()).filter(Boolean)));
    const authorMap = new Map<string, string[]>();
    for (const d of docs) {
      if (d.authors.length > 0) {
        const key = JSON.stringify(d.authors);
        if (!authorMap.has(key)) authorMap.set(key, d.authors);
      }
    }
    const years = Array.from(
      new Set(docs.map((d) => d.year).filter((y): y is number => typeof y === 'number')),
    );
    const venues = Array.from(
      new Set(docs.map((d) => d.venue?.trim()).filter((v): v is string => Boolean(v))),
    );
    const dois = Array.from(
      new Set(docs.map((d) => d.doi?.trim()).filter((v): v is string => Boolean(v))),
    );
    const totalAnnotations = docs.reduce((sum, d) => sum + (d.annotationCount ?? 0), 0);
    return {
      titles,
      authorLists: Array.from(authorMap.entries()),
      years,
      venues,
      dois,
      totalAnnotations,
    };
  }, [activeCluster]);

  const handleConfirmMerge = async () => {
    if (!activeCluster || !selections || merging) return;
    const duplicateIds = activeCluster.documents
      .map((d) => d.id)
      .filter((id) => id !== selections.primaryId);
    if (duplicateIds.length === 0) return;

    setMerging(true);
    setMergeError(null);
    try {
      const res = await councilClient.mergeLibraryDuplicates({
        primaryId: selections.primaryId,
        duplicateIds,
        resolved: {
          title: selections.title,
          authors: selections.authors,
          year: selections.year,
          venue: selections.venue,
          doi: selections.doi,
          readingStatus: selections.readingStatus,
          tags: activeCluster.suggestedMerged.tags,
          collectionIds: activeCluster.suggestedMerged.collectionIds,
          executiveSummary: activeCluster.suggestedMerged.executiveSummary,
        },
      });
      onMerged(res);

      const parts = [`Merged ${res.mergedCount + 1} records into “${res.document.title}”.`];
      if (res.transferredAnnotations > 0) {
        parts.push(`Preserved ${res.transferredAnnotations} highlight${res.transferredAnnotations === 1 ? '' : 's'}.`);
      }
      if (res.remappedSessions > 0) {
        parts.push(`Updated ${res.remappedSessions} linked draft${res.remappedSessions === 1 ? '' : 's'}.`);
      }
      setMergedSummary(parts.join(' '));

      if (isManualMode) {
        setClusters([]);
        setSelections(null);
        onClose();
      } else {
        const remaining = clusters.filter((_, i) => i !== activeClusterIndex);
        setClusters(remaining);
        const nextIdx = Math.min(activeClusterIndex, Math.max(0, remaining.length - 1));
        setActiveClusterIndex(nextIdx);
        setSelections(remaining[nextIdx] ? defaultSelectionsForCluster(remaining[nextIdx]!) : null);
      }
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : 'Unable to merge duplicate papers.');
    } finally {
      setMerging(false);
    }
  };

  return (
    <ResponsiveDrawer
      open={open}
      onClose={onClose}
      size="lg"
      data-testid="merge-duplicates-drawer"
      title={isManualMode ? 'Merge Selected Papers' : 'Merge Duplicate Papers'}
      subtitle={
        isManualMode
          ? `Combine ${manualDocs?.length ?? 0} selected entries into one canonical paper`
          : 'Review matching papers and merge without losing notes or links'
      }
      icon={<GitMerge className="size-4 text-accent" aria-hidden="true" />}
      headerActions={
        !isManualMode ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void loadScan(true)}
            disabled={loading || merging}
            aria-label="Rescan library for duplicates"
          >
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Rescan</span>
          </Button>
        ) : undefined
      }
      bodyClassName="px-5 py-4"
      footer={
        activeCluster && selections ? (
          <div className="flex items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={merging}>
              Close
            </Button>
            <Button
              size="sm"
              onClick={() => void handleConfirmMerge()}
              disabled={merging}
              data-testid="merge-duplicates-confirm-btn"
            >
              {merging ? <Spinner size="xs" /> : <GitMerge className="size-3.5" aria-hidden="true" />}
              <span>
                {merging
                  ? 'Merging…'
                  : `Merge ${activeCluster.documents.length} papers into 1`}
              </span>
            </Button>
          </div>
        ) : (
          <div className="flex justify-end">
            <Button variant="outline" size="sm" onClick={onClose}>
              Done
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {mergedSummary && (
          <StatusBanner
            tone="success"
            title="Duplicate papers merged"
            description={mergedSummary}
            onDismiss={() => setMergedSummary(null)}
          />
        )}

        {(scanError || mergeError) && (
          <StatusBanner
            tone="error"
            title={scanError ? 'Duplicate scan failed' : 'Merge failed'}
            description={scanError || mergeError || ''}
            onDismiss={() => {
              setScanError(null);
              setMergeError(null);
            }}
          />
        )}

        {loading ? (
          <div className="space-y-3 py-2" aria-busy="true" aria-label="Scanning library for duplicates">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-24 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
        ) : clusters.length === 0 ? (
          <div className="py-8">
            <EmptyState
              data-testid="merge-duplicates-empty"
              icon={<CheckCircle2 className="size-5 text-signal-done" />}
              title="No duplicate papers found"
              description="Every paper in your library has a unique file hash, DOI, and title. You can also select any two papers manually in the list to merge them."
            />
          </div>
        ) : activeCluster && selections && distinctOptions ? (
          <>
            {/* Cluster Selector when multiple duplicate groups exist */}
            {clusters.length > 1 && (
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-hairline">
                <div className="text-xs text-ink-muted tabular-nums">
                  Group <span className="font-mono font-medium text-ink">{activeClusterIndex + 1}</span> of{' '}
                  <span className="font-mono font-medium text-ink">{clusters.length}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={activeClusterIndex === 0 || merging}
                    onClick={() => selectCluster(activeClusterIndex - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={activeClusterIndex >= clusters.length - 1 || merging}
                    onClick={() => selectCluster(activeClusterIndex + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}

            {/* Match Reason & Summary */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <div className="flex items-center gap-2">
                <span className="font-medium text-ink">{activeCluster.matchLabel}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {activeCluster.documents.length} matching records
                </span>
              </div>
              <span className="font-mono tabular-nums">
                {Math.round(activeCluster.confidence * 100)}% confidence
              </span>
            </div>

            {/* Step 1: Choose Primary Record */}
            <section className="space-y-2" aria-label="Choose canonical record">
              <div className="text-xs font-medium text-ink-muted">
                1. Choose the primary record to keep
              </div>
              <div className="divide-y divide-hairline rounded-lg border border-hairline overflow-hidden bg-surface">
                {activeCluster.documents.map((candidate) => {
                  const isPrimary = selections.primaryId === candidate.id;
                  const statusMeta = getReadingStatusMeta(candidate.readingStatus);
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      onClick={() =>
                        setSelections((prev) => (prev ? { ...prev, primaryId: candidate.id } : prev))
                      }
                      aria-pressed={isPrimary}
                      data-testid={`merge-candidate-${candidate.id}`}
                      className={`w-full text-left px-3.5 py-3 flex items-start gap-3 transition-colors ${
                        isPrimary ? 'bg-accent-tint/40' : 'hover:bg-desk/60'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 size-4 rounded-full border flex items-center justify-center shrink-0 ${
                          isPrimary ? 'border-primary bg-primary text-on-primary' : 'border-border-strong'
                        }`}
                      >
                        {isPrimary && <Check className="size-2.5" />}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[13px] font-medium text-ink break-words">
                            {candidate.title}
                          </span>
                          <span className="text-[11px] font-medium text-ink-muted shrink-0">
                            {isPrimary ? 'Keep primary' : 'Merge & remove'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-muted">
                          <span>{formatAuthorsShort(candidate.authors)}</span>
                          {candidate.year && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{candidate.year}</span>
                            </>
                          )}
                          {candidate.venue && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[200px]">{candidate.venue}</span>
                            </>
                          )}
                          {candidate.doi && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-[10.5px]">DOI:{candidate.doi}</span>
                            </>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-muted">
                          <span className="inline-flex items-center gap-1">
                            <FileText className="size-3" aria-hidden="true" />
                            <span>
                              {candidate.hasFile
                                ? `${candidate.filename} (${candidate.pageCount} pp)`
                                : 'Metadata only'}
                            </span>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <span className={`size-1.5 rounded-full ${statusMeta.dotClassName}`} />
                            <span>{statusMeta.label}</span>
                          </span>
                          {(candidate.annotationCount ?? 0) > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {candidate.annotationCount} highlight{candidate.annotationCount === 1 ? '' : 's'}
                              </span>
                            </>
                          )}
                          {candidate.tags.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Tags: {candidate.tags.join(', ')}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Step 2: Resolve Differing Fields (only when variants exist) */}
            {(distinctOptions.titles.length > 1 ||
              distinctOptions.authorLists.length > 1 ||
              distinctOptions.years.length > 1 ||
              distinctOptions.venues.length > 1 ||
              distinctOptions.dois.length > 1) && (
              <section className="space-y-3 pt-1" aria-label="Choose fields to keep">
                <div className="text-xs font-medium text-ink-muted">
                  2. Resolve differing bibliographic fields
                </div>

                {distinctOptions.titles.length > 1 && (
                  <div className="space-y-1">
                    <div className="text-[11px] text-ink-muted">Title</div>
                    <div className="space-y-1">
                      {distinctOptions.titles.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setSelections((prev) => (prev ? { ...prev, title: t } : prev))}
                          className={`w-full text-left px-3 py-1.5 rounded-md border text-[12px] transition-colors ${
                            selections.title === t
                              ? 'border-accent bg-accent-tint/40 text-ink font-medium'
                              : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {distinctOptions.authorLists.length > 1 && (
                  <div className="space-y-1">
                    <div className="text-[11px] text-ink-muted">Authors</div>
                    <div className="space-y-1">
                      {distinctOptions.authorLists.map(([key, list]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() =>
                            setSelections((prev) =>
                              prev ? { ...prev, authorsKey: key, authors: list } : prev,
                            )
                          }
                          className={`w-full text-left px-3 py-1.5 rounded-md border text-[12px] transition-colors ${
                            selections.authorsKey === key
                              ? 'border-accent bg-accent-tint/40 text-ink font-medium'
                              : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                          }`}
                        >
                          {list.join(', ')}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {distinctOptions.years.length > 1 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-ink-muted">Year</div>
                      <div className="flex flex-wrap gap-1.5">
                        {distinctOptions.years.map((y) => (
                          <button
                            key={y}
                            type="button"
                            onClick={() => setSelections((prev) => (prev ? { ...prev, year: y } : prev))}
                            className={`px-2.5 py-1 rounded-md border font-mono text-[12px] tabular-nums transition-colors ${
                              selections.year === y
                                ? 'border-accent bg-accent-tint/40 text-ink font-medium'
                                : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                            }`}
                          >
                            {y}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {distinctOptions.venues.length > 1 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-ink-muted">Venue / Journal</div>
                      <div className="flex flex-wrap gap-1.5">
                        {distinctOptions.venues.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setSelections((prev) => (prev ? { ...prev, venue: v } : prev))}
                            className={`px-2.5 py-1 rounded-md border text-[12px] transition-colors ${
                              selections.venue === v
                                ? 'border-accent bg-accent-tint/40 text-ink font-medium'
                                : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                            }`}
                          >
                            {v}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {distinctOptions.dois.length > 1 && (
                  <div className="space-y-1">
                    <div className="text-[11px] text-ink-muted">DOI</div>
                    <div className="flex flex-wrap gap-1.5">
                      {distinctOptions.dois.map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setSelections((prev) => (prev ? { ...prev, doi: d } : prev))}
                          className={`px-2.5 py-1 rounded-md border font-mono text-[11.5px] transition-colors ${
                            selections.doi === d
                              ? 'border-accent bg-accent-tint/40 text-ink font-medium'
                              : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                          }`}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* What will be automatically preserved */}
            <DisclosurePanel
              title="Preserved on merge"
              subtitle={`${activeCluster.suggestedMerged.tags.length} tags · ${getReadingStatusMeta(selections.readingStatus).label} · ${distinctOptions.totalAnnotations} highlights`}
              defaultOpen={true}
            >
              <ul className="space-y-1 text-[12px] text-ink-muted">
                <li>
                  <span className="text-ink font-medium">Reading status:</span>{' '}
                  {getReadingStatusMeta(selections.readingStatus).label} (automatically keeps the most advanced reading status)
                </li>
                <li>
                  <span className="text-ink font-medium">Tags combined:</span>{' '}
                  {activeCluster.suggestedMerged.tags.length > 0
                    ? activeCluster.suggestedMerged.tags.join(', ')
                    : 'None'}
                </li>
                <li>
                  <span className="text-ink font-medium">PDF &amp; annotations:</span>{' '}
                  All highlights, notes, collections, and draft citation links are transferred to the surviving record.
                </li>
              </ul>
            </DisclosurePanel>
          </>
        ) : null}
      </div>
    </ResponsiveDrawer>
  );
}
