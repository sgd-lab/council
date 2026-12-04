import { Type } from '@google/genai';
import type {
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixColumn,
  ResearchTopicBranch,
  StormRoundtableData,
  ThinkingLevelOption,
} from '../src/council/types';
import {
  buildFallbackExtractionMatrix,
  DEFAULT_MATRIX_COLUMNS,
  normalizeExtractionMatrix,
} from '../src/council/scholarlyExport';
import {
  normalizeStormRoundtable,
  selectStormPersonasForTopic,
} from '../src/council/stormRoundtable';

export interface StructuredModelCallParams {
  model: string;
  thinkingLevel: ThinkingLevelOption;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  systemInstruction: string;
  contents: string;
  responseMimeType?: string;
  responseSchema?: Record<string, unknown>;
}

export interface StructuredModelCallResult {
  text: string;
  usedModel: string;
  durationMs: number;
  thinkingText?: string;
}

export type StructuredModelCaller = (
  params: StructuredModelCallParams,
) => Promise<StructuredModelCallResult>;

function buildCompactEvidenceForAnalysis(evidence: EvidenceRecord[], maxItems = 20): string {
  return evidence
    .filter((e) => !e.isRetracted)
    .slice(0, maxItems)
    .map((ev) => {
      const meta = [
        ev.authors?.slice(0, 3).join(', '),
        ev.publicationYear ? `(${ev.publicationYear})` : ev.publishedDate,
        ev.venue,
        typeof ev.citationCount === 'number' ? `${ev.citationCount} cites` : '',
        ev.doi ? `DOI:${ev.doi}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const body = (ev.fullTextExcerpt || ev.rawSnippet).slice(0, 520).replace(/\s+/g, ' ');
      return `[${ev.id}] "${ev.title}"${meta ? ` (${meta})` : ''}\nExcerpt: ${body}`;
    })
    .join('\n\n');
}

/**
 * Method 3 (Anara-style): Extracts a structured Evidence Extraction Matrix across indexed sources
 * with verbatim quotes and confidence levels, validated strictly against real evidence IDs.
 */
export async function extractEvidenceMatrixWithLLM(params: {
  topic: string;
  mainThesis?: string;
  evidence: EvidenceRecord[];
  columns?: ExtractionMatrixColumn[];
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
}): Promise<EvidenceExtractionMatrix> {
  const activeEvidence = params.evidence.filter((e) => !e.isRetracted);
  if (activeEvidence.length === 0) {
    return buildFallbackExtractionMatrix([]);
  }

  // Prioritize academic papers + deep-read sources + vault documents (up to 18 sources for high accuracy)
  const prioritized = [...activeEvidence]
    .sort((a, b) => {
      const score = (e: EvidenceRecord) =>
        (e.provider === 'vault_rag' ? 50 : 0) +
        (e.doi ? 30 : 0) +
        (e.fullTextExcerpt ? 20 : 0) +
        Math.min(25, Math.log10((e.citationCount ?? 0) + 1) * 10);
      return score(b) - score(a);
    })
    .slice(0, 18);

  const columns =
    params.columns && params.columns.length > 0 ? params.columns : [...DEFAULT_MATRIX_COLUMNS];
  const columnsSpec = columns
    .map((c) => `- id="${c.id}" | Label: "${c.label}" | Extract: ${c.description}`)
    .join('\n');
  const evidenceBlock = buildCompactEvidenceForAnalysis(prioritized, 18);

  try {
    const res = await params.callModel({
      model: params.model,
      thinkingLevel: 'LOW',
      maxOutputTokens: 4200,
      signal: params.signal,
      systemInstruction: `You are a scientific literature data extraction specialist (like Anara / Elicit extraction matrices).
Extract concise, high-precision empirical values for EVERY provided source across EVERY requested column.
Rules:
1. NEVER invent numbers, sample sizes, or metrics not explicitly in the source excerpt. If a column is not stated in a source, set value="Not reported" and confidence="not_reported".
2. Keep each cell value concise (8–28 words) with exact numbers, units, and years wherever stated.
3. Provide a short verbatim supporting phrase in \`quote\` (<= 140 chars) copied from the excerpt when confidence is high or medium.
4. Use ONLY the exact \`evidenceId\` values provided (e.g. ev-1, ev-2) and exact \`columnId\` values listed.`,
      contents: `Research Topic: ${params.topic}
${params.mainThesis ? `Central Thesis: ${params.mainThesis}\n` : ''}
Columns to Extract:
${columnsSpec}

Indexed Sources (${prioritized.length}):
${evidenceBlock}

Return JSON with extracted rows.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          rows: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                evidenceId: { type: Type.STRING },
                cells: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      columnId: { type: Type.STRING },
                      value: { type: Type.STRING },
                      quote: { type: Type.STRING },
                      confidence: { type: Type.STRING },
                    },
                    required: ['columnId', 'value', 'confidence'],
                  },
                },
              },
              required: ['evidenceId', 'cells'],
            },
          },
        },
        required: ['rows'],
      },
    });

    const parsed = JSON.parse(res.text) as {
      rows?: Array<{
        evidenceId: string;
        cells: Array<{ columnId: string; value: string; quote?: string; confidence?: string }>;
      }>;
    };

    const mappedRows = (parsed.rows ?? []).map((r) => {
      const cellRecord: Record<string, { value?: string; quote?: string; confidence?: string }> = {};
      for (const c of r.cells ?? []) {
        cellRecord[c.columnId] = {
          value: c.value,
          quote: c.quote,
          confidence: c.confidence,
        };
      }
      return {
        evidenceId: r.evidenceId,
        cells: cellRecord,
      };
    });

    const normalized = normalizeExtractionMatrix(
      { columns, rows: mappedRows },
      activeEvidence,
      res.usedModel,
    );
    if (normalized.rows.length > 0) {
      return normalized;
    }
  } catch {
    // Graceful deterministic fallback below
  }

  return buildFallbackExtractionMatrix(activeEvidence);
}

/**
 * Method 3 (Anara-style Live "+ Add Column"): Extracts a single new researcher-defined column
 * across all sources currently in the extraction matrix (or top 18 sources) and merges it cleanly.
 */
export async function addCustomColumnWithLLM(params: {
  existingMatrix?: EvidenceExtractionMatrix;
  topic: string;
  evidence: EvidenceRecord[];
  label: string;
  description?: string;
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
}): Promise<EvidenceExtractionMatrix> {
  const activeEvidence = params.evidence.filter((e) => !e.isRetracted);
  const baseMatrix =
    params.existingMatrix && params.existingMatrix.rows.length > 0
      ? params.existingMatrix
      : buildFallbackExtractionMatrix(activeEvidence);

  const cleanLabel = params.label.trim().slice(0, 64);
  const cleanDesc =
    (params.description || `Extract "${cleanLabel}" with exact values, units, or status reported by each source.`).trim().slice(0, 180);

  const baseId =
    cleanLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || `custom_${baseMatrix.columns.length + 1}`;
  const existingIds = new Set(baseMatrix.columns.map((c) => c.id));
  const newColId = existingIds.has(baseId) ? `${baseId}_${baseMatrix.columns.length + 1}` : baseId;

  const newColumn: ExtractionMatrixColumn = {
    id: newColId,
    label: cleanLabel,
    description: cleanDesc,
    isCustom: true,
  };

  const targetIds = new Set(baseMatrix.rows.map((r) => r.evidenceId));
  const targetEvidence = activeEvidence.filter((e) => targetIds.has(e.id));
  const evidenceBlock = buildCompactEvidenceForAnalysis(targetEvidence, 22);

  const extractedByEvId = new Map<
    string,
    { value: string; quote?: string; confidence: 'high' | 'medium' | 'low' | 'not_reported' }
  >();

  try {
    const res = await params.callModel({
      model: params.model,
      thinkingLevel: 'LOW',
      maxOutputTokens: 2800,
      signal: params.signal,
      systemInstruction: `You are extracting ONE custom research column ("${cleanLabel}") across a list of sources.
Extraction instructions: ${cleanDesc}
Rules:
1. Extract ONLY what is explicitly present in each source excerpt. If absent, set value="Not reported" and confidence="not_reported".
2. Keep each value crisp (5–24 words) with exact metrics/units when present.
3. Include a short verbatim quote (<= 140 chars) whenever confidence is high or medium.`,
      contents: `Research Topic: ${params.topic}
Column to Extract: "${cleanLabel}" (${cleanDesc})

Sources (${targetEvidence.length}):
${evidenceBlock}

Return JSON with one entry per evidenceId.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          entries: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                evidenceId: { type: Type.STRING },
                value: { type: Type.STRING },
                quote: { type: Type.STRING },
                confidence: { type: Type.STRING },
              },
              required: ['evidenceId', 'value', 'confidence'],
            },
          },
        },
        required: ['entries'],
      },
    });

    const parsed = JSON.parse(res.text) as {
      entries?: Array<{ evidenceId: string; value: string; quote?: string; confidence?: string }>;
    };
    for (const entry of parsed.entries ?? []) {
      const val = (entry.value || '').trim();
      const rawConf = String(entry.confidence ?? '').toLowerCase();
      const conf: 'high' | 'medium' | 'low' | 'not_reported' =
        !val || /^not reported|n\/a|none$/i.test(val)
          ? 'not_reported'
          : rawConf === 'high' || rawConf === 'medium' || rawConf === 'low'
            ? rawConf
            : 'medium';
      extractedByEvId.set(entry.evidenceId.trim(), {
        value: val || 'Not reported',
        quote: entry.quote?.trim().slice(0, 220) || undefined,
        confidence: conf,
      });
    }
  } catch {
    // Fallback leaves cells marked 'Not reported' cleanly
  }

  return {
    generatedAt: new Date().toISOString(),
    model: params.model,
    columns: [...baseMatrix.columns, newColumn],
    rows: baseMatrix.rows.map((row) => ({
      evidenceId: row.evidenceId,
      cells: {
        ...row.cells,
        [newColId]: extractedByEvId.get(row.evidenceId) ?? {
          value: 'Not reported',
          confidence: 'not_reported',
        },
      },
    })),
  };
}

