import { memo, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Copy, Download, ExternalLink, FileText } from 'lucide-react';
import type {
  CitationCheck,
  CitationVerdict,
  CouncilSession,
  EvidenceRecord,
} from '../council/types';
import { councilClient } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon } from './ChessPieceIcon';
import { CitationBadge } from './CitationBadge';

interface ManuscriptViewProps {
  session: CouncilSession;
  onJumpToSeq: (seq: number) => void;
}

const VERDICT_META: Record<CitationVerdict, { label: string; color: string }> = {
  verified: { label: 'Verified', color: 'text-signal-done' },
  unsupported: { label: 'Unsupported', color: 'text-signal-warn' },
  contradicted: { label: 'Contradicted', color: 'text-signal-error' },
  pending: { label: 'Pending', color: 'text-ink-muted' },
};

export const ManuscriptView = memo(function ManuscriptView({
  session,
  onJumpToSeq,
}: ManuscriptViewProps) {
  const orderedSections = useMemo(
    () => [...session.sections].sort((a, b) => a.order - b.order),
    [session.sections],
  );
  const [selectedSlug, setSelectedSlug] = useState<string>(orderedSections[0]?.slug ?? 'all');
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(
    session.evidence[0]?.id ?? null,
  );
  const [auditFilter, setAuditFilter] = useState<'all' | 'verified' | 'flagged'>('all');
  const [copiedMd, setCopiedMd] = useState(false);

  const assembledMarkdown = useMemo(
    () =>
      orderedSections
        .map((s) => s.content.trim())
        .filter(Boolean)
        .join('\n\n'),
    [orderedSections],
  );

  const handleCopyMarkdown = async () => {
    const body = assembledMarkdown || session.report.markdown;
    if (!body) return;
    const hasRefsHeading = /^#{1,3}\s+References\b/im.test(body);
    const refsBlock =
      !hasRefsHeading && session.evidence.length > 0
        ? `\n\n## References\n\n${session.evidence
            .map((ev, idx) => {
              const ord = String(idx + 1).padStart(2, '0');
              return ev.url
                ? `[${ord}] ${ev.title} — ${ev.url} (${ev.provider})`
                : `[${ord}] ${ev.title} (${ev.provider})`;
            })
            .join('\n')}`
        : '';
    try {
      await navigator.clipboard.writeText(`${body}${refsBlock}`);
      setCopiedMd(true);
      window.setTimeout(() => setCopiedMd(false), 1800);
    } catch {
      setCopiedMd(false);
    }
  };

  const { evidenceMap, citationMap, verdictMap } = useMemo(() => {
    const evMap = new Map<string, EvidenceRecord>();
    for (const ev of session.evidence) evMap.set(ev.id, ev);
    const citMap = new Map<string, CitationCheck>();
    const vMap = new Map<string, CitationVerdict>();
    for (const c of session.citations) {
      if (!citMap.has(c.evidenceId)) citMap.set(c.evidenceId, c);
      if (!vMap.has(c.evidenceId)) vMap.set(c.evidenceId, c.verdict);
    }
    return { evidenceMap: evMap, citationMap: citMap, verdictMap: vMap };
  }, [session.evidence, session.citations]);

  const activeSections = useMemo(
    () =>
      selectedSlug === 'all'
        ? orderedSections
        : orderedSections.filter((s) => s.slug === selectedSlug),
    [orderedSections, selectedSlug],
  );

  const selectedEvidence = selectedEvidenceId ? evidenceMap.get(selectedEvidenceId) : undefined;

  const filteredCitations = useMemo(
    () =>
      session.citations.filter((c) => {
        if (auditFilter === 'verified') return c.verdict === 'verified';
        if (auditFilter === 'flagged') {
          return c.verdict === 'unsupported' || c.verdict === 'contradicted';
        }
        return true;
      }),
    [session.citations, auditFilter],
  );

  const renderSectionProse = (content: string) => {
    const blocks = content.split(/\n\n+/);
    return blocks.map((block, bIdx) => {
      const trimmed = block.trim();
      if (trimmed.startsWith('## ')) {
        return (
          <h3 key={bIdx} className="font-editorial text-[19px] font-semibold text-ink mt-6 first:mt-0 mb-2">
            {trimmed.slice(3)}
          </h3>
        );
      }
      if (trimmed.startsWith('### ')) {
        return (
          <h4 key={bIdx} className="text-[16px] font-semibold text-ink mt-4 mb-1.5">
            {trimmed.slice(4)}
          </h4>
        );
      }
      const parts = trimmed.split(/(\[ev-\d+\])/gi);
      return (
        <p key={bIdx} className="text-[15px] text-ink-secondary leading-[1.7] mb-4 max-w-[70ch]">
          {parts.map((part, pIdx) => {
            const match = part.match(/^\[(ev-\d+)\]$/i);
            if (match) {
              const evId = match[1].toLowerCase();
              return (
                <CitationBadge
                  key={pIdx}
                  evId={evId}
                  variant="compact"
                  record={evidenceMap.get(evId)}
                  citationCheck={citationMap.get(evId)}
                  verdict={verdictMap.get(evId)}
                  active={selectedEvidenceId === evId}
                  onInspect={setSelectedEvidenceId}
                  className="mx-0.5"
                />
              );
            }
            return <span key={pIdx}>{part}</span>;
          })}
        </p>
      );
    });
  };

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline pb-5">
        <div>
          <h1 className="font-editorial text-2xl font-semibold text-ink">
            Isolated Manuscript &amp; Evidence Workbench
          </h1>
          <p className="text-[13px] text-ink-muted mt-1">
            Each Rook author owns disjoint section files (<code className="text-ink">{'sections/*.md'}</code>); hover or click any <code className="text-ink">[##]</code> citation to inspect raw retrieved evidence.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="font-mono text-[11.5px] tabular-nums text-ink-muted px-2.5 py-1.5 rounded-lg bg-desk border border-hairline">
            {session.evidence.length} grounded source{session.evidence.length === 1 ? '' : 's'}
          </span>
          <button
            type="button"
            onClick={handleCopyMarkdown}
            className="btn-subtle inline-flex items-center gap-1.5 px-3 py-2 text-[12px] font-medium rounded-lg whitespace-nowrap"
          >
            {copiedMd ? (
              <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{copiedMd ? 'Copied Markdown' : 'Copy Markdown'}</span>
          </button>

          <div className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline">
            {(
              [
                { format: 'md' as const, label: '.md', filename: `${session.id}-manuscript.md` },
                { format: 'tex' as const, label: '.tex', filename: `${session.id}-manuscript.tex` },
                { format: 'bib' as const, label: '.bib', filename: `${session.id}-references.bib` },
                { format: 'csv' as const, label: '.csv', filename: `${session.id}-matrix.csv` },
              ] as const
            ).map((item) => (
              <a
                key={item.format}
                href={councilClient.getExportUrl(session.id, item.format)}
                download={item.filename}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-mono text-[11.5px] text-ink-secondary hover:text-ink hover:bg-elevated transition-colors whitespace-nowrap"
              >
                <Download className="w-3 h-3" aria-hidden="true" />
                <span>{item.label}</span>
              </a>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {[
          { slug: 'all', label: `Full Assembled Document (${orderedSections.length})` },
          ...orderedSections.map((sec) => ({ slug: sec.slug, label: `${sec.slug}.md` })),
        ].map((tab) => {
          const active = selectedSlug === tab.slug;
          return (
            <button
              key={tab.slug}
              type="button"
              onClick={() => setSelectedSlug(tab.slug)}
              className={`relative px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-ink text-paper border-ink'
                  : 'bg-paper text-ink-secondary border-hairline hover:border-hairline-strong hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 paper-sheet rounded-2xl p-6">
          {activeSections.length === 0 ? (
            <div className="py-12 text-center text-[14px] text-ink-muted">
              <FileText className="w-6 h-6 mx-auto mb-2 text-ink-faint" aria-hidden="true" />
              No manuscript sections drafted yet. Authors write isolated Markdown files once Scouts index primary sources.
            </div>
          ) : (
            <div className="divide-y divide-hairline">
              {activeSections.map((sec) => (
                <article key={sec.slug} className="py-6 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-mono tabular-nums text-ink-muted mb-3">
                    <span className="inline-flex items-center gap-1.5">
                      <ChessPieceIcon piece="rook" className="w-3.5 h-3.5" />
                      <span>Owner: {sec.owner}</span>
                      <span aria-hidden="true">·</span>
                      <span>Rev {sec.revision}</span>
                      <span aria-hidden="true">·</span>
                      <span>{sec.wordCount} words</span>
                    </span>
                    <span
                      className={
                        sec.status === 'verified'
                          ? 'text-signal-done font-medium'
                          : 'text-signal-warn font-medium'
                      }
                    >
                      {sec.status === 'verified' ? '● Audit Passed' : '▲ In Audit'}
                    </span>
                  </div>
                  {renderSectionProse(sec.content)}
                </article>
              ))}
            </div>
          )}
        </div>

        <aside className="lg:col-span-4 border border-hairline rounded-2xl bg-desk p-5 space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[14px] font-semibold text-ink">Evidence Inspector</h2>
            <span className="font-mono tabular-nums text-[12px] text-ink-muted">
              {session.evidence.length} sources
            </span>
          </div>

          {selectedEvidence ? (
            <div className="space-y-3 bg-paper border border-hairline rounded-xl p-4">
              <div className="flex items-center justify-between font-mono text-[12px]">
                <span className="font-semibold text-accent">{selectedEvidence.id}</span>
                <span className="text-ink-muted">
                  {selectedEvidence.provider} · {selectedEvidence.retrievedBy}
                </span>
              </div>
              <h3 className="text-[14px] font-semibold text-ink leading-snug">
                {selectedEvidence.title}
              </h3>
              <p className="text-[13px] text-ink-secondary leading-relaxed">
                {selectedEvidence.rawSnippet}
              </p>
              {selectedEvidence.extractedFacts.length > 0 && (
                <ul className="space-y-1 pt-2 border-t border-hairline text-[12px] text-ink-secondary">
                  {selectedEvidence.extractedFacts.map((fact, idx) => (
                    <li key={idx}>• {fact}</li>
                  ))}
                </ul>
              )}
              {selectedEvidence.url && (
                <a
                  href={selectedEvidence.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline break-all"
                >
                  Open primary source
                  <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                </a>
              )}
            </div>
          ) : (
            <p className="text-[13px] text-ink-muted">Select a source below to inspect raw text.</p>
          )}

          <div className="divide-y divide-hairline border border-hairline rounded-xl bg-paper max-h-72 overflow-y-auto">
            {session.evidence.map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => setSelectedEvidenceId(ev.id)}
                className={`w-full text-left px-3 py-2.5 text-[12px] transition-colors ${
                  selectedEvidenceId === ev.id ? 'bg-accent-tint' : 'hover:bg-desk'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px] text-ink-muted">
                  <span className="font-semibold text-ink">{ev.id}</span>
                  <span>{ev.provider}</span>
                </div>
                <div className="text-ink-secondary truncate mt-0.5">{ev.title}</div>
              </button>
            ))}
          </div>
        </aside>
      </div>

      <section aria-labelledby="citation-ledger-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="citation-ledger-heading" className="text-[16px] font-semibold text-ink">
              Citation Audit Ledger
            </h2>
            <p className="text-[12px] text-ink-muted">
              Adversarial Bishop verifier checks comparing written claims against raw retrieved snippets.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-recessed rounded-lg border border-hairline">
            {(['all', 'verified', 'flagged'] as const).map((f) => {
              const active = auditFilter === f;
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setAuditFilter(f)}
                  className={`relative px-3 py-1 text-[12px] font-medium rounded-md transition-colors capitalize ${
                    active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="manuscript-audit-filter"
                      transition={COUNCIL_MOTION.springSnappy}
                      className="absolute inset-0 rounded-md bg-elevated border border-hairline-strong shadow-2xs"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{f}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="border border-hairline rounded-2xl overflow-x-auto bg-paper">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-hairline bg-desk text-[12px] text-ink-muted">
                <th className="py-2.5 px-4 font-medium">Section</th>
                <th className="py-2.5 px-4 font-medium">Claim Audited</th>
                <th className="py-2.5 px-4 font-medium">Source</th>
                <th className="py-2.5 px-4 font-medium">Verdict</th>
                <th className="py-2.5 px-4 font-medium">Auditor Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {filteredCitations.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-ink-muted">
                    No citation checks match this filter.
                  </td>
                </tr>
              ) : (
                filteredCitations.map((cit) => {
                  const vm = VERDICT_META[cit.verdict];
                  return (
                    <tr key={cit.id} className="hover:bg-desk/50 transition-colors">
                      <td className="py-3 px-4 font-mono text-[12px] text-ink-secondary whitespace-nowrap">
                        {cit.sectionSlug}
                      </td>
                      <td className="py-3 px-4 text-ink max-w-md">{cit.claimText}</td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <CitationBadge
                          evId={cit.evidenceId}
                          variant="compact"
                          record={evidenceMap.get(cit.evidenceId)}
                          citationCheck={cit}
                          verdict={cit.verdict}
                          active={selectedEvidenceId === cit.evidenceId}
                          onInspect={setSelectedEvidenceId}
                        />
                      </td>
                      <td
                        className={`py-3 px-4 font-mono text-[12px] font-medium whitespace-nowrap ${vm.color}`}
                      >
                        {vm.label}
                      </td>
                      <td className="py-3 px-4 text-[12px] text-ink-secondary">
                        {cit.auditorNote}{' '}
                        {cit.boardSeq && (
                          <button
                            type="button"
                            onClick={() => onJumpToSeq(cit.boardSeq!)}
                            className="font-mono text-accent hover:underline"
                          >
                            #{cit.boardSeq}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
});
