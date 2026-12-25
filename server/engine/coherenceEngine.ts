import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import {
  detectSampleSizeDrift,
  detectTermDriftAcrossChapters,
  extractChapterNodesDeterministic,
  linkNodesAndDetectStructuralIssues,
  scoreModality,
  type CoherenceChapterInput,
} from '../../src/council/coherenceRules';
import {
  ArgumentEdgeRelationSchema,
  ArgumentNodeKindSchema,
  type ArgumentEdge,
  type ArgumentNode,
  type CoherenceChapterSummary,
  type CoherenceIssue,
  type CoherenceProgressEvent,
  type CoherenceRunRecord,
} from '../../src/council/coherenceTypes';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { isAirGapEnabled } from '../airGapGuard';
import {
  createCoherenceRunId,
  getLatestCoherenceRunByProject,
  saveCoherenceRun,
} from '../coherenceDb';
import { getCouncilSession } from '../councilEngine';
import { isLlmProviderConfigured } from '../llmProviderClient';
import {
  computeContentSha256,
  countTextWords,
  getProjectWithChapters,
  updateProjectChapter,
  type ProjectWithChaptersRecord,
} from '../projectsDb';
import { FAST_MODEL } from './engineUtils';
import {
  computeStableHash,
  FeatureAbortError,
  featureRuntime,
  isAbortError,
  mapWithConcurrency,
  type FeatureRuntime,
} from './featureRuntime';
import { callStructuredJsonWithReliability } from './modelGateway';

export {
  detectSampleSizeDrift,
  detectTermDriftAcrossChapters,
  extractChapterNodesDeterministic,
  linkNodesAndDetectStructuralIssues,
  scoreModality,
};

export const COHERENCE_ENGINE_VERSION = 'coherence-v1';
const CHAPTER_EXTRACTION_CONCURRENCY = 3;
const MAX_CHAPTER_CHARS_FOR_LLM = 18_000;
const MAX_NODES_PER_CHAPTER = 12;

export interface ChapterExtractionResult {
  nodes: ArgumentNode[];
  usedLlm: boolean;
}

export interface CoherenceEngineDependencies {
  runtime?: FeatureRuntime;
  loadProject?: (projectId: string) => ProjectWithChaptersRecord | null;
  loadChapterMarkdown?: (sessionId: string) => string | null;
  callStructuredLlm?: typeof callStructuredJsonWithReliability;
  isProviderReady?: (modelId: string) => boolean;
  /** Optional override for per-chapter node extraction (useful in tests & custom pipelines). */
  extractChapterNodes?: (
    chapter: CoherenceChapterInput,
    ctx: { modelId: string; canUseLlm: boolean; signal?: AbortSignal },
  ) => Promise<ChapterExtractionResult>;
  /** Optional override for cross-chapter linking (useful in tests & custom pipelines). */
  linkArgumentNodes?: (
    nodes: ArgumentNode[],
    ctx: { modelId: string; canUseLlm: boolean; signal?: AbortSignal },
  ) => Promise<Array<Omit<ArgumentEdge, 'id'> & { id?: string }>>;
}

export interface AnalyzeProjectCoherenceParams {
  projectId: string;
  modelId?: string;
  bypassCache?: boolean;
  offlineOnly?: boolean;
  signal?: AbortSignal;
}

const LlmChapterNodesSchema = z.object({
  nodes: z
    .array(
      z.object({
        kind: ArgumentNodeKindSchema,
        text: z.string().trim().min(12).max(600),
        sectionHeading: z.string().trim().max(240).default('Overview'),
      }),
    )
    .max(MAX_NODES_PER_CHAPTER),
});

const LlmGraphLinksSchema = z.object({
  edges: z
    .array(
      z.object({
        fromId: z.string().trim().min(1).max(160),
        toId: z.string().trim().min(1).max(160),
        relation: ArgumentEdgeRelationSchema,
        confidence: z.number().min(0).max(1).optional(),
        rationale: z.string().trim().max(400).optional(),
      }),
    )
    .max(120),
});

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new FeatureAbortError('Coherence analysis aborted.');
  }
}

function resolveModelAndProviderReady(
  requestedModelId: string | undefined,
  offlineOnly: boolean | undefined,
  deps?: CoherenceEngineDependencies,
): { modelId: string; canUseLlm: boolean } {
  const modelId = requestedModelId?.trim() || FAST_MODEL;
  if (offlineOnly || isAirGapEnabled()) {
    return { modelId, canUseLlm: false };
  }
  if (deps?.isProviderReady) {
    return { modelId, canUseLlm: deps.isProviderReady(modelId) };
  }
  const provider = getProviderFromModelId(modelId);
  return { modelId, canUseLlm: isLlmProviderConfigured(provider) };
}

