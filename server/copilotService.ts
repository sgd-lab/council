import { Type } from './genaiTypes';
import type {
  CitationVerdict,
  CopilotActionKind,
  CopilotAssistRequest,
  CopilotAssistResult,
  EvidenceRecord,
} from '../src/council/types';
import { loadReviewerFeedbackPromptBlock } from './engine/claimProvenance';
import { parseJsonObjectSafely } from './engine/modelGateway';
import { hybridSearchLibraryAsync } from './libraryDb';
import { embedTextsWithCache } from './ragVault';
import type { StructuredModelCaller } from './scholarlyPipeline';

async function embedCopilotQuerySafe(query: string): Promise<number[] | undefined> {
  const clean = query.trim();
  if (!clean) return undefined;
  try {
    const res = await embedTextsWithCache([clean.slice(0, 4000)]);
    const vec = res.vectors[0];
    return Array.isArray(vec) && vec.length > 0 ? vec : undefined;
  } catch {
    return undefined;
  }
}

const ACTION_INSTRUCTIONS: Record<CopilotActionKind, string> = {
  verify_claim:
    'Audit the selected claim strictly against the provided Evidence Ledger and Library passages. Return an honest NLI verdict ("verified", "partially_supported", "contradicted", "unsupported", or "unaudited") and propose a corrected/hedged rewrite if any drift or error exists. If fully verified, keep proposedText identical or minimally tightened with exact citations.',
  find_citations:
    'Find the strongest supporting AND contrasting sources from the provided Evidence Ledger and Library passages for the selected prose. Insert exact [ev-N] citations in proposedText and explain each citation in rationale.',
  tighten:
    'Tighten the selected prose for crisp, publication-grade academic clarity and conciseness while preserving every quantitative figure, caveat, and valid [ev-N] citation.',
  counter_argument:
    'Draft a rigorous, evidence-grounded counter-argument or methodological limitation paragraph that challenges the selected claim using contrasting evidence from the ledger/library.',
  check_units_scope:
    'Audit every numeric unit (SI/financial/percentage), timeframe, sample size, and geographic/population scope in the selected text against the provided evidence. Fix any scope or unit drift in proposedText and detail every discrepancy in rationale.',
  academic_tone:
    'Rewrite the selected prose in calm, objective, peer-reviewed journal style (eliminating hype, filler, or informal phrasing) while keeping all facts and [ev-N] citations intact.',
};

function selectRelevantEvidence(
  selectedText: string,
  evidence: EvidenceRecord[],
  maxItems = 10,
): EvidenceRecord[] {
  const active = evidence.filter((e) => !e.isRetracted && !e.tierBlocked);
  const citedIds = new Set(
    Array.from(selectedText.matchAll(/\b(ev-\d+)\b/gi)).map((m) => m[1].toLowerCase()),
  );
  const tokens = selectedText
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);

  const scored = active.map((ev) => {
    let score = citedIds.has(ev.id.toLowerCase()) ? 100 : 0;
    const hay = `${ev.title} ${ev.rawSnippet} ${(ev.fullTextExcerpt || '').slice(0, 1200)}`.toLowerCase();
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 2;
    }
    if (ev.epistemicTier === 1) score += 3;
    return { ev, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxItems).map((s) => s.ev);
}

function normalizeVerdict(raw?: string): CitationVerdict | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'verified' || v === 'supported') return 'verified';
  if (v === 'partially_supported' || v === 'partial') return 'partially_supported';
  if (v === 'contradicted' || v === 'refuted') return 'contradicted';
  if (v === 'unsupported') return 'unsupported';
  if (v === 'unaudited') return 'unaudited';
  return undefined;
}

