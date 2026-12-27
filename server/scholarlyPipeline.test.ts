import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EvidenceRecord, ExtractionMatrixColumn } from '../src/council/types';
import {
  computePrismaCounts,
  deleteMatrixColumn,
  editMatrixCell,
  extractEvidenceMatrixWithLLM,
  overridePrismaDecision,
  proposeStormCritiquePatchWithLLM,
  reextractMatrixSliceWithLLM,
  reorderMatrixColumns,
  runPrismaScreeningWithLLM,
  runStormPeerReviewWithLLM,
  updateStormBlindSpotStatus,
  type AuditedExtractionMatrixCell,
  type StructuredModelCaller,
} from './scholarlyPipeline';

function makeEv(overrides: Partial<EvidenceRecord> & { id: string }): EvidenceRecord {
  return {
    provider: 'openalex',
    query: 'solid state batteries',
    url: 'https://nature.com/articles/1',
    title: 'Solid-State Battery Study',
    rawSnippet: 'Short abstract snippet.',
    extractedFacts: [],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

describe('scholarlyPipeline — Full-Text Extraction Matrix', () => {
  it('passes full text (>2,000 chars) per paper instead of 520-char batch truncation and preserves humanVerified cells', async () => {
    const deepMarker = 'CRITICAL_FINDING_AT_CHAR_2500: 485 Wh/kg at 1000 cycles';
    const longFullText = `${'Introductory background text. '.repeat(90)} ${deepMarker}`;
    assert.ok(longFullText.length > 2000);

    const evidence = [
      makeEv({ id: 'ev-1', fullTextExcerpt: longFullText, vaultPageNumber: 4 }),
      makeEv({ id: 'ev-2', fullTextExcerpt: 'Secondary paper with 320 Wh/kg baseline.' }),
    ];

    const columns: ExtractionMatrixColumn[] = [
      { id: 'energy_density', label: 'Energy Density', description: 'Gravimetric Wh/kg' },
      { id: 'cycle_life', label: 'Cycle Life', description: 'Cycle count' },
    ];

    const seenPrompts: string[] = [];
    const mockCaller: StructuredModelCaller = async (params) => {
      seenPrompts.push(params.contents);
      if (params.contents.includes(deepMarker)) {
        return {
          text: JSON.stringify({
            cells: [
              { columnId: 'energy_density', value: '485 Wh/kg', quote: '485 Wh/kg at 1000 cycles', confidence: 'high' },
              { columnId: 'cycle_life', value: '1000 cycles', quote: '485 Wh/kg at 1000 cycles', confidence: 'high' },
            ],
          }),
          usedModel: 'test-model',
          durationMs: 5,
        };
      }
      return {
        text: JSON.stringify({
          cells: [
            { columnId: 'energy_density', value: '320 Wh/kg', quote: '320 Wh/kg baseline', confidence: 'medium' },
            { columnId: 'cycle_life', value: 'Not reported', confidence: 'not_reported' },
          ],
        }),
        usedModel: 'test-model',
        durationMs: 5,
      };
    };

    const matrix = await extractEvidenceMatrixWithLLM({
      topic: 'Solid-state batteries',
      evidence,
      columns,
      model: 'test-model',
      callModel: mockCaller,
    });

    assert.equal(seenPrompts.some((p) => p.includes(deepMarker)), true);
    assert.equal(seenPrompts.length, 2);

    const row1 = matrix.rows.find((r) => r.evidenceId === 'ev-1')!;
    assert.equal(row1.cells.energy_density.value, '485 Wh/kg');
    assert.equal(row1.cells.energy_density.sourcePage, 4);

    const edited = editMatrixCell(matrix, {
      evidenceId: 'ev-1',
      columnId: 'energy_density',
      value: '490 Wh/kg (corrected from Table 2)',
    });
    assert.equal(edited.rows[0].cells.energy_density.humanVerified, true);

    const rerun = await extractEvidenceMatrixWithLLM({
      topic: 'Solid-state batteries',
      evidence,
      columns,
      existingMatrix: edited,
      model: 'test-model',
      callModel: mockCaller,
    });
    assert.equal(
      rerun.rows.find((r) => r.evidenceId === 'ev-1')?.cells.energy_density.value,
      '490 Wh/kg (corrected from Table 2)',
    );
    assert.equal(rerun.rows.find((r) => r.evidenceId === 'ev-1')?.cells.energy_density.humanVerified, true);

    const singleReextracted = await reextractMatrixSliceWithLLM({
      existingMatrix: rerun,
      topic: 'Solid-state batteries',
      evidence,
      evidenceId: 'ev-1',
      columnId: 'energy_density',
      model: 'test-model',
      callModel: mockCaller,
    });
    assert.equal(singleReextracted.rows.find((r) => r.evidenceId === 'ev-1')?.cells.energy_density.value, '485 Wh/kg');

    const reordered = reorderMatrixColumns(singleReextracted, ['cycle_life', 'energy_density']);
    assert.deepEqual(reordered.columns.map((c) => c.id), ['cycle_life', 'energy_density']);

    const deleted = deleteMatrixColumn(reordered, 'cycle_life');
    assert.deepEqual(deleted.columns.map((c) => c.id), ['energy_density']);
    assert.equal(deleted.rows[0].cells.cycle_life, undefined);
  });
});

describe('scholarlyPipeline — PRISMA Systematic Review Screening', () => {
  it('screens papers, auto-excludes retracted works, preserves human overrides, and computes PRISMA counts', async () => {
    const evidence = [
      makeEv({ id: 'ev-1', doi: '10.1000/a', title: 'Clinical Trial A' }),
      makeEv({ id: 'ev-2', doi: '10.1000/b', title: 'Opinion Piece B' }),
      makeEv({ id: 'ev-3', doi: '10.1000/c', title: 'Retracted Paper C', isRetracted: true, retractionNote: 'Retracted' }),
      makeEv({ id: 'ev-4', doi: '10.1000/a', title: 'Duplicate of Trial A' }),
    ];

    const mockCaller: StructuredModelCaller = async () => ({
      text: JSON.stringify({
        decisions: [
          { evidenceId: 'ev-1', decision: 'include', reason: 'Meets RCT inclusion criteria.', confidence: 0.94, criteriaMatched: ['RCT'] },
          { evidenceId: 'ev-2', decision: 'exclude', reason: 'Opinion piece without primary data.', confidence: 0.9, criteriaMatched: ['non-empirical'] },
          { evidenceId: 'ev-4', decision: 'include', reason: 'Meets RCT criteria.', confidence: 0.88, criteriaMatched: ['RCT'] },
        ],
      }),
      usedModel: 'test-screener',
      durationMs: 10,
    });

    const screened = await runPrismaScreeningWithLLM({
      topic: 'Clinical Trial Review',
      evidence,
      inclusionCriteria: 'Randomized controlled trials with primary data',
      exclusionCriteria: 'Opinion pieces, retracted works',
      model: 'test-screener',
      callModel: mockCaller,
    });

    assert.equal(screened.counts?.identified, 4);
    assert.equal(screened.counts?.deduplicated, 3);
    assert.equal(screened.counts?.included, 2);
    assert.equal(screened.counts?.excluded, 2);

    const overridden = overridePrismaDecision(screened, evidence, {
      evidenceId: 'ev-2',
      decision: 'maybe',
      reason: 'Hold for full-text check by PI',
    });
    assert.equal(overridden.records.find((r) => r.evidenceId === 'ev-2')?.humanOverride, true);
    assert.equal(overridden.counts?.maybe, 1);
    assert.equal(computePrismaCounts(evidence, overridden.records).excluded, 1);
  });
});

describe('scholarlyPipeline — Closed-Loop Multi-Model STORM', () => {
  it('routes custom personas to their distinct assigned LLM models and generates non-mutating critique patches', async () => {
    const calledModels: string[] = [];
    const mockCaller: StructuredModelCaller = async (params) => {
      calledModels.push(params.model);
      if (params.systemInstruction.includes('Peer-Review Panel Chair')) {
        return {
          text: JSON.stringify({
            consensusPoints: ['Core metric requires replication.'],
            unresolvedTensions: [],
            blindSpots: [
              {
                title: 'Missing Long-Term Degradation Data',
                description: 'No 10-year cycling data cited.',
                raisedBy: 'Hostile Statistician',
                severity: 'high',
                suggestedQuery: 'solid state battery 10 year degradation empirical study',
              },
            ],
            targetedFollowUpQueries: ['solid state battery 10 year degradation empirical study'],
          }),
          usedModel: params.model,
          durationMs: 5,
        };
      }
      if (params.systemInstruction.includes('surgical Markdown patch')) {
        return {
          text: JSON.stringify({
            proposedText: 'Commercial cells target 450 Wh/kg, though independent cycling stability past 500 cycles remains unverified [ev-1].',
            rationale: 'Added statistical caveat regarding cycle life.',
            citationsUsed: ['ev-1'],
          }),
          usedModel: params.model,
          durationMs: 5,
        };
      }
      return {
        text: JSON.stringify({
          coreThesisChallenge: 'Sample sizes are too small.',
          keyCritiques: [{ point: 'Small sample size N=3', severity: 'high', citedEvidenceIds: ['ev-1'] }],
          probingQuestions: ['What is the confidence interval?'],
          recommendedQueries: ['solid state battery sample size confidence interval'],
        }),
        usedModel: params.model,
        durationMs: 5,
      };
    };

    const evidence = [makeEv({ id: 'ev-1', rawSnippet: 'Prototype reached 450 Wh/kg (N=3 cells).' })];
    const storm = await runStormPeerReviewWithLLM({
      topic: 'Solid-State Batteries',
      mainThesis: 'Commercial cells will reach 450 Wh/kg.',
      branches: [{ topic: 'Chemistry', subtopics: ['Sulfide'] }],
      evidence,
      personaModels: ['fallback-model'],
      synthesisModel: 'gemini-3-flash-preview',
      customPersonas: [
        { id: 'p1', personaName: 'Hostile Statistician', disciplineLens: 'Biostatistics', mandate: 'Audit N and p-values', model: 'anthropic/claude-sonnet-4' },
        { id: 'p2', personaName: 'FDA Reviewer', disciplineLens: 'Regulatory', mandate: 'Check safety', model: 'openai/gpt-5' },
        { id: 'p3', personaName: 'Local Skeptic', disciplineLens: 'Economics', mandate: 'Check unit economics', model: 'ollama/llama3.3' },
      ],
      callModel: mockCaller,
    });

    assert.ok(calledModels.includes('anthropic/claude-sonnet-4'));
    assert.ok(calledModels.includes('openai/gpt-5'));
    assert.ok(calledModels.includes('ollama/llama3.3'));
    assert.deepEqual(storm.personas.map((p) => p.model), [
      'anthropic/claude-sonnet-4',
      'openai/gpt-5',
      'ollama/llama3.3',
    ]);
    assert.equal(storm.blindSpots[0].status, 'open');

    const { storm: resolvedStorm, blindSpot } = updateStormBlindSpotStatus(
      storm,
      storm.blindSpots[0].id,
      'resolved',
    );
    assert.equal(blindSpot?.status, 'resolved');
    assert.equal(resolvedStorm.blindSpots[0].addressedInGapFill, true);

    const originalMd = '# Report\n\n## Performance\n\nCommercial cells target 450 Wh/kg [ev-1].';
    const patch = await proposeStormCritiquePatchWithLLM({
      topic: 'Solid-State Batteries',
      reportMarkdown: originalMd,
      personaName: 'Hostile Statistician',
      critiquePoint: 'Small sample size N=3 and unverified cycling stability',
      citedEvidenceIds: ['ev-1'],
      evidence,
      model: 'test-editor',
      callModel: mockCaller,
    });

    assert.ok(patch.originalText.includes('450 Wh/kg'));
    assert.ok(patch.proposedText.includes('unverified'));
    assert.deepEqual(patch.citationsUsed, ['ev-1']);
  });

  it('produces 0 fake Not reported matrix cells on forced 429 and 500 API errors', async () => {
    const evidence = [
      makeEv({ id: 'ev-1', fullTextExcerpt: 'Study A reported 480 Wh/kg.' }),
      makeEv({ id: 'ev-2', fullTextExcerpt: 'Study B reported 510 Wh/kg.' }),
    ];
    const columns: ExtractionMatrixColumn[] = [
      { id: 'energy_density', label: 'Energy Density', description: 'Wh/kg' },
      { id: 'cycle_life', label: 'Cycle Life', description: 'Cycles' },
    ];

    let attempt = 0;
    const failingCaller: StructuredModelCaller = async () => {
      attempt += 1;
      throw new Error(attempt === 1 ? 'HTTP 429 Too Many Requests' : 'HTTP 500 Internal Server Error');
    };

    const matrix = await extractEvidenceMatrixWithLLM({
      topic: 'Solid-State Batteries',
      evidence,
      columns,
      model: 'test-model',
      callModel: failingCaller,
    });

    assert.equal(matrix.rows.length, 2);
    for (const row of matrix.rows) {
      for (const col of columns) {
        const cell = row.cells[col.id] as AuditedExtractionMatrixCell;
        assert.equal(cell.status, 'extraction_failed');
        assert.notEqual(cell.value, 'Not reported');
        assert.equal(cell.value, '');
        assert.match(cell.error ?? '', /HTTP (429|500)/);
      }
    }
  });

  it('produces 0 fabricated STORM critiques or fake consensus on forced 429 and 500 errors', async () => {
    const evidence = [makeEv({ id: 'ev-1', rawSnippet: 'Prototype reached 450 Wh/kg.' })];

    let callIdx = 0;
    const allFailCaller: StructuredModelCaller = async () => {
      callIdx += 1;
      throw new Error(callIdx % 2 === 1 ? 'HTTP 429 rate limit exceeded' : 'HTTP 500 upstream failure');
    };

    const allFailed = await runStormPeerReviewWithLLM({
      topic: 'Solid-State Batteries',
      mainThesis: 'Commercial cells will reach 450 Wh/kg.',
      branches: [{ topic: 'Chemistry', subtopics: ['Sulfide'] }],
      evidence,
      personaModels: ['model-a', 'model-b', 'model-c'],
      synthesisModel: 'synth-model',
      callModel: allFailCaller,
    });

    assert.equal(allFailed.status, 'failed');
    assert.equal(allFailed.personas.length, 0);
    assert.equal(allFailed.consensusPoints.length, 0);
    assert.equal(allFailed.blindSpots.length, 0);
    assert.equal(allFailed.unresolvedTensions.length, 0);
    assert.equal(allFailed.failedPersonas?.length, 3);
    assert.match(allFailed.error ?? '', /HTTP (429|500)/);

    const synthFailCaller: StructuredModelCaller = async (params) => {
      if (params.systemInstruction.includes('Peer-Review Panel Chair')) {
        throw new Error('HTTP 500 synthesis unavailable');
      }
      return {
        text: JSON.stringify({
          coreThesisChallenge: 'Real critique from persona.',
          keyCritiques: [{ point: 'Small sample size', severity: 'high', citedEvidenceIds: ['ev-1'] }],
          probingQuestions: ['What is the sample size?'],
          recommendedQueries: ['solid state battery sample size benchmark'],
        }),
        usedModel: params.model,
        durationMs: 5,
      };
    };

    const synthFailed = await runStormPeerReviewWithLLM({
      topic: 'Solid-State Batteries',
      mainThesis: 'Commercial cells will reach 450 Wh/kg.',
      branches: [{ topic: 'Chemistry', subtopics: ['Sulfide'] }],
      evidence,
      personaModels: ['model-a'],
      synthesisModel: 'synth-model',
      callModel: synthFailCaller,
    });

    assert.equal(synthFailed.status, 'partial_failure');
    assert.ok(synthFailed.personas.length >= 1);
    assert.equal(synthFailed.consensusPoints.length, 0);
    assert.equal(synthFailed.blindSpots.length, 0);
    assert.match(synthFailed.error ?? '', /Synthesis failed: HTTP 500/);
  });

  it('extracts >20 papers without any 20-paper truncation cap', async () => {
    const evidence = Array.from({ length: 35 }, (_, idx) =>
      makeEv({
        id: `ev-${idx + 1}`,
        title: `Study ${idx + 1}`,
        fullTextExcerpt: `Study ${idx + 1} achieved ${300 + idx} Wh/kg.`,
      }),
    );
    const columns: ExtractionMatrixColumn[] = [
      { id: 'energy_density', label: 'Energy Density', description: 'Wh/kg' },
    ];
    const mockCaller: StructuredModelCaller = async (params) => {
      const m = params.contents.match(/\[(ev-\d+)\]/);
      const evId = m ? m[1] : 'ev-0';
      return {
        text: JSON.stringify({
          cells: [{ columnId: 'energy_density', value: `val-${evId}`, quote: `Study ${evId}`, confidence: 'high' }],
        }),
        usedModel: 'test-model',
        durationMs: 1,
      };
    };

    const matrix = await extractEvidenceMatrixWithLLM({
      topic: 'Solid-State Batteries',
      evidence,
      columns,
      model: 'test-model',
      concurrency: 6,
      callModel: mockCaller,
    });

    assert.equal(matrix.rows.length, 35);
    assert.ok(matrix.rows.some((r) => r.evidenceId === 'ev-35' && r.cells.energy_density.value === 'val-ev-35'));
  });

  it('binds STORM 2.0 personas to CONSORT/STROBE/PRISMA/NEURIPS_REPRODUCIBILITY and preserves manuscriptParagraphRef and counterEvidenceChunkRef anchors', async () => {
    const seenSystems: string[] = [];
    const mockCaller: StructuredModelCaller = async (params) => {
      seenSystems.push(params.systemInstruction);
      if (params.systemInstruction.includes('Peer-Review Panel Chair')) {
        return {
          text: JSON.stringify({
            consensusPoints: ['Allocation concealment needs audit.'],
            unresolvedTensions: [],
            blindSpots: [],
            targetedFollowUpQueries: ['consort allocation concealment'],
          }),
          usedModel: params.model,
          durationMs: 2,
        };
      }
      return {
        text: JSON.stringify({
          coreThesisChallenge: 'Primary endpoint lacks intention-to-treat denominator.',
          keyCritiques: [
            {
              point: 'Missing ITT denominator in Paragraph 2 contradicts trial appendix.',
              severity: 'high',
              citedEvidenceIds: ['ev-1'],
              manuscriptParagraphRef: 'P2',
              counterEvidenceChunkRef: 'ev-1#c1',
              checklistItem: 'CONSORT-16 Intention-to-treat denominator & attrition',
            },
          ],
          probingQuestions: ['What was the dropout rate per arm?'],
          recommendedQueries: ['intention to treat attrition phase 3'],
        }),
        usedModel: params.model,
        durationMs: 2,
      };
    };

    const storm = await runStormPeerReviewWithLLM({
      topic: 'Phase III Clinical Trial of Gene Therapy',
      mainThesis: 'Therapy improves survival by 40%.',
      branches: [{ topic: 'Clinical', subtopics: ['Phase III'] }],
      reportExcerpt: 'First paragraph introduces the clinical trial background and motivation.\n\nSecond paragraph claims a 40% survival improvement without reporting attrition.',
      evidence: [makeEv({ id: 'ev-1', rawSnippet: 'Appendix reports 28% attrition in treatment arm.' })],
      personaModels: ['model-a'],
      synthesisModel: 'synth-model',
      reportingStandards: ['CONSORT', 'STROBE', 'PRISMA', 'NEURIPS_REPRODUCIBILITY'],
      callModel: mockCaller,
    });

    assert.equal(storm.status, 'completed');
    assert.ok(storm.reportingStandardsApplied?.includes('CONSORT'));
    assert.ok(seenSystems.some((s) => s.includes('CONSORT')));
    assert.ok(storm.personas.length >= 3);
    for (const p of storm.personas) {
      assert.ok(
        p.reportingStandard === 'CONSORT' ||
          p.reportingStandard === 'STROBE' ||
          p.reportingStandard === 'PRISMA' ||
          p.reportingStandard === 'NEURIPS_REPRODUCIBILITY',
      );
      for (const c of p.keyCritiques) {
        assert.equal(c.manuscriptParagraphRef, 'P2');
        assert.equal(c.counterEvidenceChunkRef, 'ev-1#c1');
      }
    }
  });
});