function locateNodeOffset(markdown: string, text: string, sectionHeading: string): number {
  const probe = text.trim().slice(0, Math.min(48, text.trim().length));
  if (probe.length >= 12) {
    const directIdx = markdown.indexOf(probe);
    if (directIdx >= 0) return directIdx;
    const lowerIdx = markdown.toLowerCase().indexOf(probe.toLowerCase());
    if (lowerIdx >= 0) return lowerIdx;
  }
  if (sectionHeading.trim().length >= 3) {
    const headingIdx = markdown.toLowerCase().indexOf(sectionHeading.trim().toLowerCase());
    if (headingIdx >= 0) return headingIdx;
  }
  return 0;
}

function stableNodeHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

async function extractChapterNodesWithLlm(
  chapter: CoherenceChapterInput,
  modelId: string,
  signal: AbortSignal | undefined,
  deps?: CoherenceEngineDependencies,
): Promise<ChapterExtractionResult> {
  const callLlm = deps?.callStructuredLlm ?? callStructuredJsonWithReliability;
  const trimmedMarkdown = chapter.markdown.slice(0, MAX_CHAPTER_CHARS_FOR_LLM);

  const systemInstruction = [
    'You are a scholarly argument structure analyst for Council.',
    'Extract concise, verbatim-grounded argument nodes from a single manuscript chapter.',
    'Classify each node strictly into one of: "aim" (research question, hypothesis, or chapter objective), "method" (design, sample, cohort, instrument, or statistical model), "result" (empirical finding or quantitative estimate), or "conclusion" (synthesized takeaway, causal interpretation, or recommendation).',
    'Preserve the exact epistemic hedging wording (e.g., "may reduce", "suggests", "proves", "definitively reduces") from the chapter text — NEVER strengthen or soften the author wording.',
    `Return at most ${MAX_NODES_PER_CHAPTER} high-signal nodes covering the distinct aims, methods, results, and conclusions in this chapter.`,
  ].join(' ');

  const prompt = [
    `Chapter ${chapter.orderIndex + 1}: ${chapter.title}`,
    '---',
    trimmedMarkdown,
    '---',
    'Return strict JSON: { "nodes": [{ "kind": "aim"|"method"|"result"|"conclusion", "text": "...", "sectionHeading": "..." }] }.',
  ].join('\n');

  try {
    const result = await callLlm({
      model: modelId,
      thinkingLevel: 'low',
      systemInstruction,
      contents: prompt,
      schema: LlmChapterNodesSchema,
      stageLabel: 'coherence_chapter_nodes',
      temperature: 0.1,
      signal,
    });

    if (result.data.nodes.length === 0) {
      return {
        nodes: extractChapterNodesDeterministic(chapter, MAX_NODES_PER_CHAPTER),
        usedLlm: false,
      };
    }

    const mapped: ArgumentNode[] = result.data.nodes.map((item, idx) => {
      const mod = scoreModality(item.text);
      const sectionHeading = item.sectionHeading || chapter.title;
      return {
        id: `node-ch${chapter.orderIndex + 1}-${item.kind}-${idx + 1}-${stableNodeHash(
          `${chapter.chapterId}:${item.kind}:${item.text.slice(0, 64)}`,
        )}`,
        chapterId: chapter.chapterId,
        chapterTitle: chapter.title,
        chapterOrder: chapter.orderIndex,
        sessionId: chapter.sessionId,
        kind: item.kind,
        text: item.text,
        modality: mod.modality,
        modalityTriggers: mod.triggers,
        sectionHeading,
        charOffset: locateNodeOffset(chapter.markdown, item.text, sectionHeading),
      };
    });

    return { nodes: mapped, usedLlm: true };
  } catch (err) {
    if (isAbortError(err)) throw err;
    return {
      nodes: extractChapterNodesDeterministic(chapter, MAX_NODES_PER_CHAPTER),
      usedLlm: false,
    };
  }
}

