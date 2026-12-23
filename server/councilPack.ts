import { createHash } from 'node:crypto';
import type { CouncilSession, ResearchProtocolRecord, ResearchProtocolSpec } from '../src/council/types';
import {
  buildProtocolSpecFromSession,
  computeProtocolSha256,
  formatProtocolSummaryMarkdown,
} from './engine/researchProtocol';
import {
  runStatisticalForensics,
  type StatisticalForensicsReport,
} from './statisticalForensics';

export const RO_CRATE_CONTEXT = 'https://w3id.org/ro/crate/1.1/context';
export const RO_CRATE_SPEC = 'https://w3id.org/ro/crate/1.1';

export const REQUIRED_COUNCIL_PACK_FILES = [
  'ro-crate-metadata.json',
  'manuscript/report.md',
  'audit/discovery-queries.json',
  'audit/sources-sha256.json',
  'audit/prisma-log.json',
  'audit/extraction-matrix.json',
  'audit/model-ledger.json',
  'audit/verification-report.json',
  'protocol/research-protocol.json',
  'protocol/protocol-summary.md',
  'manifest.sha256.json',
] as const;

export interface CouncilPackDiscoveryQuery {
  query: string;
  provider?: string;
  timestamp: string;
  resultCount?: number;
  notes?: string;
}