export async function runInlineCopilotAssist(params: {
  councilId: string;
  topic: string;
  request: CopilotAssistRequest;
  evidence: EvidenceRecord[];
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
  embedQuery?: (text: string) => Promise<number[] | undefined>;
}): Promise<CopilotAssistResult> {
  const { request } = params;
  const selectedText = request.selectedText.trim();
  const action = request.action;

  if (!selectedText) {
    return {
      action,
      originalText: '',
      proposedText: '',
      rationale: 'No text was selected.',
      citationsUsed: [],
    };
  }

  const relevantEvidence = selectRelevantEvidence(selectedText, params.evidence, 10);
  const evidenceContext = relevantEvidence
    .map((ev) => {
      const body = (ev.fullTextExcerpt || ev.rawSnippet || '').slice(0, 1100).replace(/\s+/g, ' ');
      return `[${ev.id}] "${ev.title}" (${ev.venue || ev.url}${ev.publicationYear ? `, ${ev.publicationYear}` : ''})\nExcerpt: ${body}`;
    })
    .join('\n\n');

  let libraryHits: Array<{
    docId: string;
    title: string;
    pageNumber: number;
    text: string;
  }> = [];
  try {
    const queryText = selectedText.slice(0, 320);
    const embedFn = params.embedQuery ?? embedCopilotQuerySafe;
    const queryEmbedding = await embedFn(queryText);
    const search = await hybridSearchLibraryAsync({
      query: queryText,
      queryEmbedding,
      councilId: request.scopedDocIds?.length ? undefined : params.councilId,
      scopedDocIds: request.scopedDocIds,
      topK: 5,
      rerank: true,
    });
    libraryHits = search.hits.map((h) => ({
      docId: h.docId,
      title: h.docTitle || h.filename,
      pageNumber: h.pageNumber,
      text: (h.text || h.snippet || '').slice(0, 700).replace(/\s+/g, ' '),
    }));
  } catch {
    void 0;
  }

  const libraryContext = libraryHits
    .map((h, idx) => `[LIB-${idx + 1}] "${h.title}" (p.${h.pageNumber}, docId=${h.docId})\nPassage: ${h.text}`)
    .join('\n\n');

  const actionGuide = ACTION_INSTRUCTIONS[action] ?? ACTION_INSTRUCTIONS.academic_tone;
  const reviewerFeedbackBlock = loadReviewerFeedbackPromptBlock(params.councilId);
  const reviewerFeedbackSection = reviewerFeedbackBlock
    ? `\n\n${reviewerFeedbackBlock}\n`
    : '';

  try {
    const res = await params.callModel({
      model: request.model || params.model,
      thinkingLevel: 'LOW',
      maxOutputTokens: 1800,
      signal: params.signal,
      systemInstruction: `You are an evidence-grounded academic writing copilot inside a scholarly manuscript editor.
Action: ${action}
Directive: ${actionGuide}
Strict Rules:
1. NEVER fabricate citations, DOIs, or statistics. Cite ONLY real evidence IDs present in the Evidence Ledger (e.g. [ev-1]).
2. Keep proposedText directly drop-in replaceable for the selected text.
3. Include short verbatim \`supportingQuotes\` copied from the provided Evidence or Library passages when relevant.`,
      contents: `Manuscript Topic: ${params.topic}
${request.sectionHeading ? `Section: ${request.sectionHeading}\n` : ''}
Selected Text:
"""
${selectedText}
"""
${request.surroundingContext ? `\nSurrounding Context:\n${request.surroundingContext.slice(0, 1200)}\n` : ''}
${request.customInstruction ? `\nAuthor Instruction: ${request.customInstruction}\n` : ''}
Session Evidence Ledger (${relevantEvidence.length} relevant sources):
${evidenceContext || '(No indexed evidence in session)'}

${libraryContext ? `Library Passages (${libraryHits.length} hits):\n${libraryContext}\n` : ''}${reviewerFeedbackSection}
Return structured JSON.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          proposedText: { type: Type.STRING },
          rationale: { type: Type.STRING },
          citationsUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
          verdict: { type: Type.STRING },
          supportingQuotes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                evidenceId: { type: Type.STRING },
                docId: { type: Type.STRING },
                title: { type: Type.STRING },
                quote: { type: Type.STRING },
                pageNumber: { type: Type.INTEGER },
              },
              required: ['title', 'quote'],
            },
          },
        },
        required: ['proposedText', 'rationale', 'citationsUsed'],
      },
    });

    const parsed = (parseJsonObjectSafely<{
      proposedText?: string;
      rationale?: string;
      citationsUsed?: string[];
      verdict?: string;
      supportingQuotes?: CopilotAssistResult['supportingQuotes'];
    }>(res.text) ?? {}) as {
      proposedText?: string;
      rationale?: string;
      citationsUsed?: string[];
      verdict?: string;
      supportingQuotes?: CopilotAssistResult['supportingQuotes'];
    };

    const validEvIds = new Set(
      params.evidence.filter((e) => !e.isRetracted && !e.tierBlocked).map((e) => e.id),
    );
    const citationsUsed = Array.from(
      new Set((parsed.citationsUsed ?? []).map((s) => s.trim()).filter((id) => validEvIds.has(id))),
    );

    return {
      action,
      originalText: selectedText,
      proposedText: (parsed.proposedText || '').trim() || selectedText,
      rationale: (parsed.rationale || '').trim() || `Completed ${action} assist.`,
      citationsUsed,
      verdict:
        normalizeVerdict(parsed.verdict) ??
        (action === 'verify_claim' ? 'unaudited' : undefined),
      supportingQuotes: Array.isArray(parsed.supportingQuotes)
        ? parsed.supportingQuotes.slice(0, 5)
        : undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      action,
      originalText: selectedText,
      proposedText: selectedText,
      rationale: `Copilot request failed (${msg.slice(0, 120)}). Original text preserved without modification.`,
      citationsUsed: [],
      verdict: action === 'verify_claim' ? 'unaudited' : undefined,
    };
  }
}