async function linkNodesWithLlm(
  nodes: ArgumentNode[],
  modelId: string,
  signal: AbortSignal | undefined,
  deps?: CoherenceEngineDependencies,
): Promise<Array<Omit<ArgumentEdge, 'id'> & { id?: string }> | null> {
  if (nodes.length < 2) return [];
  const callLlm = deps?.callStructuredLlm ?? callStructuredJsonWithReliability;

  const catalog = nodes.map((n) => ({
    id: n.id,
    chapter: `Ch.${n.chapterOrder + 1} ${n.chapterTitle}`,
    kind: n.kind,
    modality: n.modality,
    text: n.text.slice(0, 260),
  }));

  const systemInstruction = [
    'You are a scholarly argument coherence linker.',
    'Given argument nodes extracted across chapters of a manuscript, link ONLY genuinely corresponding nodes:',
    '- aim -> method with relation "addressed_by"',
    '- method -> result with relation "yields"',
    '- result -> conclusion with relation "supports", "contradicts", or "inflates" (use "inflates" when a tentative/hedged result is escalated into a definitive/strong conclusion).',
    'Do NOT fabricate links for orphan aims or unsupported conclusions. If an aim has no matching method or a conclusion has no matching result, leave it unlinked.',
  ].join(' ');

  const prompt = [
    'Argument nodes JSON:',
    JSON.stringify(catalog),
    'Return strict JSON: { "edges": [{ "fromId": "...", "toId": "...", "relation": "addressed_by"|"yields"|"supports"|"contradicts"|"inflates", "confidence": 0.0-1.0, "rationale": "..." }] }.',
  ].join('\n');

  try {
    const result = await callLlm({
      model: modelId,
      thinkingLevel: 'low',
      systemInstruction,
      contents: prompt,
      schema: LlmGraphLinksSchema,
      stageLabel: 'coherence_graph_links',
      temperature: 0.1,
      signal,
    });
    return result.data.edges;
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
}

function defaultLoadChapterMarkdown(sessionId: string): string {
  const session = getCouncilSession(sessionId);
  if (!session) return '';
  return session.report?.markdown ?? '';
}

export function computeProjectChaptersHash(
  chapters: ReadonlyArray<{ chapterId: string; orderIndex: number; contentHash: string }>,
): string {
  return computeStableHash(
    chapters.map((ch) => ({
      id: ch.chapterId,
      order: ch.orderIndex,
      hash: ch.contentHash,
    })),
  );
}

/**
 * End-to-end hybrid Multi-Chapter Argument Coherence Engine:
 *  1. Loads ordered project chapters and computes SHA-256 content hashes.
 *  2. Deterministic zero-LLM pass: sample-size drift (with attrition guard) + cross-chapter term drift.
 *  3. Per-chapter argument node extraction cached in L1/L2 SQLite via `featureRuntime.getOrCompute`
 *     keyed by `chapter.contentHash` — editing Chapter 4 re-extracts ONLY Chapter 4!
 *  4. Cross-chapter graph linking & deterministic structural checks (orphan aims, unsupported
 *     conclusions, claim inflation), persisted to `project_coherence_runs`.
 */
export async function analyzeProjectCoherence(
  params: AnalyzeProjectCoherenceParams,
  onProgress?: (event: CoherenceProgressEvent) => void,
  deps?: CoherenceEngineDependencies,
): Promise<CoherenceRunRecord> {
  const startedAt = performance.now();
  const signal = params.signal;
  throwIfAborted(signal);

  const runtime = deps?.runtime ?? featureRuntime;
  const loadProject = deps?.loadProject ?? getProjectWithChapters;
  const loadMarkdown = deps?.loadChapterMarkdown ?? defaultLoadChapterMarkdown;

  onProgress?.({
    stage: 'loading',
    percent: 5,
    message: 'Loading project chapters and verifying content hashes…',
  });

  const project = loadProject(params.projectId);
  if (!project) {
    throw new Error(`Project "${params.projectId}" not found.`);
  }

  const orderedChapters = [...project.chapters].sort((a, b) => a.orderIndex - b.orderIndex);
  if (orderedChapters.length === 0) {
    throw new Error('Project has no chapters to analyze. Add at least one chapter first.');
  }

  const chapterInputs: Array<CoherenceChapterInput & { contentHash: string; wordCount: number }> =
    orderedChapters.map((ch) => {
      const markdown = loadMarkdown(ch.sessionId) ?? '';
      const contentHash = computeContentSha256(markdown);
      const wordCount = countTextWords(markdown);

      // Keep project_chapters.content_hash in sync when using live projectsDb
      if (!deps?.loadProject && (contentHash !== ch.contentHash || wordCount !== ch.wordCount)) {
        try {
          updateProjectChapter(project.id, ch.id, { contentHash, wordCount });
        } catch {
          // Non-fatal if chapter was modified concurrently
        }
      }

      return {
        chapterId: ch.id,
        sessionId: ch.sessionId,
        title: ch.title,
        orderIndex: ch.orderIndex,
        markdown,
        contentHash,
        wordCount,
      };
    });

  throwIfAborted(signal);

  const chaptersHash = computeProjectChaptersHash(chapterInputs);
  const { modelId, canUseLlm } = resolveModelAndProviderReady(
    params.modelId,
    params.offlineOnly,
    deps,
  );
  const extractionMode = deps?.extractChapterNodes
    ? 'custom'
    : canUseLlm
      ? 'llm'
      : 'deterministic';

  // Pass 1: Deterministic O(N) zero-LLM checks
  onProgress?.({
    stage: 'deterministic',
    percent: 18,
    message: `Scanning ${chapterInputs.length} chapters for sample-size and terminology drift…`,
  });

  const sampleDriftIssues = detectSampleSizeDrift(chapterInputs);
  const termDriftIssues = detectTermDriftAcrossChapters(chapterInputs);

  throwIfAborted(signal);

  // Pass 2: Per-chapter node extraction cached by chapter.contentHash
  onProgress?.({
    stage: 'extracting_chapters',
    percent: 25,
    totalChapters: chapterInputs.length,
    message: `Extracting aims, methods, results & conclusions across ${chapterInputs.length} chapters…`,
  });

  let completedChapters = 0;
  let cachedChapters = 0;
  let llmChapters = 0;
  let deterministicChapters = 0;

  const perChapterResults = await mapWithConcurrency(
    chapterInputs,
    CHAPTER_EXTRACTION_CONCURRENCY,
    signal,
    async (chapter) => {
      throwIfAborted(signal);

      const cached = await runtime.getOrCompute<ChapterExtractionResult>(
        {
          feature: 'coherence-chapter-nodes',
          contentHash: chapter.contentHash,
          version: COHERENCE_ENGINE_VERSION,
          modelId: extractionMode === 'deterministic' ? 'deterministic-v1' : modelId,
          extraKeyParts: [chapter.chapterId, chapter.title, extractionMode],
          bypassCache: params.bypassCache,
          signal,
          timeoutMs: 45_000,
        },
        async (budgetCtx) => {
          const innerSignal = budgetCtx.signal;
          throwIfAborted(innerSignal);
          if (deps?.extractChapterNodes) {
            return deps.extractChapterNodes(chapter, {
              modelId,
              canUseLlm,
              signal: innerSignal,
            });
          }
          if (canUseLlm) {
            return extractChapterNodesWithLlm(chapter, modelId, innerSignal, deps);
          }
          return {
            nodes: extractChapterNodesDeterministic(chapter, MAX_NODES_PER_CHAPTER),
            usedLlm: false,
          };
        },
      );

      // Re-normalize chapterOrder & title in case chapters were reordered without text edits
      const normalizedNodes = cached.value.nodes.map((n) => ({
        ...n,
        chapterId: chapter.chapterId,
        chapterTitle: chapter.title,
        chapterOrder: chapter.orderIndex,
        sessionId: chapter.sessionId,
      }));

      const wasCached = cached.source !== 'compute';
      completedChapters += 1;
      if (wasCached) {
        cachedChapters += 1;
      } else if (cached.value.usedLlm) {
        llmChapters += 1;
      } else {
        deterministicChapters += 1;
      }

      const percent = Math.min(
        74,
        25 + Math.round((completedChapters / Math.max(1, chapterInputs.length)) * 48),
      );
      onProgress?.({
        stage: 'extracting_chapters',
        percent,
        chapterIndex: completedChapters,
        totalChapters: chapterInputs.length,
        chapterTitle: chapter.title,
        cached: wasCached,
        message: wasCached
          ? `Reused cached argument nodes for "${chapter.title}" (${completedChapters}/${chapterInputs.length})`
          : `Extracted ${normalizedNodes.length} argument nodes from "${chapter.title}" (${completedChapters}/${chapterInputs.length})`,
      });

      const summary: CoherenceChapterSummary = {
        chapterId: chapter.chapterId,
        sessionId: chapter.sessionId,
        title: chapter.title,
        orderIndex: chapter.orderIndex,
        wordCount: chapter.wordCount,
        contentHash: chapter.contentHash,
        cached: wasCached,
        nodeCount: normalizedNodes.length,
      };

      return { nodes: normalizedNodes, summary };
    },
  );

  throwIfAborted(signal);

  const allNodes: ArgumentNode[] = perChapterResults.flatMap((r) => r.nodes);
  const chapterSummaries: CoherenceChapterSummary[] = perChapterResults.map((r) => r.summary);

  // Pass 3: Cross-chapter graph linking & structural coherence checks
  onProgress?.({
    stage: 'linking_graph',
    percent: 80,
    message: 'Linking aims, methods, results, and conclusions across chapters…',
  });

  const linkingMode = deps?.linkArgumentNodes
    ? 'custom'
    : canUseLlm
      ? 'llm'
      : 'deterministic';

  const linkCached = await runtime.getOrCompute<{
    edges: ArgumentEdge[];
    issues: CoherenceIssue[];
  }>(
    {
      feature: 'coherence-graph-link',
      contentHash: chaptersHash,
      version: COHERENCE_ENGINE_VERSION,
      modelId: linkingMode === 'deterministic' ? 'deterministic-v1' : modelId,
      extraKeyParts: [
        linkingMode,
        computeStableHash(allNodes.map((n) => ({ id: n.id, kind: n.kind, mod: n.modality }))),
      ],
      bypassCache: params.bypassCache,
      signal,
      timeoutMs: 45_000,
    },
    async (budgetCtx) => {
      const innerSignal = budgetCtx.signal;
      throwIfAborted(innerSignal);
      let proposedEdges: Array<Omit<ArgumentEdge, 'id'> & { id?: string }> | null = null;
      if (deps?.linkArgumentNodes) {
        proposedEdges = await deps.linkArgumentNodes(allNodes, {
          modelId,
          canUseLlm,
          signal: innerSignal,
        });
      } else if (canUseLlm && allNodes.length >= 2) {
        proposedEdges = await linkNodesWithLlm(allNodes, modelId, innerSignal, deps);
      }
      return linkNodesAndDetectStructuralIssues(allNodes, proposedEdges ?? undefined);
    },
  );

  throwIfAborted(signal);

  // Combine structural + deterministic drift issues and preserve user-resolved/ignored state
  const previousRun = getLatestCoherenceRunByProject(project.id);
  const previousStatusById = new Map<
    string,
    { status: CoherenceIssue['status']; resolvedNote?: string; updatedAt?: number }
  >();
  if (previousRun) {
    for (const prevIssue of previousRun.issues) {
      if (prevIssue.status !== 'open') {
        previousStatusById.set(prevIssue.id, {
          status: prevIssue.status,
          resolvedNote: prevIssue.resolvedNote,
          updatedAt: prevIssue.updatedAt,
        });
      }
    }
  }

  const severityOrder: Record<CoherenceIssue['severity'], number> = {
    high: 0,
    medium: 1,
    low: 2,
  };

  const mergedIssues: CoherenceIssue[] = [
    ...linkCached.value.issues,
    ...sampleDriftIssues,
    ...termDriftIssues,
  ]
    .map((issue) => {
      const prev = previousStatusById.get(issue.id);
      return prev
        ? {
            ...issue,
            status: prev.status,
            resolvedNote: prev.resolvedNote,
            updatedAt: prev.updatedAt,
          }
        : issue;
    })
    .sort((a, b) => {
      const sevDiff = severityOrder[a.severity] - severityOrder[b.severity];
      if (sevDiff !== 0) return sevDiff;
      return a.kind.localeCompare(b.kind);
    });

  onProgress?.({
    stage: 'saving',
    percent: 94,
    message: 'Saving argument coherence graph and issue ledger…',
  });

  const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
  const runRecord: CoherenceRunRecord = {
    id: createCoherenceRunId(),
    projectId: project.id,
    chaptersHash,
    graph: {
      nodes: allNodes,
      edges: linkCached.value.edges,
    },
    issues: mergedIssues,
    chapters: chapterSummaries,
    stats: {
      chaptersAnalyzed: chapterInputs.length,
      cachedChapters,
      llmChapters,
      deterministicChapters,
      durationMs,
      modelId: extractionMode === 'deterministic' ? 'deterministic-v1' : modelId,
      usedLlm: llmChapters > 0,
    },
    createdAt: Date.now(),
  };

  saveCoherenceRun(runRecord);

  onProgress?.({
    stage: 'done',
    percent: 100,
    message: `Analyzed ${chapterInputs.length} chapters (${cachedChapters} cached) — found ${mergedIssues.length} coherence ${mergedIssues.length === 1 ? 'issue' : 'issues'}.`,
    run: runRecord,
  });

  return runRecord;
}