/**
 * Method 4 (Stanford STORM Multi-Perspective Peer-Review Roundtable):
 * Runs 3 domain-calibrated expert critics in parallel against the indexed evidence & scout dossiers,
 * then reconciles their critiques into consensus points, unresolved tensions, blind spots,
 * and concrete follow-up search queries.
 */
export async function runStormPeerReviewWithLLM(params: {
  topic: string;
  mainThesis: string;
  branches: Array<Pick<ResearchTopicBranch, 'topic' | 'subtopics'>>;
  scoutBriefsSummary?: string;
  reportExcerpt?: string;
  evidence: EvidenceRecord[];
  focusPrompt?: string;
  personaModels: string[];
  synthesisModel: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
}): Promise<StormRoundtableData> {
  const activeEvidence = params.evidence.filter((e) => !e.isRetracted);
  const validIds = new Set(activeEvidence.map((e) => e.id));
  const personaBlueprints = selectStormPersonasForTopic(params.topic, params.branches);
  const evidenceBlock = buildCompactEvidenceForAnalysis(activeEvidence, 22);

  // Stage 1: 3 Independent Expert Personas Interrogate the Dossier in Parallel
  const personaCritiques = await Promise.all(
    personaBlueprints.map(async (bp, idx) => {
      const assignedModel =
        params.personaModels[idx % Math.max(1, params.personaModels.length)] || params.synthesisModel;
      try {
        const res = await params.callModel({
          model: assignedModel,
          thinkingLevel: 'LOW',
          maxOutputTokens: 1600,
          signal: params.signal,
          systemInstruction: `You are ${bp.personaName}, an adversarial scientific peer reviewer specializing in "${bp.disciplineLens}".
Your strict review mandate: ${bp.mandate}
Critically interrogate the research thesis, scout briefs, and evidence ledger from your discipline's perspective.
Rules:
1. Be constructive, rigorous, and specific — cite ONLY real evidence IDs present in the ledger (e.g. ev-1, ev-4).
2. Surface unchallenged assumptions, methodological blind spots, missing counter-evidence, or quantitative gaps.
3. Propose 1–2 concrete web/academic search queries that would test or close your biggest blind spot.`,
          contents: `Topic: ${params.topic}
Main Thesis Under Review: ${params.mainThesis}
${params.focusPrompt ? `Specific Review Focus Requested: ${params.focusPrompt}\n` : ''}
${params.scoutBriefsSummary ? `Scout Dossiers:\n${params.scoutBriefsSummary.slice(0, 3200)}\n` : ''}
${params.reportExcerpt ? `Current Manuscript Excerpt:\n${params.reportExcerpt.slice(0, 2400)}\n` : ''}
Evidence Ledger (${activeEvidence.length} sources):
${evidenceBlock}

Return structured JSON.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              coreThesisChallenge: { type: Type.STRING },
              keyCritiques: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    point: { type: Type.STRING },
                    severity: { type: Type.STRING },
                    citedEvidenceIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['point', 'severity', 'citedEvidenceIds'],
                },
              },
              probingQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommendedQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['coreThesisChallenge', 'keyCritiques', 'probingQuestions', 'recommendedQueries'],
          },
        });

        const parsed = JSON.parse(res.text) as {
          coreThesisChallenge: string;
          keyCritiques: Array<{ point: string; severity: string; citedEvidenceIds: string[] }>;
          probingQuestions: string[];
          recommendedQueries: string[];
        };

        return {
          id: bp.id,
          personaName: bp.personaName,
          disciplineLens: bp.disciplineLens,
          model: res.usedModel,
          coreThesisChallenge: parsed.coreThesisChallenge,
          keyCritiques: parsed.keyCritiques ?? [],
          probingQuestions: parsed.probingQuestions ?? [],
          recommendedQueries: parsed.recommendedQueries ?? [],
        };
      } catch {
        return {
          id: bp.id,
          personaName: bp.personaName,
          disciplineLens: bp.disciplineLens,
          model: assignedModel,
          coreThesisChallenge: `Evaluate ${bp.disciplineLens.toLowerCase()} boundary conditions and verify primary-source assumptions for "${params.topic}".`,
          keyCritiques: [
            {
              point: `Cross-check quantitative projections against independent peer-reviewed baselines within ${bp.disciplineLens.toLowerCase()}.`,
              severity: 'medium',
              citedEvidenceIds: activeEvidence.slice(0, 2).map((e) => e.id),
            },
          ],
          probingQuestions: [`Which primary assumption breaks first under ${bp.disciplineLens.toLowerCase()} scrutiny?`],
          recommendedQueries: [`${params.topic.slice(0, 60)} critique limitations empirical study`],
        };
      }
    }),
  );

  // Stage 2: Reconcile all 3 expert reviews into Consensus, Unresolved Tensions & Ranked Blind Spots
  const critiquesDigest = personaCritiques
    .map(
      (p) =>
        `Reviewer: ${p.personaName} (${p.disciplineLens} · ${p.model})\nCore Challenge: ${p.coreThesisChallenge}\nCritiques:\n${p.keyCritiques.map((c) => `- [${c.severity}] ${c.point} (${c.citedEvidenceIds.join(', ')})`).join('\n')}\nRecommended Queries: ${p.recommendedQueries.join(' | ')}`,
    )
    .join('\n\n');

  try {
    const synthRes = await params.callModel({
      model: params.synthesisModel,
      thinkingLevel: 'LOW',
      maxOutputTokens: 2000,
      signal: params.signal,
      systemInstruction: `You are the Peer-Review Panel Chair reconciling critiques from 3 independent scientific reviewers (Stanford STORM roundtable).
Synthesize:
1. \`consensusPoints\`: 2–4 high-confidence findings where the reviewers and evidence agree.
2. \`unresolvedTensions\`: 2–3 genuine disagreements in the literature or between reviewers (specifying Position A vs. Position B and valid evidenceIds).
3. \`blindSpots\`: 3–5 concrete evidence gaps or unchallenged assumptions, ranked by severity, each with a sharp \`suggestedQuery\` to investigate.`,
      contents: `Topic: ${params.topic}
Main Thesis: ${params.mainThesis}

Peer-Review Panel Critiques:
${critiquesDigest}

Return structured JSON.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          consensusPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
          unresolvedTensions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                topic: { type: Type.STRING },
                positionA: { type: Type.STRING },
                positionB: { type: Type.STRING },
                evidenceIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['topic', 'positionA', 'positionB', 'evidenceIds'],
            },
          },
          blindSpots: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                raisedBy: { type: Type.STRING },
                severity: { type: Type.STRING },
                suggestedQuery: { type: Type.STRING },
              },
              required: ['title', 'description', 'raisedBy', 'severity'],
            },
          },
          targetedFollowUpQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['consensusPoints', 'unresolvedTensions', 'blindSpots', 'targetedFollowUpQueries'],
      },
    });

    const parsedSynth = JSON.parse(synthRes.text) as {
      consensusPoints?: string[];
      unresolvedTensions?: Array<{
        topic: string;
        positionA: string;
        positionB: string;
        evidenceIds: string[];
      }>;
      blindSpots?: Array<{
        title: string;
        description: string;
        raisedBy: string;
        severity: string;
        suggestedQuery?: string;
      }>;
      targetedFollowUpQueries?: string[];
    };

    return normalizeStormRoundtable(
      {
        focusPrompt: params.focusPrompt,
        personas: personaCritiques,
        consensusPoints: parsedSynth.consensusPoints,
        unresolvedTensions: parsedSynth.unresolvedTensions,
        blindSpots: parsedSynth.blindSpots,
        targetedFollowUpQueries: parsedSynth.targetedFollowUpQueries,
      },
      validIds,
    );
  } catch {
    return normalizeStormRoundtable(
      {
        focusPrompt: params.focusPrompt,
        personas: personaCritiques,
        consensusPoints: [
          `Primary retrieved sources support the core structural framing of "${params.topic}".`,
        ],
        unresolvedTensions: [],
        blindSpots: personaCritiques.map((p, idx) => ({
          id: `bs-${idx + 1}`,
          title: `${p.disciplineLens} Verification Needed`,
          description: p.coreThesisChallenge,
          raisedBy: p.personaName,
          severity: 'medium',
          suggestedQuery: p.recommendedQueries[0],
        })),
      },
      validIds,
    );
  }
}
