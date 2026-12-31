import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { EvidenceRecord } from '../../src/council/types';
import type { StructuredModelCaller } from '../scholarlyPipeline';
import {
  extractClaimsFromMarkdown,
  loadRetractionWatchFromCsv,
  loadRetractionWatchFromFile,
  loadRetractionWatchFromJson,
  parsePubMedRetractionXml,
  retrieveEvidenceContextForClaim,
  runFullManuscriptClaimAudit,
  verifyPubMedRetractionAndErratum,
  verifyRetractionsForEvidence,
  type EvidenceChunkLoader,
  type GranularVerdict,
  type LoadedDocumentSource,
} from '../epistemicEngine';
import { splitIntoSentences } from './claimExtractor';
import { evaluateClaimLocally, runHybridClaimVerification } from './hybridVerifier';

function makeFillerBlock(seed: number, minChars: number): string {
  const base =
    `Contextual background section ${seed} describes institutional governance, archival calibration, editorial workflow conventions, and administrative procedures without specific quantitative outcomes. `;
  const repeats = Math.ceil(minChars / base.length);
  return base.repeat(repeats);
}

function makeEvidence(overrides: Partial<EvidenceRecord> & { id: string }): EvidenceRecord {
  return {
    provider: 'openalex',
    query: 'benchmark evaluation',
    url: `https://journal.example.org/${overrides.id}`,
    title: `Paper ${overrides.id}`,
    doi: `10.1000/bench.${overrides.id}`,
    rawSnippet: 'Introductory abstract summary without late-page metrics.',
    extractedFacts: [],
    retrievedBy: 'scout-bench',
    retrievedAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
}

interface BenchmarkCorpus {
  evidence: EvidenceRecord[];
  chunkLoader: EvidenceChunkLoader;
  supportedClaims: Array<{ text: string; evidenceId: string }>;
  distortionClaims: Array<{ text: string; evidenceId: string; expected: GranularVerdict }>;
  uncitedFactualSentences: string[];
  nonFactualProseSentences: string[];
}

function build200ClaimBenchmark(): BenchmarkCorpus {
  const evidence: EvidenceRecord[] = [];
  const docSources = new Map<string, LoadedDocumentSource>();
  const supportedClaims: Array<{ text: string; evidenceId: string }> = [];

  const domains = [
    { topic: 'solid-state lithium electrolyte', metric: 'ionic conductivity', unit: 'mS/cm', baseVal: 14.2 },
    { topic: 'perovskite tandem solar module', metric: 'power conversion efficiency', unit: '%', baseVal: 31.4 },
    { topic: 'mRNA lipid nanoparticle vaccine', metric: 'neutralizing antibody response', unit: '%', baseVal: 86.5 },
    { topic: 'carbon capture amine sorbent', metric: 'CO2 adsorption capacity', unit: 'mg/kg', baseVal: 218.0 },
    { topic: 'neuromorphic photonic accelerator', metric: 'inference latency', unit: 'ms', baseVal: 11.5 },
    { topic: 'CRISPR prime editing vector', metric: 'editing precision', unit: '%', baseVal: 74.8 },
    { topic: 'grid-scale sodium-ion battery', metric: 'cycle retention', unit: '%', baseVal: 91.2 },
    { topic: 'offshore wind turbine gearbox', metric: 'capacity factor', unit: '%', baseVal: 54.6 },
    { topic: 'early sepsis biomarker panel', metric: 'diagnostic sensitivity', unit: '%', baseVal: 88.4 },
    { topic: 'autonomous desalination membrane', metric: 'salt rejection', unit: '%', baseVal: 98.7 },
  ];

  for (let p = 0; p < 10; p++) {
    const evId = `ev-${p + 1}`;
    const d = domains[p];
    const introFiller = makeFillerBlock(p + 1, 5600);

    const deepPageSentences: string[] = [];
    for (let k = 0; k < 5; k++) {
      const val = Number((d.baseVal + k * 1.7).toFixed(1));
      const cohort = 320 + p * 40 + k * 25;
      const year = 2022 + (k % 4);
      const cohortTag = `Cohort-${p + 1}${String.fromCharCode(65 + k)}`;
      const sentence =
        `In ${year}, ${cohortTag} evaluating ${d.topic} across n = ${cohort} samples recorded ${d.metric} of ${val}${d.unit === '%' ? '%' : ` ${d.unit}`} (p < 0.01).`;
      deepPageSentences.push(sentence);
      supportedClaims.push({
        text: `${cohortTag} evaluating ${d.topic} across n = ${cohort} samples recorded ${d.metric} of ${val}${d.unit === '%' ? '%' : ` ${d.unit}`} in ${year} [${evId}].`,
        evidenceId: evId,
      });
    }

    const mdTableRows: string[] = [
      `Table ${p + 1}A. Deep-Page Markdown Results for ${d.topic}`,
      '| Variant | CohortSize | MetricValue | Year |',
      '| --- | --- | --- | --- |',
    ];
    for (let k = 0; k < 3; k++) {
      const variant = `MDVar-${p + 1}-${k + 1}`;
      const cohortSize = 410 + p * 30 + k * 15;
      const val = Number((d.baseVal + 10 + k * 2.1).toFixed(1));
      const valStr = d.unit === '%' ? `${val}%` : `${val} ${d.unit}`;
      const year = 2024 + (k % 2);
      mdTableRows.push(`| ${variant} | ${cohortSize} | ${valStr} | ${year} |`);
      supportedClaims.push({
        text: `Table ${p + 1}A reports ${variant} for ${d.topic} achieved ${valStr} across ${cohortSize} samples in ${year} [${evId}].`,
        evidenceId: evId,
      });
    }

    const csvTableRows: string[] = [
      `Table ${p + 1}B. CSV Benchmark Summary for ${d.topic}`,
      'Configuration,SampleCount,MeasuredOutput,BatchYear',
    ];
    for (let k = 0; k < 2; k++) {
      const cfg = `CSVConfig-${p + 1}-${k + 1}`;
      const sampleCount = 520 + p * 20 + k * 35;
      const val = Number((d.baseVal + 18 + k * 1.9).toFixed(1));
      const valStr = d.unit === '%' ? `${val}%` : `${val} ${d.unit}`;
      const year = 2025 + (k % 2);
      csvTableRows.push(`${cfg},${sampleCount},${valStr},${year}`);
      supportedClaims.push({
        text: `${cfg} in Table ${p + 1}B for ${d.topic} reached ${valStr} with ${sampleCount} samples in ${year} [${evId}].`,
        evidenceId: evId,
      });
    }

    const fullText = [
      `[Page 1]\n# Introduction to ${d.topic}\n${introFiller.slice(0, 2900)}`,
      `[Page 2]\n## Experimental Background\n${introFiller.slice(2900)}`,
      `[Page 6]\n## Deep Results\n${deepPageSentences.join(' ')}`,
      `[Page 8]\n## Quantitative Tables\n${mdTableRows.join('\n')}\n\n${csvTableRows.join('\n')}`,
    ].join('\n\n');

    evidence.push(
      makeEvidence({
        id: evId,
        title: `Comprehensive Analysis of ${d.topic}`,
        fullTextExcerpt: fullText,
        rawSnippet: `Abstract: We investigate ${d.topic} protocols and methodology.`,
      }),
    );

    if (p < 5) {
      docSources.set(evId, {
        docId: `doc-${evId}`,
        title: `Comprehensive Analysis of ${d.topic}`,
        chunks: [
          {
            id: `${evId}-c1`,
            pageNumber: 1,
            sectionHeading: 'Introduction',
            text: introFiller.slice(0, 2800),
            charStart: 0,
            charEnd: 2800,
          },
          {
            id: `${evId}-c2`,
            pageNumber: 2,
            sectionHeading: 'Background',
            text: introFiller.slice(2800),
            charStart: 2800,
            charEnd: 5600,
          },
          {
            id: `${evId}-c3`,
            pageNumber: 6,
            sectionHeading: 'Deep Results',
            text: deepPageSentences.join(' '),
            charStart: 5650,
            charEnd: 6900,
          },
          {
            id: `${evId}-c4`,
            pageNumber: 8,
            sectionHeading: 'Quantitative Tables',
            text: `${mdTableRows.join('\n')}\n\n${csvTableRows.join('\n')}`,
            charStart: 6950,
            charEnd: 8200,
            isTableChunk: true,
          },
        ],
        tables: [
          {
            id: `${evId}-structured-tbl`,
            title: `Table ${p + 1}A. Deep-Page Markdown Results for ${d.topic}`,
            pageNumber: 8,
            headers: ['Variant', 'CohortSize', 'MetricValue', 'Year'],
            rows: mdTableRows.slice(3).map((r) =>
              r
                .slice(1, -1)
                .split('|')
                .map((c) => c.trim()),
            ),
          },
        ],
        fullText,
      });
    }
  }

  const distortionClaims: Array<{ text: string; evidenceId: string; expected: GranularVerdict }> = [];
  let nextEvNum = 11;

  for (let i = 0; i < 18; i++) {
    const evId = `ev-${nextEvNum++}`;
    const truePct = 12 + i * 2;
    const falsePct = truePct + 45;
    const trueN = 200 + i * 25;
    const falseN = trueN * 5;
    const isSampleSizeCase = i % 3 === 0;

    evidence.push(
      makeEvidence({
        id: evId,
        title: `Quantitative Study ${i + 1}`,
        fullTextExcerpt: isSampleSizeCase
          ? `${makeFillerBlock(100 + i, 5200)}\n\n[Page 5]\nThe multicenter trial enrolled n = ${trueN} patients and observed a ${truePct}% response rate for Protocol-${i + 1}.`
          : `${makeFillerBlock(100 + i, 5200)}\n\n[Page 5]\nBenchmark evaluation of System-${i + 1} achieved ${truePct}% energy savings across n = ${trueN} units.`,
      }),
    );

    distortionClaims.push({
      text: isSampleSizeCase
        ? `The multicenter trial enrolled n = ${falseN} patients and observed a ${truePct}% response rate for Protocol-${i + 1} [${evId}].`
        : `Benchmark evaluation of System-${i + 1} achieved ${falsePct}% energy savings across n = ${trueN} units [${evId}].`,
      evidenceId: evId,
      expected: 'numeric_mismatch',
    });
  }

  for (let i = 0; i < 16; i++) {
    const evId = `ev-${nextEvNum++}`;
    const isDirectional = i % 2 === 1;

    evidence.push(
      makeEvidence({
        id: evId,
        title: `Replication Study ${i + 1}`,
        fullTextExcerpt: isDirectional
          ? `${makeFillerBlock(200 + i, 5200)}\n\n[Page 6]\nIn the 2025 follow-up, Compound-${i + 1} significantly increased mortality rate among treated subjects.`
          : `${makeFillerBlock(200 + i, 5200)}\n\n[Page 6]\nControlled testing of Intervention-${i + 1} found no statistically significant improvement in cognitive recovery.`,
      }),
    );

    distortionClaims.push({
      text: isDirectional
        ? `In the 2025 follow-up, Compound-${i + 1} significantly reduced mortality rate among treated subjects [${evId}].`
        : `Controlled testing of Intervention-${i + 1} found a statistically significant improvement in cognitive recovery [${evId}].`,
      evidenceId: evId,
      expected: 'contradicted',
    });
  }

  for (let i = 0; i < 16; i++) {
    const evId = `ev-${nextEvNum++}`;
    const mode = i % 3;

    if (mode === 0) {
      evidence.push(
        makeEvidence({
          id: evId,
          title: `Observational Cohort ${i + 1}`,
          fullTextExcerpt: `${makeFillerBlock(300 + i, 5200)}\n\n[Page 7]\nIn this observational cross-sectional cohort, Biomarker-${i + 1} was associated with lower cardiovascular risk, which suggests a potential link but does not establish causality.`,
        }),
      );
      distortionClaims.push({
        text: `Biomarker-${i + 1} conclusively proves and directly causes lower cardiovascular risk [${evId}].`,
        evidenceId: evId,
        expected: 'scope_overclaim',
      });
    } else if (mode === 1) {
      evidence.push(
        makeEvidence({
          id: evId,
          title: `Regional Pilot Study ${i + 1}`,
          fullTextExcerpt: `${makeFillerBlock(300 + i, 5200)}\n\n[Page 7]\nIn a small regional pilot restricted to a subset of elderly clinics, Deployment-${i + 1} improved triage workflow.`,
        }),
      );
      distortionClaims.push({
        text: `Deployment-${i + 1} universally improves triage workflow across all clinics worldwide [${evId}].`,
        evidenceId: evId,
        expected: 'scope_overclaim',
      });
    } else {
      evidence.push(
        makeEvidence({
          id: evId,
          title: `Preclinical Murine Study ${i + 1}`,
          fullTextExcerpt: `${makeFillerBlock(300 + i, 5200)}\n\n[Page 7]\nPreclinical experiments in a mouse model demonstrated that Molecule-${i + 1} slowed tumor progression in vitro and in murine assays.`,
        }),
      );
      distortionClaims.push({
        text: `Molecule-${i + 1} is clinically proven to slow tumor progression in human patients [${evId}].`,
        evidenceId: evId,
        expected: 'scope_overclaim',
      });
    }
  }

  const uncitedFactualSentences: string[] = [];
  for (let i = 0; i < 50; i++) {
    const kind = i % 5;
    if (kind === 0) {
      uncitedFactualSentences.push(
        `Global grid storage installations grew by ${18 + i}% in 2025 across industrial regions.`,
      );
    } else if (kind === 1) {
      uncitedFactualSentences.push(
        `A randomized multicenter evaluation of Therapy-${i + 1} across n = ${400 + i * 10} patients achieved significance (p < 0.004).`,
      );
    } else if (kind === 2) {
      uncitedFactualSentences.push(
        `Recent clinical trials demonstrated that Regimen-${i + 1} significantly reduced hospital readmissions compared to standard care.`,
      );
    } else if (kind === 3) {
      uncitedFactualSentences.push(
        `Prototype Alloy-${i + 1} delivered ${320 + i * 3} Wh/kg specific energy at ambient operating temperature.`,
      );
    } else {
      uncitedFactualSentences.push(
        `Meta-analysis findings confirmed that Algorithm-${i + 1} outperformed baseline classifiers with AUC = 0.${82 + (i % 15)}.`,
      );
    }
  }

  const nonFactualProseSentences: string[] = [
    'In this section, we outline the analytical framework used to evaluate recent literature.',
    'The following discussion organizes themes by methodology and deployment readiness.',
    'Next, we examine key trade-offs across competing technical architectures.',
    'Below, we summarize the primary limitations identified during synthesis.',
    'As discussed above, methodological heterogeneity complicates direct comparisons.',
    'Turning to governance considerations, stakeholder alignment remains a central theme.',
    'Table 1 summarizes the organizational layout of the evaluation matrix.',
    'Figure 2 illustrates the conceptual workflow connecting retrieval and auditing.',
    'In summary, these sections highlight recurring structural patterns across domains.',
    'Further research is needed to clarify long-term operational dynamics.',
    'Future work should investigate standardized reporting templates across laboratories.',
    'How should practitioners weigh interpretability against predictive accuracy?',
    'What institutional safeguards best support reproducible benchmarking?',
    'This report synthesizes multidisciplinary perspectives for research teams.',
    'Here we consider practical constraints affecting real-world implementation.',
    'Moving forward, collaborative protocols can improve transparency across institutions.',
    'First, we review foundational terminology before examining empirical case studies.',
    'Finally, we outline open methodological questions for subsequent reviews.',
    'To summarize, transparent documentation supports independent replication.',
    'Let us now examine the conceptual taxonomy presented in the appendix.',
    'The remainder of this chapter addresses implementation workflows and tooling.',
    'Background prose without citations provides connective narrative structure.',
    'Additional studies are warranted to explore cross-regional transferability.',
    'This paper organizes evidence into thematic clusters for clarity.',
    'Overall, these considerations frame the comparative synthesis that follows.',
  ];

  const chunkLoader: EvidenceChunkLoader = (ev) => docSources.get(ev.id) ?? null;

  return {
    evidence,
    chunkLoader,
    supportedClaims,
    distortionClaims,
    uncitedFactualSentences,
    nonFactualProseSentences,
  };
}

describe('verification — Stage 2 Deep-Page & Table Retrieval', () => {
  it('retrieves deep-page chunks past char 5,000 and parsed tables with 6,000+ char context capacity', async () => {
    const filler = makeFillerBlock(99, 6200);
    const fullText = [
      `[Page 1]\n# Introduction\n${filler}`,
      '[Page 7]\n## Late-Stage Results\nCatalyst Zeta-9 achieved 94.3% Faradaic efficiency at 420 mA/cm2 across n = 180 endurance cycles.',
      '[Page 9]\n## Comparative Table\n| Catalyst | Efficiency | Cycles |\n| --- | --- | --- |\n| Zeta-9 | 94.3% | 180 |\n| Baseline | 61.0% | 45 |',
    ].join('\n\n');

    const ev = makeEvidence({
      id: 'ev-deep',
      title: 'Zeta-9 Catalyst Endurance Study',
      fullTextExcerpt: fullText,
      rawSnippet: 'Introductory abstract mentioning general electrochemistry.',
    });

    const ctx = await retrieveEvidenceContextForClaim(
      'Catalyst Zeta-9 achieved 94.3% Faradaic efficiency across 180 cycles.',
      ev,
      { maxContextChars: 8000, topKChunks: 5, maxTables: 4 },
    );

    assert.ok(ctx.chunks.some((c) => c.charStart >= 5000));
    assert.ok(ctx.formattedContext.includes('94.3%'));
    assert.ok(ctx.tables.length >= 1);
    assert.ok(ctx.tables[0].linearizedText.includes('Zeta-9'));
    assert.ok(ctx.totalChars > 1400);
    assert.ok(ctx.totalChars >= 6000);
  });
});

describe('verification — Retraction Watch & PubMed XML Unit Tests', () => {
  it('loads Retraction Watch CSV and JSON caches and resolves DOI and PMID lookups', () => {
    const csv = [
      'Record ID,Title,OriginalPaperDOI,RetractionDOI,OriginalPaperPubMedID,Reason,RetractionDate,RetractionNature',
      '5001,"Retracted Battery Paper",https://doi.org/10.1038/s41586-024-99999-1,10.1038/retract-99999,38881111,"+Duplication of Image;+Unreliable Data",2025-02-14,Retraction',
    ].join('\n');

    const csvIndex = loadRetractionWatchFromCsv(csv);
    const doiHit = csvIndex.lookup({ doi: '10.1038/S41586-024-99999-1' });
    const pmidHit = csvIndex.lookup({ pmid: 'PMID: 38881111' });
    assert.ok(doiHit);
    assert.ok(pmidHit);
    assert.equal(doiHit?.retractionDoi, '10.1038/retract-99999');
    assert.equal(pmidHit?.pmid, '38881111');

    const json = JSON.stringify([
      {
        recordId: '5002',
        OriginalPaperDOI: '10.1126/science.abc1234',
        OriginalPaperPubMedID: '37772222',
        Reason: 'Plagiarism',
        RetractionNature: 'Retraction',
      },
    ]);
    const jsonIndex = loadRetractionWatchFromJson(json);
    assert.ok(jsonIndex.lookup({ doi: '10.1126/science.abc1234' }));
    assert.ok(jsonIndex.lookup({ pmid: '37772222' }));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-test-'));
    const tmpFile = path.join(tmpDir, 'retraction_watch.json');
    fs.writeFileSync(tmpFile, json, 'utf8');
    try {
      const fileIndex = loadRetractionWatchFromFile(tmpFile);
      assert.ok(fileIndex.lookup({ doi: '10.1126/science.abc1234' }));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses PubMed efetch and esummary XML for Retracted Publication, Retraction of Publication, and Published Erratum', async () => {
    const efetchRetracted = `
      <PubmedArticleSet>
        <PubmedArticle>
          <MedlineCitation>
            <Article>
              <PublicationTypeList>
                <PublicationType UI="D016428">Journal Article</PublicationType>
                <PublicationType UI="D016441">Retracted Publication</PublicationType>
              </PublicationTypeList>
            </Article>
            <CommentsCorrectionsList>
              <CommentsCorrections RefType="RetractionIn"><PMID>39000999</PMID></CommentsCorrections>
            </CommentsCorrectionsList>
          </MedlineCitation>
        </PubmedArticle>
      </PubmedArticleSet>`;

    const parsedEfetch = parsePubMedRetractionXml(efetchRetracted, '39000111');
    assert.equal(parsedEfetch.isRetracted, true);
    assert.equal(parsedEfetch.hasErratum, false);
    assert.ok(parsedEfetch.publicationTypes.includes('Retracted Publication'));

    // Single-pass XML entity decoding (no double-decode, hex entities supported, RefType attributes decoded)
    const encodedXml = `
      <PubmedArticleSet>
        <PubmedArticle>
          <MedlineCitation>
            <Article>
              <PublicationTypeList>
                <PublicationType>Note &amp;lt;A&amp;gt; &#x2014; &amp;amp;</PublicationType>
              </PublicationTypeList>
            </Article>
            <CommentsCorrectionsList>
              <CommentsCorrections RefType='Retraction&#x49;n'><PMID>39000888</PMID></CommentsCorrections>
            </CommentsCorrectionsList>
          </MedlineCitation>
        </PubmedArticle>
      </PubmedArticleSet>`;
    const parsedEncoded = parsePubMedRetractionXml(encodedXml, '39000112');
    assert.equal(parsedEncoded.isRetracted, true);
    assert.ok(parsedEncoded.publicationTypes.includes('Note &lt;A&gt; \u2014 &amp;'));

    const esummaryNotice = `
      <eSummaryResult>
        <DocSum>
          <Id>39000222</Id>
          <Item Name="PubTypeList" Type="List">
            <Item Name="PubType" Type="String">Retraction of Publication</Item>
          </Item>
        </DocSum>
      </eSummaryResult>`;

    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('39000222')) return new Response(esummaryNotice, { status: 200 });
      return new Response(
        `<PubmedArticleSet><PubmedArticle><MedlineCitation><Article><PublicationTypeList><PublicationType>Published Erratum</PublicationType></PublicationTypeList></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`,
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const esumRes = await verifyPubMedRetractionAndErratum('39000222', {
      fetchImpl: mockFetch,
      endpoint: 'esummary',
    });
    assert.equal(esumRes.checked, true);
    assert.equal(esumRes.isRetracted, true);

    const batchRes = await verifyRetractionsForEvidence(
      [
        makeEvidence({ id: 'ev-pmid-retracted', doi: undefined, provider: 'pubmed', pmid: '39000222' }),
        makeEvidence({ id: 'ev-pmid-erratum', doi: undefined, provider: 'pubmed', pmid: '39000333' }),
      ],
      { fetchImpl: mockFetch },
    );
    assert.equal(batchRes.checkedCount, 2);
    assert.equal(batchRes.retractedCount, 1);
    assert.equal(batchRes.evidence[0].isRetracted, true);
    assert.equal(batchRes.evidence[1].isRetracted, false);
    assert.ok(batchRes.evidence[1].retractionNote?.includes('Published Erratum'));
  });
});

describe('verification — 200-Claim Evaluation Harness (Precision >= 90%, Recall >= 85%)', () => {
  it('evaluates 100 deep-page/table supported + 50 distortion + 50 uncited factual claims (plus 25 non-factual prose negatives)', async () => {
    const benchmark = build200ClaimBenchmark();
    assert.equal(benchmark.supportedClaims.length, 100);
    assert.equal(benchmark.distortionClaims.length, 50);
    assert.equal(benchmark.uncitedFactualSentences.length, 50);
    assert.equal(benchmark.nonFactualProseSentences.length, 25);

    const manuscriptSections = [
      '# Comprehensive Multi-Domain Verification Benchmark',
      '## Deep-Page & Table Findings',
      ...benchmark.supportedClaims.map((c) => c.text),
      '## Distorted Assertions',
      ...benchmark.distortionClaims.map((c) => c.text),
      '## Uncited Factual Statements',
      ...benchmark.uncitedFactualSentences,
      '## Editorial Transitions & Framing',
      ...benchmark.nonFactualProseSentences,
    ];
    const markdown = manuscriptSections.join('\n\n');

    const extracted = extractClaimsFromMarkdown(markdown, { includeUncited: true });
    const uncitedExtracted = extracted.filter((c) => !c.cited);
    const nonFactualSet = new Set(benchmark.nonFactualProseSentences);
    const nonFactualFalsePositives = uncitedExtracted.filter((c) =>
      nonFactualSet.has(c.claimText),
    ).length;

    const failIfCalled: StructuredModelCaller = async () => {
      throw new Error('Local fast-path benchmark should not require live LLM');
    };

    const audit = await runFullManuscriptClaimAudit({
      markdown,
      evidence: benchmark.evidence,
      model: 'local-benchmark-harness',
      callModel: failIfCalled,
      chunkLoader: benchmark.chunkLoader,
      includeUncitedClaims: true,
      enableLocalFastPath: true,
      maxContextChars: 8000,
    });

    const checkByClaimText = new Map(audit.checks.map((c) => [c.claimText, c]));

    let supportedCorrect = 0;
    for (const item of benchmark.supportedClaims) {
      const chk = checkByClaimText.get(item.text);
      if (chk?.granularVerdict === 'supported') {
        supportedCorrect += 1;
      }
    }

    let distortionCorrect = 0;
    for (const item of benchmark.distortionClaims) {
      const chk = checkByClaimText.get(item.text);
      if (chk?.granularVerdict === item.expected) {
        distortionCorrect += 1;
      }
    }

    let uncitedCorrect = 0;
    for (const sentence of benchmark.uncitedFactualSentences) {
      const chk = checkByClaimText.get(sentence);
      if (chk?.granularVerdict === 'uncited_claim') {
        uncitedCorrect += 1;
      }
    }

    const totalTruePositives = supportedCorrect + distortionCorrect + uncitedCorrect;
    const totalGoldClaims = 200;
    const totalPredictedClaims = audit.checks.length;

    const recall = totalTruePositives / totalGoldClaims;
    const precision = totalTruePositives / Math.max(1, totalPredictedClaims);

    console.log(
      JSON.stringify({
        harness: '200-claim-verification-benchmark',
        supportedCorrect: `${supportedCorrect}/100`,
        distortionCorrect: `${distortionCorrect}/50`,
        uncitedCorrect: `${uncitedCorrect}/50`,
        nonFactualFalsePositives: `${nonFactualFalsePositives}/25`,
        fastPathResolved: audit.summary.fastPathResolved,
        llmEscalated: audit.summary.llmEscalated,
        precision: Number((precision * 100).toFixed(2)),
        recall: Number((recall * 100).toFixed(2)),
      }),
    );

    assert.equal(nonFactualFalsePositives, 0);
    assert.ok(
      precision >= 0.9,
      `Expected precision >= 0.90, got ${(precision * 100).toFixed(2)}%`,
    );
    assert.ok(
      recall >= 0.85,
      `Expected recall >= 0.85, got ${(recall * 100).toFixed(2)}%`,
    );
  });

  it('caches per-evidence chunks/tables/IDF across hybrid verification batch and preserves abbreviation sentence splitting', async () => {
    // Abbreviation preservation regression check
    const split = splitIntoSentences(
      'Dr. Smith et al. reported 94.2% yield (e.g. Fig. 2, pp. 12-14, Sept. 2025) in U.S. trials. Prof. Lee confirmed approx. 3.14 mS/cm in Table 1.',
    );
    assert.equal(split.length, 2);
    assert.ok(split[0].includes('Dr. Smith et al.'));
    assert.ok(split[0].includes('e.g. Fig. 2, pp. 12-14, Sept. 2025'));
    assert.ok(split[1].includes('Prof. Lee confirmed approx. 3.14 mS/cm'));

    // Per-evidence cache check: 30 claims over 3 unique PDFs must invoke chunkLoader exactly 3 times
    const evidenceById = new Map<string, EvidenceRecord>();
    const docs = new Map<string, LoadedDocumentSource>();
    const claimLines: string[] = ['# Batch Cache Test', '## Results'];

    for (let p = 0; p < 3; p += 1) {
      const evId = `ev-${p + 1}`;
      const deepSentences: string[] = [];
      for (let k = 0; k < 10; k += 1) {
        const val = (50 + p * 5 + k * 1.5).toFixed(1);
        const n = 200 + p * 30 + k * 10;
        deepSentences.push(
          `In 2025, Trial-${p + 1}-${k + 1} for Material-${p + 1} across n = ${n} samples achieved ${val}% retention (p < 0.01).`,
        );
        claimLines.push(
          `Trial-${p + 1}-${k + 1} for Material-${p + 1} across n = ${n} samples achieved ${val}% retention in 2025 [${evId}].`,
        );
      }
      const filler = makeFillerBlock(p + 1, 4000);
      const fullText = `[Page 1]\n${filler}\n\n[Page 6]\n${deepSentences.join(' ')}`;
      docs.set(evId, {
        docId: `doc-${evId}`,
        title: `Material-${p + 1} Study`,
        chunks: [
          { id: `${evId}-c1`, pageNumber: 1, sectionHeading: 'Intro', text: filler, charStart: 0, charEnd: filler.length },
          { id: `${evId}-c2`, pageNumber: 6, sectionHeading: 'Results', text: deepSentences.join(' '), charStart: filler.length + 10, charEnd: fullText.length },
        ],
        tables: [],
        fullText,
      });
      evidenceById.set(
        evId,
        makeEvidence({
          id: evId,
          title: `Material-${p + 1} Study`,
          fullTextExcerpt: fullText,
        }),
      );
    }

    const claims = extractClaimsFromMarkdown(claimLines.join('\n\n'), { includeUncited: false });
    assert.equal(claims.length, 30);

    let loaderCallCount = 0;
    const chunkLoader: EvidenceChunkLoader = (ev) => {
      loaderCallCount += 1;
      return docs.get(ev.id) ?? null;
    };

    const batchRes = await runHybridClaimVerification({
      claims,
      evidenceById,
      model: 'test-model',
      callModel: async () => {
        throw new Error('Should resolve locally without LLM');
      },
      auditorName: 'cache-auditor',
      checkedAt: '2026-12-20T00:00:00.000Z',
      classifyTier: () => 1,
      chunkLoader,
      enableLocalFastPath: true,
      maxContextChars: 8000,
    });

    assert.equal(loaderCallCount, 3, 'chunkLoader must be called exactly once per unique evidence PDF');
    assert.equal(batchRes.fastPathResolved, 30);
    assert.equal(batchRes.llmEscalated, 0);

    // Compare sampled claims against uncached single-claim retrieval + local evaluation
    for (const idx of [0, 14, 29]) {
      const claim = claims[idx];
      const ev = evidenceById.get(claim.evidenceId.toLowerCase())!;
      const uncachedCtx = await retrieveEvidenceContextForClaim(claim.claimText, ev, {
        chunkLoader: (e) => docs.get(e.id) ?? null,
        topKChunks: 5,
        maxTables: 4,
        maxContextChars: 8000,
      });
      const uncachedLocal = evaluateClaimLocally(claim.claimText, uncachedCtx);
      const batchCheck = batchRes.checks[idx];
      assert.equal(batchCheck.granularVerdict, uncachedLocal.granularVerdict);
      assert.deepEqual(batchCheck.matchedChunkIds, uncachedLocal.matchedChunkIds);
      assert.equal(batchCheck.auditorNote, uncachedLocal.rationale);
    }
  });
});