export interface CouncilPackModelLedgerEntry {
  timestamp: string;
  provider: string;
  model: string;
  agentName?: string;
  stage?: string;
  prompt?: string;
  promptSha256?: string;
  temperature?: number | null;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface CouncilPackSourceDigest {
  evidenceId: string;
  title: string;
  url?: string;
  doi?: string;
  sha256: string;
  contentBytes: number;
}

export interface CouncilPackInput {
  session: CouncilSession;
  forensicsReport?: StatisticalForensicsReport;
  discoveryQueries?: CouncilPackDiscoveryQuery[];
  modelLedger?: CouncilPackModelLedgerEntry[];
  nliClaimAudit?: unknown;
  sourceDigests?: CouncilPackSourceDigest[];
  protocol?: ResearchProtocolRecord | ResearchProtocolSpec | null;
  generatedAt?: string;
  softwareVersion?: string;
}

export interface CouncilPackFileManifestEntry {
  sha256: string;
  sizeBytes: number;
  encodingFormat: string;
}

export interface CouncilPackSha256Manifest {
  version: '1.0';
  algorithm: 'sha256';
  generatedAt: string;
  councilId: string;
  rootDigest: string;
  files: Record<string, CouncilPackFileManifestEntry>;
}

export interface CouncilPackBundle {
  format: 'councilpack';
  version: '1.1';
  roCrateSpec: typeof RO_CRATE_SPEC;
  councilId: string;
  title: string;
  generatedAt: string;
  rootDigest: string;
  files: Record<string, string>;
  manifest: CouncilPackSha256Manifest;
}

export interface CouncilPackVerificationResult {
  valid: boolean;
  roCrateValid: boolean;
  integrityValid: boolean;
  checkedFiles: number;
  rootDigest: string;
  expectedRootDigest: string;
  errors: string[];
}

interface RoCrateEntity {
  '@id': string;
  '@type': string | string[];
  [key: string]: unknown;
}

interface RoCrateMetadataDocument {
  '@context': string;
  '@graph': RoCrateEntity[];
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function byteLengthUtf8(content: string): number {
  return Buffer.byteLength(content, 'utf8');
}

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function computeRootDigest(files: Record<string, CouncilPackFileManifestEntry>): string {
  const lines = Object.keys(files)
    .sort()
    .map((filePath) => `${filePath}:${files[filePath].sha256}`);
  return sha256Hex(lines.join('\n'));
}

function extractDiscoveryQueries(session: CouncilSession): CouncilPackDiscoveryQuery[] {
  const queries: CouncilPackDiscoveryQuery[] = [];
  const activities = session.liveActivities ?? [];
  for (const activity of activities) {
    if (activity.kind === 'search') {
      queries.push({
        query: activity.searchQuery || activity.title || activity.detail || '',
        provider: activity.provider,
        timestamp: activity.timestamp,
        resultCount: activity.sources?.length,
      });
    }
  }
  if (queries.length === 0 && session.researchBrief) {
    queries.push({
      query: session.researchBrief,
      provider: session.providerPolicy?.mode ?? 'auto',
      timestamp: session.createdAt,
    });
  }
  return queries;
}

function extractSourceDigests(session: CouncilSession): CouncilPackSourceDigest[] {
  return (session.evidence ?? []).map((ev) => {
    const payload = [
      ev.title,
      ev.url,
      ev.rawSnippet ?? '',
      ev.fullTextExcerpt ?? '',
      ...(ev.extractedFacts ?? []),
    ].join('\n');
    return {
      evidenceId: ev.id,
      title: ev.title,
      url: ev.url,
      doi: ev.doi,
      sha256: sha256Hex(payload),
      contentBytes: byteLengthUtf8(payload),
    };
  });
}

function extractModelLedger(
  session: CouncilSession,
  protocolRecord?: ResearchProtocolRecord,
): CouncilPackModelLedgerEntry[] {
  const records = session.usageSummary?.recentRecords ?? [];
  const temperature = protocolRecord?.protocol.settings.temperature ?? null;
  const promptSha256 = protocolRecord?.protocol.prompts.researchPromptSha256;
  return records.map((rec) => ({
    timestamp: rec.timestamp,
    provider: rec.provider,
    model: rec.model,
    agentName: rec.agentName,
    stage: rec.stage,
    ...(promptSha256 ? { promptSha256 } : {}),
    temperature,
    promptTokens: rec.promptTokens,
    completionTokens: rec.completionTokens,
    cachedTokens: rec.cachedTokens,
    totalTokens: rec.totalTokens,
    estimatedCostUsd: rec.estimatedCostUsd,
  }));
}

export function buildCouncilPack(input: CouncilPackInput): CouncilPackBundle {
  const { session } = input;
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const softwareVersion = input.softwareVersion ?? '0.3.0';
  const title = session.report?.title || session.title || `Council ${session.id}`;
  const manuscriptMarkdown = session.report?.markdown ?? '';

  const protocolRecord: ResearchProtocolRecord = (() => {
    const provided = input.protocol;
    if (provided && 'protocolSha256' in provided && 'protocol' in provided) {
      return provided;
    }
    const spec: ResearchProtocolSpec =
      provided && 'searchStrings' in provided
        ? provided
        : buildProtocolSpecFromSession(session, {
            softwareVersion,
            executedAt: generatedAt,
          });
    return {
      id: `proto-snapshot-${session.id}`,
      councilId: session.id,
      version: 1,
      title: spec.title,
      protocol: spec,
      protocolSha256: computeProtocolSha256(spec),
      createdAt: generatedAt,
      updatedAt: generatedAt,
    };
  })();

  const forensicsReport =
    input.forensicsReport ??
    runStatisticalForensics({
      markdown: manuscriptMarkdown,
      matrix: session.extractionMatrix,
    });

  const discoveryQueries = input.discoveryQueries ?? extractDiscoveryQueries(session);
  const sourceDigests = input.sourceDigests ?? extractSourceDigests(session);
  const modelLedger = input.modelLedger ?? extractModelLedger(session, protocolRecord);

  const prismaLog = {
    generatedAt,
    councilId: session.id,
    inclusionCriteria: session.prismaScreening?.inclusionCriteria ?? '',
    exclusionCriteria: session.prismaScreening?.exclusionCriteria ?? '',
    counts: session.prismaScreening?.counts ?? {
      identified: session.evidence?.length ?? 0,
      deduplicated: session.evidence?.length ?? 0,
      screened: session.prismaScreening?.records?.length ?? 0,
      excluded: 0,
      maybe: 0,
      included: session.evidence?.length ?? 0,
      unscreened: 0,
    },
    records: session.prismaScreening?.records ?? [],
  };

  const extractionMatrixPayload = {
    generatedAt: session.extractionMatrix?.generatedAt ?? generatedAt,
    model: session.extractionMatrix?.model ?? session.defaultModel,
    columns: session.extractionMatrix?.columns ?? [],
    rows: (session.extractionMatrix?.rows ?? []).map((row) => ({
      evidenceId: row.evidenceId,
      cells: Object.fromEntries(
        Object.entries(row.cells).map(([colId, cell]) => [
          colId,
          {
            value: cell.value,
            quote: cell.quote ?? null,
            confidence: cell.confidence,
            humanVerified: Boolean(cell.humanVerified),
            editedAt: cell.editedAt ?? null,
            sourcePage: cell.sourcePage ?? null,
            sourceBbox: cell.sourceBbox ?? null,
          },
        ]),
      ),
    })),
  };

  const modelLedgerPayload = {
    generatedAt,
    councilId: session.id,
    defaultModel: session.defaultModel,
    totalCostUsd: session.usageSummary?.totalCostUsd ?? modelLedger.reduce((sum, e) => sum + e.estimatedCostUsd, 0),
    totalTokens: session.usageSummary?.totalTokens ?? modelLedger.reduce((sum, e) => sum + e.totalTokens, 0),
    entries: modelLedger,
  };

  const verificationReportPayload = {
    generatedAt,
    councilId: session.id,
    nliClaimAudit: input.nliClaimAudit ?? {
      totalClaims: session.citations?.length ?? 0,
      claims: session.citations ?? [],
    },
    statisticalForensics: forensicsReport,
  };

  const dataFiles: Array<{ path: string; name: string; encodingFormat: string; content: string }> = [
    {
      path: 'manuscript/report.md',
      name: 'Final Synthesized Manuscript',
      encodingFormat: 'text/markdown',
      content: manuscriptMarkdown,
    },
    {
      path: 'audit/discovery-queries.json',
      name: 'Discovery Queries and API Timestamps',
      encodingFormat: 'application/json',
      content: canonicalJson({
        generatedAt,
        councilId: session.id,
        queries: discoveryQueries,
      }),
    },
    {
      path: 'audit/sources-sha256.json',
      name: 'Source Document SHA-256 Digests',
      encodingFormat: 'application/json',
      content: canonicalJson({
        generatedAt,
        councilId: session.id,
        sources: sourceDigests,
      }),
    },
    {
      path: 'audit/prisma-log.json',
      name: 'PRISMA Deduplication and Screening Audit Log',
      encodingFormat: 'application/json',
      content: canonicalJson(prismaLog),
    },
    {
      path: 'audit/extraction-matrix.json',
      name: 'Evidence Extraction Matrix with Verbatim Quotes and Verification Locks',
      encodingFormat: 'application/json',
      content: canonicalJson(extractionMatrixPayload),
    },
    {
      path: 'audit/model-ledger.json',
      name: 'Model, Prompt, Temperature, and Cost Ledger',
      encodingFormat: 'application/json',
      content: canonicalJson(modelLedgerPayload),
    },
    {
      path: 'audit/verification-report.json',
      name: 'NLI Claim Audit and Deterministic Statistical Forensics Report',
      encodingFormat: 'application/json',
      content: canonicalJson(verificationReportPayload),
    },
    {
      path: 'protocol/research-protocol.json',
      name: 'Canonical Research Protocol Specification (SHA-256 hashed)',
      encodingFormat: 'application/json',
      content: canonicalJson({
        id: protocolRecord.id,
        councilId: protocolRecord.councilId,
        version: protocolRecord.version,
        title: protocolRecord.title,
        protocolSha256: protocolRecord.protocolSha256,
        createdAt: protocolRecord.createdAt,
        updatedAt: protocolRecord.updatedAt,
        protocol: protocolRecord.protocol,
      }),
    },
    {
      path: 'protocol/protocol-summary.md',
      name: 'Human-Readable Research Protocol & Reproducibility Appendix',
      encodingFormat: 'text/markdown',
      content: formatProtocolSummaryMarkdown(protocolRecord),
    },
  ];

  const filesMap: Record<string, string> = {};
  const manifestFiles: Record<string, CouncilPackFileManifestEntry> = {};
  const hasPartRefs: Array<{ '@id': string }> = [];
  const fileEntities: RoCrateEntity[] = [];

  for (const item of dataFiles) {
    const digest = sha256Hex(item.content);
    const sizeBytes = byteLengthUtf8(item.content);
    filesMap[item.path] = item.content;
    manifestFiles[item.path] = {
      sha256: digest,
      sizeBytes,
      encodingFormat: item.encodingFormat,
    };
    hasPartRefs.push({ '@id': item.path });
    fileEntities.push({
      '@id': item.path,
      '@type': 'File',
      name: item.name,
      encodingFormat: item.encodingFormat,
      contentSize: sizeBytes,
      sha256: digest,
    });
  }

  const roCrateDoc: RoCrateMetadataDocument = {
    '@context': RO_CRATE_CONTEXT,
    '@graph': [
      {
        '@type': 'CreativeWork',
        '@id': 'ro-crate-metadata.json',
        conformsTo: { '@id': RO_CRATE_SPEC },
        about: { '@id': './' },
      },
      {
        '@id': './',
        '@type': 'Dataset',
        name: title,
        description: session.researchBrief || title,
        identifier: `council:${session.id}`,
        datePublished: generatedAt,
        license: 'https://creativecommons.org/licenses/by/4.0/',
        hasPart: hasPartRefs,
      },
      ...fileEntities,
      {
        '@id': '#council-create-action',
        '@type': 'CreateAction',
        name: 'Council Reproducible Research Synthesis',
        object: { '@id': './' },
        result: { '@id': 'manuscript/report.md' },
        instrument: { '@id': '#council-engine' },
        startTime: session.createdAt || generatedAt,
        endTime: generatedAt,
        actionStatus: 'http://schema.org/CompletedActionStatus',
      },
      {
        '@id': '#council-engine',
        '@type': 'SoftwareApplication',
        name: 'Council Research Studio',
        version: softwareVersion,
      },
    ],
  };

  const roCrateContent = canonicalJson(roCrateDoc);
  filesMap['ro-crate-metadata.json'] = roCrateContent;
  manifestFiles['ro-crate-metadata.json'] = {
    sha256: sha256Hex(roCrateContent),
    sizeBytes: byteLengthUtf8(roCrateContent),
    encodingFormat: 'application/ld+json',
  };

  const rootDigest = computeRootDigest(manifestFiles);
  const manifest: CouncilPackSha256Manifest = {
    version: '1.0',
    algorithm: 'sha256',
    generatedAt,
    councilId: session.id,
    rootDigest,
    files: manifestFiles,
  };
  filesMap['manifest.sha256.json'] = canonicalJson(manifest);

  return {
    format: 'councilpack',
    version: '1.1',
    roCrateSpec: RO_CRATE_SPEC,
    councilId: session.id,
    title,
    generatedAt,
    rootDigest,
    files: filesMap,
    manifest,
  };
}

function hasType(entity: RoCrateEntity, target: string): boolean {
  const t = entity['@type'];
  if (Array.isArray(t)) {
    return t.includes(target);
  }
  return t === target;
}

export function verifyCouncilPack(bundle: CouncilPackBundle): CouncilPackVerificationResult {
  const errors: string[] = [];
  let roCrateValid = true;
  let integrityValid = true;
  let checkedFiles = 0;

  if (!bundle || typeof bundle !== 'object') {
    return {
      valid: false,
      roCrateValid: false,
      integrityValid: false,
      checkedFiles: 0,
      rootDigest: '',
      expectedRootDigest: '',
      errors: ['Bundle payload must be an object'],
    };
  }

  if (bundle.format !== 'councilpack') {
    errors.push(`Invalid bundle format: expected "councilpack", received "${String(bundle.format)}"`);
    roCrateValid = false;
  }
  if (bundle.roCrateSpec !== RO_CRATE_SPEC) {
    errors.push(`Invalid RO-Crate spec: expected "${RO_CRATE_SPEC}"`);
    roCrateValid = false;
  }

  const files = bundle.files ?? {};
  for (const requiredFile of REQUIRED_COUNCIL_PACK_FILES) {
    if (typeof files[requiredFile] !== 'string') {
      errors.push(`Missing required file: ${requiredFile}`);
      roCrateValid = false;
      integrityValid = false;
    }
  }

  let roCrateDoc: RoCrateMetadataDocument | null = null;
  if (typeof files['ro-crate-metadata.json'] === 'string') {
    try {
      roCrateDoc = JSON.parse(files['ro-crate-metadata.json']) as RoCrateMetadataDocument;
    } catch {
      errors.push('Invalid JSON in ro-crate-metadata.json');
      roCrateValid = false;
    }
  }

  if (roCrateDoc) {
    if (roCrateDoc['@context'] !== RO_CRATE_CONTEXT) {
      errors.push(`Invalid RO-Crate @context: expected "${RO_CRATE_CONTEXT}"`);
      roCrateValid = false;
    }
    if (!Array.isArray(roCrateDoc['@graph'])) {
      errors.push('RO-Crate @graph must be an array');
      roCrateValid = false;
    } else {
      const byId = new Map<string, RoCrateEntity>();
      for (const node of roCrateDoc['@graph']) {
        if (node && typeof node['@id'] === 'string') {
          byId.set(node['@id'], node);
        }
      }
      const descriptor = byId.get('ro-crate-metadata.json');
      if (
        !descriptor ||
        !hasType(descriptor, 'CreativeWork') ||
        (descriptor.conformsTo as { '@id'?: string } | undefined)?.['@id'] !== RO_CRATE_SPEC ||
        (descriptor.about as { '@id'?: string } | undefined)?.['@id'] !== './'
      ) {
        errors.push('RO-Crate metadata descriptor entity is missing or non-compliant');
        roCrateValid = false;
      }

      const rootEntity = byId.get('./');
      if (!rootEntity || !hasType(rootEntity, 'Dataset')) {
        errors.push('RO-Crate Dataset root entity "./" is missing');
        roCrateValid = false;
      } else {
        const hasPart = rootEntity.hasPart;
        if (!Array.isArray(hasPart) || hasPart.length === 0) {
          errors.push('RO-Crate Dataset root entity must declare non-empty hasPart entries');
          roCrateValid = false;
        } else {
          for (const part of hasPart) {
            const partId = (part as { '@id'?: string } | undefined)?.['@id'];
            if (!partId) {
              errors.push('RO-Crate hasPart entry is missing @id');
              roCrateValid = false;
              continue;
            }
            const fileEntity = byId.get(partId);
            if (!fileEntity || !hasType(fileEntity, 'File')) {
              errors.push(`RO-Crate File entity missing for hasPart "${partId}"`);
              roCrateValid = false;
              continue;
            }
            const expectedSha = typeof fileEntity.sha256 === 'string' ? fileEntity.sha256 : '';
            if (!expectedSha) {
              errors.push(`RO-Crate File entity "${partId}" missing sha256 digest`);
              roCrateValid = false;
            } else if (typeof files[partId] === 'string') {
              const actualSha = sha256Hex(files[partId]);
              if (actualSha !== expectedSha) {
                errors.push(`RO-Crate digest mismatch for "${partId}": expected ${expectedSha}, computed ${actualSha}`);
                integrityValid = false;
              }
            } else {
              errors.push(`RO-Crate hasPart file missing from bundle: "${partId}"`);
              integrityValid = false;
            }
          }
        }
      }

      const hasCreateAction = roCrateDoc['@graph'].some((node) => hasType(node, 'CreateAction'));
      if (!hasCreateAction) {
        errors.push('RO-Crate provenance CreateAction entity is missing');
        roCrateValid = false;
      }
    }
  }

  let parsedManifest: CouncilPackSha256Manifest | null = null;
  if (typeof files['manifest.sha256.json'] === 'string') {
    try {
      parsedManifest = JSON.parse(files['manifest.sha256.json']) as CouncilPackSha256Manifest;
    } catch {
      errors.push('Invalid JSON in manifest.sha256.json');
      integrityValid = false;
    }
  }

  let computedRootDigest = '';
  const expectedRootDigest = parsedManifest?.rootDigest ?? bundle.rootDigest ?? '';

  if (parsedManifest) {
    if (parsedManifest.algorithm !== 'sha256') {
      errors.push(`Unsupported manifest algorithm: ${String(parsedManifest.algorithm)}`);
      integrityValid = false;
    }
    const manifestEntries = parsedManifest.files ?? {};
    const computedEntries: Record<string, CouncilPackFileManifestEntry> = {};

    for (const [filePath, entry] of Object.entries(manifestEntries)) {
      if (typeof files[filePath] !== 'string') {
        errors.push(`Manifest file missing from bundle: ${filePath}`);
        integrityValid = false;
        continue;
      }
      checkedFiles += 1;
      const actualSha = sha256Hex(files[filePath]);
      const actualBytes = byteLengthUtf8(files[filePath]);
      computedEntries[filePath] = {
        sha256: actualSha,
        sizeBytes: actualBytes,
        encodingFormat: entry.encodingFormat,
      };
      if (actualSha !== entry.sha256) {
        errors.push(`SHA-256 mismatch for "${filePath}": manifest ${entry.sha256}, actual ${actualSha}`);
        integrityValid = false;
      }
      if (actualBytes !== entry.sizeBytes) {
        errors.push(`Byte size mismatch for "${filePath}": manifest ${entry.sizeBytes}, actual ${actualBytes}`);
        integrityValid = false;
      }
    }

    for (const filePath of Object.keys(files)) {
      if (filePath !== 'manifest.sha256.json' && !Object.hasOwn(manifestEntries, filePath)) {
        errors.push(`Unmanifested file present in bundle: ${filePath}`);
        integrityValid = false;
      }
    }

    computedRootDigest = computeRootDigest(computedEntries);
    if (computedRootDigest !== parsedManifest.rootDigest) {
      errors.push(`Root digest mismatch: manifest ${parsedManifest.rootDigest}, computed ${computedRootDigest}`);
      integrityValid = false;
    }
    if (bundle.rootDigest && bundle.rootDigest !== parsedManifest.rootDigest) {
      errors.push(`Bundle rootDigest (${bundle.rootDigest}) disagrees with manifest.sha256.json (${parsedManifest.rootDigest})`);
      integrityValid = false;
    }
  } else {
    integrityValid = false;
  }

  return {
    valid: errors.length === 0 && roCrateValid && integrityValid,
    roCrateValid,
    integrityValid,
    checkedFiles,
    rootDigest: computedRootDigest,
    expectedRootDigest,
    errors,
  };
}
