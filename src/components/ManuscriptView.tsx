import { useState } from 'react';
import { Download, ExternalLink, FileText } from 'lucide-react';
import type { CitationVerdict, CouncilSession, EvidenceRecord } from '../council/types';
import { councilClient } from '../council/client';
import { ChessPieceIcon } from './ChessPieceIcon';

interface ManuscriptViewProps {
  session: CouncilSession;
  onJumpToSeq: (seq: number) => void;
}

const VERDICT_META: Record<CitationVerdict, { label: string; color: string }> = {
  verified: { label: 'Verified', color: 'text-[#16A34A]' },
  unsupported: { label: 'Unsupported', color: 'text-[#D97706]' },
  contradicted: { label: 'Contradicted', color: 'text-[#DC2626]' },
  pending: { label: 'Pending', color: 'text-[#64748B]' },
};

export function ManuscriptView({ session, onJumpToSeq }: ManuscriptViewProps) {
  const orderedSections = [...session.sections].sort((a, b) => a.order - b.order);
  const [selectedSlug, setSelectedSlug] = useState<string>(orderedSections[0]?.slug ?? 'all');
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(
    session.evidence[0]?.id ?? null,
  );
  const [auditFilter, setAuditFilter] = useState<'all' | 'verified' | 'flagged'>('all');

  const activeSections =
    selectedSlug === 'all'
      ? orderedSections
      : orderedSections.filter((s) => s.slug === selectedSlug);

  const selectedEvidence: EvidenceRecord | undefined = session.evidence.find(
    (e) => e.id === selectedEvidenceId,
  );

  const filteredCitations = session.citations.filter((c) => {
    if (auditFilter === 'verified') return c.verdict === 'verified';
    if (auditFilter === 'flagged') {
      return c.verdict === 'unsupported' || c.verdict === 'contradicted';
    }
    return true;
  });

  const renderSectionProse = (content: string) => {
    const blocks = content.split(/\n\n+/);
    return blocks.map((block, bIdx) => {
      const trimmed = block.trim();
      if (trimmed.startsWith('## ')) {
        return (
          <h3 key={bIdx} className="text-[19px] font-semibold text-[#0F172A] mt-6 first:mt-0 mb-2">
            {trimmed.slice(3)}
          </h3>
        );
      }
      if (trimmed.startsWith('### ')) {
        return (
          <h4 key={bIdx} className="text-[16px] font-semibold text-[#0F172A] mt-4 mb-1.5">
            {trimmed.slice(4)}
          </h4>
        );
      }
      const parts = trimmed.split(/(\[ev-\d+\])/gi);
      return (
        <p key={bIdx} className="text-[15px] text-[#1E293B] leading-[1.7] mb-4 max-w-[70ch]">
          {parts.map((part, pIdx) => {
            const match = part.match(/^\[(ev-\d+)\]$/i);
            if (match) {
              const evId = match[1].toLowerCase();
              const isSelected = selectedEvidenceId === evId;
              return (
                <button
                  key={pIdx}
                  type="button"
                  onClick={() => setSelectedEvidenceId(evId)}
                  className={`font-mono text-[12px] font-semibold mx-0.5 px-1 py-0.5 rounded transition-colors ${
                    isSelected
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#2563EB] bg-[#EFF6FF] hover:bg-[#DBEAFE]'
                  }`}
                >
                  [{evId}]
                </button>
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
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-5">
        <div>
          <h1 className="text-2xl font-semibold text-[#0F172A]">
            Isolated Manuscript & Evidence Workbench
          </h1>
          <p className="text-[13px] text-[#64748B] mt-1">
            Each Rook author owns disjoint section files (<code className="text-[#0F172A]">sections/*.md</code>); click any inline <code className="text-[#0F172A]">[ev-*]</code> anchor to inspect raw retrieved evidence.
          </p>
        </div>

        <a
          href={councilClient.getExportUrl(session.id)}
          download={`${session.id}-manuscript.md`}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          Export Manuscript (.md)
        </a>
      </div>

      {/* Section Selector Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedSlug('all')}
          className={`px-3 py-1.5 text-[12px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
            selectedSlug === 'all'
              ? 'bg-[#0F172A] text-white border-[#0F172A]'
              : 'bg-white text-[#475569] border-[#E2E8F0] hover:border-[#94A3B8]'
          }`}
        >
          Full Assembled Document ({orderedSections.length})
        </button>
        {orderedSections.map((sec) => (
          <button
            key={sec.slug}
            type="button"
            onClick={() => setSelectedSlug(sec.slug)}
            className={`px-3 py-1.5 text-[12px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
              selectedSlug === sec.slug
                ? 'bg-[#0F172A] text-white border-[#0F172A]'
                : 'bg-white text-[#475569] border-[#E2E8F0] hover:border-[#94A3B8]'
            }`}
          >
            {sec.slug}.md
          </button>
        ))}
      </div>

      {/* Split Pane: Manuscript Prose + Evidence Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 border border-[#E2E8F0] rounded bg-white p-6">
          {activeSections.length === 0 ? (
            <div className="py-12 text-center text-[14px] text-[#64748B]">
              <FileText className="w-6 h-6 mx-auto mb-2 text-[#94A3B8]" aria-hidden="true" />
              No manuscript sections drafted yet. Authors write isolated Markdown files once Scouts index primary sources.
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {activeSections.map((sec) => (
                <article key={sec.slug} className="py-6 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-mono tabular-nums text-[#64748B] mb-3">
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
                          ? 'text-[#16A34A] font-medium'
                          : 'text-[#D97706] font-medium'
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

        {/* Grounded Evidence Sidebar */}
        <aside className="lg:col-span-4 border border-[#E2E8F0] rounded bg-[#F8FAFC] p-5 space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[14px] font-semibold text-[#0F172A]">
              Evidence Inspector
            </h2>
            <span className="font-mono tabular-nums text-[12px] text-[#64748B]">
              {session.evidence.length} sources
            </span>
          </div>

          {selectedEvidence ? (
            <div className="space-y-3 bg-white border border-[#E2E8F0] rounded p-4">
              <div className="flex items-center justify-between font-mono text-[12px]">
                <span className="font-semibold text-[#2563EB]">{selectedEvidence.id}</span>
                <span className="text-[#64748B]">
                  {selectedEvidence.provider} · {selectedEvidence.retrievedBy}
                </span>
              </div>
              <h3 className="text-[14px] font-semibold text-[#0F172A] leading-snug">
                {selectedEvidence.title}
              </h3>
              <p className="text-[13px] text-[#334155] leading-relaxed">
                {selectedEvidence.rawSnippet}
              </p>
              {selectedEvidence.extractedFacts.length > 0 && (
                <ul className="space-y-1 pt-2 border-t border-[#F1F5F9] text-[12px] text-[#475569]">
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
                  className="inline-flex items-center gap-1 text-[12px] text-[#2563EB] hover:underline break-all"
                >
                  Open primary source
                  <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                </a>
              )}
            </div>
          ) : (
            <p className="text-[13px] text-[#64748B]">Select a source below to inspect raw text.</p>
          )}

          {/* Evidence index list */}
          <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded bg-white max-h-72 overflow-y-auto">
            {session.evidence.map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => setSelectedEvidenceId(ev.id)}
                className={`w-full text-left px-3 py-2.5 text-[12px] transition-colors ${
                  selectedEvidenceId === ev.id ? 'bg-[#EFF6FF]' : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px] text-[#64748B]">
                  <span className="font-semibold text-[#0F172A]">{ev.id}</span>
                  <span>{ev.provider}</span>
                </div>
                <div className="text-[#334155] truncate mt-0.5">{ev.title}</div>
              </button>
            ))}
          </div>
        </aside>
      </div>

      {/* Citation Audit Ledger */}
      <section aria-labelledby="citation-ledger-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="citation-ledger-heading" className="text-[16px] font-semibold text-[#0F172A]">
              Citation Audit Ledger
            </h2>
            <p className="text-[12px] text-[#64748B]">
              Adversarial Bishop verifier checks comparing written claims against raw retrieved snippets.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded">
            {(['all', 'verified', 'flagged'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setAuditFilter(f)}
                className={`px-3 py-1 text-[12px] font-medium rounded transition-colors capitalize ${
                  auditFilter === f
                    ? 'bg-white text-[#0F172A] shadow-2xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="border border-[#E2E8F0] rounded overflow-x-auto bg-white">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] text-[#64748B]">
                <th className="py-2.5 px-4 font-medium">Section</th>
                <th className="py-2.5 px-4 font-medium">Claim Audited</th>
                <th className="py-2.5 px-4 font-medium">Source</th>
                <th className="py-2.5 px-4 font-medium">Verdict</th>
                <th className="py-2.5 px-4 font-medium">Auditor Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {filteredCitations.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[#64748B]">
                    No citation checks match this filter.
                  </td>
                </tr>
              ) : (
                filteredCitations.map((cit) => {
                  const vm = VERDICT_META[cit.verdict];
                  return (
                    <tr key={cit.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3 px-4 font-mono text-[12px] text-[#475569] whitespace-nowrap">
                        {cit.sectionSlug}
                      </td>
                      <td className="py-3 px-4 text-[#0F172A] max-w-md">{cit.claimText}</td>
                      <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedEvidenceId(cit.evidenceId)}
                          className="text-[#2563EB] hover:underline"
                        >
                          [{cit.evidenceId}]
                        </button>
                      </td>
                      <td className={`py-3 px-4 font-mono text-[12px] font-medium whitespace-nowrap ${vm.color}`}>
                        {vm.label}
                      </td>
                      <td className="py-3 px-4 text-[12px] text-[#475569]">
                        {cit.auditorNote}{' '}
                        {cit.boardSeq && (
                          <button
                            type="button"
                            onClick={() => onJumpToSeq(cit.boardSeq!)}
                            className="font-mono text-[#2563EB] hover:underline"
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
}
