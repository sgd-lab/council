import { buildAuthHeaders } from '../../council/apiAuth';
import type { EvidenceExtractionMatrix, PrismaDecision } from '../../council/types';
import type {
  ActiveLearningRankingResult,
  ExtractionJobStatus,
  ExtractionQueueCellRecord,
  Prisma2020Counts,
  Prisma2020State,
  PrismaConflictReport,
  PrismaDeduplicationResult,
  PrismaExclusionReasonCode,
  PrismaStage,
  RiskOfBiasAssessment,
  RiskOfBiasDomainRating,
  RiskOfBiasTemplate,
  RiskOfBiasToolId,
  RiskOfBiasTrafficLightSummary,
} from './matrixTypes';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: buildAuthHeaders({
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function createExtractionJob(
  councilId: string,
  body?: {
    columns?: Array<{ id?: string; label: string; description?: string; isCustom?: boolean }>;
    evidenceIds?: string[];
    model?: string;
    concurrency?: number;
    maxRetries?: number;
    autoStart?: boolean;
  },
): Promise<{ job: ExtractionJobStatus }> {
  return requestJson(`/api/councils/${encodeURIComponent(councilId)}/extraction-jobs`, {
    method: 'POST',
    body: JSON.stringify(body ?? { autoStart: true }),
  });
}

export function listExtractionJobs(councilId: string): Promise<{ jobs: ExtractionJobStatus[] }> {
  return requestJson(`/api/councils/${encodeURIComponent(councilId)}/extraction-jobs`);
}

export function getExtractionJob(
  councilId: string,
  jobId: string,
  options?: { includeCells?: boolean; status?: string },
): Promise<{
  job: ExtractionJobStatus;
  cells?: ExtractionQueueCellRecord[];
  matrix?: EvidenceExtractionMatrix;
}> {
  const params = new URLSearchParams();
  if (options?.includeCells) params.set('includeCells', 'true');
  if (options?.status) params.set('status', options.status);
  const qs = params.toString();
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/extraction-jobs/${encodeURIComponent(jobId)}${qs ? `?${qs}` : ''}`,
  );
}

export function pauseExtractionJob(
  councilId: string,
  jobId: string,
): Promise<{ job: ExtractionJobStatus }> {
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/extraction-jobs/${encodeURIComponent(jobId)}/pause`,
    { method: 'POST' },
  );
}

export function resumeExtractionJob(
  councilId: string,
  jobId: string,
): Promise<{ job: ExtractionJobStatus }> {
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/extraction-jobs/${encodeURIComponent(jobId)}/resume`,
    { method: 'POST' },
  );
}

export function cancelExtractionJob(
  councilId: string,
  jobId: string,
): Promise<{ job: ExtractionJobStatus }> {
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/extraction-jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: 'POST' },
  );
}

export function retryFailedExtractionCells(
  councilId: string,
  jobId: string,
  body?: { evidenceId?: string; columnId?: string; concurrency?: number; model?: string },
): Promise<{ job: ExtractionJobStatus; retriedCount: number }> {
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/extraction-jobs/${encodeURIComponent(jobId)}/retry-failed`,
    {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    },
  );
}

export function runPrismaDeduplicate(councilId: string): Promise<{
  deduplication: PrismaDeduplicationResult;
  counts: Prisma2020Counts;
}> {
  return requestJson(`/api/councils/${encodeURIComponent(councilId)}/prisma/deduplicate`, {
    method: 'POST',
  });
}

export function updatePrismaStageDecision(
  councilId: string,
  body: {
    evidenceId: string;
    stage: PrismaStage;
    decision: PrismaDecision;
    reviewerId?: string;
    exclusionReasonCode?: PrismaExclusionReasonCode;
    reason?: string;
  },
): Promise<{
  state: Prisma2020State;
  counts: Prisma2020Counts;
  conflicts: PrismaConflictReport;
}> {
  return requestJson(`/api/councils/${encodeURIComponent(councilId)}/prisma/stage-decision`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function getPrismaConflicts(
  councilId: string,
  params?: { reviewerA?: string; reviewerB?: string; stage?: PrismaStage },
): Promise<{ conflicts: PrismaConflictReport }> {
  const qs = new URLSearchParams();
  if (params?.reviewerA) qs.set('reviewerA', params.reviewerA);
  if (params?.reviewerB) qs.set('reviewerB', params.reviewerB);
  if (params?.stage) qs.set('stage', params.stage);
  const query = qs.toString();
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/prisma/conflicts${query ? `?${query}` : ''}`,
  );
}

export function getPrisma2020Counts(councilId: string): Promise<{
  counts: Prisma2020Counts;
  deduplication: PrismaDeduplicationResult;
  state: Prisma2020State;
}> {
  return requestJson(`/api/councils/${encodeURIComponent(councilId)}/prisma/counts`);
}

export function rankActiveLearningCandidates(
  councilId: string,
  body?: {
    labels?: Array<{ evidenceId: string; label: 'include' | 'exclude' }>;
    targetRecall?: number;
    consecutiveIrrelevantThreshold?: number;
  },
): Promise<{ ranking: ActiveLearningRankingResult }> {
  return requestJson(`/api/councils/${encodeURIComponent(councilId)}/prisma/active-learning/rank`, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  });
}

export function getRiskOfBiasTemplates(
  councilId: string,
): Promise<{ templates: RiskOfBiasTemplate[] }> {
  return requestJson(`/api/councils/${encodeURIComponent(councilId)}/rob/templates`);
}

export function getRiskOfBiasAssessments(
  councilId: string,
  tool: RiskOfBiasToolId,
): Promise<{
  assessments: RiskOfBiasAssessment[];
  summary: RiskOfBiasTrafficLightSummary;
}> {
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/rob?tool=${encodeURIComponent(tool)}`,
  );
}

export function saveRiskOfBiasAssessment(
  councilId: string,
  evidenceId: string,
  body: {
    tool: RiskOfBiasToolId;
    domains: Record<string, RiskOfBiasDomainRating>;
    notes?: string;
    assessor?: string;
  },
): Promise<{
  assessment: RiskOfBiasAssessment;
  summary: RiskOfBiasTrafficLightSummary;
}> {
  return requestJson(
    `/api/councils/${encodeURIComponent(councilId)}/rob/${encodeURIComponent(evidenceId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(body),
    },
  );
}
