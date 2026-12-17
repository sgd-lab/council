import type {
  ApiKeyProviderId,
  BoardMessage,
  CitationCheck,
  CopilotAssistRequest,
  CopilotAssistResult,
  CouncilSession,
  CouncilSummary,
  CslStyleId,
  CustomStormPersona,
  EpistemicTier,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  FinalReportDocument,
  KeyTestResult,
  LibraryCollection,
  LibraryDocumentMetadata,
  LibraryPassage,
  LlmProviderStatus,
  MemberRole,
  ModelCatalogEntry,
  ModelCatalogMeta,
  PdfBbox,
  PrismaDecision,
  PrismaScreeningState,
  ProviderKeySummary,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ReasoningOverrideMode,
  ReportRevisionSnapshot,
  ResearchMode,
  ResearchProviderStatus,
  SearchQueryResult,
  SessionUsageSummary,
  StormBlindSpot,
  StormCritiquePatchProposal,
  StormRoundtableData,
  ThinkingLevelOption,
} from './types';

export type { LibraryCollection, LibraryDocumentMetadata, LibraryPassage, PdfBbox, SessionUsageSummary };

export interface ProvidersSnapshotResponse {
  providers: ResearchProviderStatus[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta;
}

export interface LibraryDocument {
  id: string;
  title: string;
  filename: string;
  mimeType?: string;
  pageCount?: number;
  wordCount?: number;
  chunkCount?: number;
  sizeBytes?: number;
  tags: string[];
  collectionIds: string[];
  linkedCouncilIds: string[];
  doi?: string;
  arxivId?: string;
  pmid?: string;
  sourceUrl?: string;
  authors?: string[] | string;
  venue?: string;
  year?: number | string;
  executiveSummary?: string;
  keyPoints?: string[];
  addedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  hasFile?: boolean;
  kind?: string;
}

export interface LibrarySnapshot {
  documents: LibraryDocument[];
  collections: LibraryCollection[];
  tags: string[];
}

export interface LibraryDocumentDetail extends LibraryDocument {
  pages?: Array<{ pageNumber: number; text: string }>;
  chunks?: Array<{
    id?: string;
    chunkId?: string;
    page?: number;
    pageNumber?: number;
    text: string;
    bbox?: PdfBbox | [number, number, number, number];
    bboxes?: PdfBbox[];
  }>;
}

export interface LibraryImportResult {
  documents: LibraryDocument[];
  errors: Array<{ filename?: string; input?: string; error: string }>;
}

export interface LibraryHit {
  docId: string;
  docTitle?: string;
  page?: number;
  pageNumber?: number;
  bbox?: PdfBbox | [number, number, number, number];
  bboxes?: PdfBbox[];
  text: string;
  score?: number;
}

export interface LibraryAskResult {
  message: import('./ragCore').VaultAskMessage;
}

export interface OllamaModelsResponse {
  models: Array<{
    id: string;
    name?: string;
    sizeBytes?: number;
    family?: string;
    parameterSize?: string;
  }>;
  reachable: boolean;
  error?: string;
  baseUrl?: string;
}

export interface CouncilUsage extends Omit<Partial<SessionUsageSummary>, 'byAgent'> {
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  totalTokens: number;
  costUsd: number;
  totalCostUsd?: number;
  budgetUsd: number | null;
  budgetCapUsd?: number | null;
  byAgent?: Record<string, { tokens?: number; totalTokens?: number; costUsd: number; calls?: number }>;
}

export interface CouncilClientConfig {
  baseUrl?: string;
}

export class CouncilClient {
  private base: string;

  constructor(config: CouncilClientConfig = {}) {
    this.base = config.baseUrl ?? '';
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.base}${path}`, {
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      ...init,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
    }
    return data as T;
  }

  listCouncils(): Promise<{ councils: CouncilSummary[] }> {
    return this.request('/api/councils');
  }

  getCouncil(id: string): Promise<CouncilSession> {
    return this.request(`/api/councils/${encodeURIComponent(id)}`);
  }

  createCouncil(body: {
    title: string;
    researchBrief: string;
    preset?: 'balanced' | 'deep_investigation' | 'rapid_brief';
    providerPolicy?: ProviderRoutingPolicy;
    autoRun?: boolean;
  }): Promise<CouncilSession> {
    return this.request('/api/councils', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteCouncil(id: string): Promise<{ ok: boolean }> {
    return this.request(`/api/councils/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  renameCouncil(id: string, title: string): Promise<{ id: string; title: string }> {
    return this.request(`/api/councils/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  getUsage(id: string): Promise<CouncilUsage> {
    return this.request(`/api/councils/${encodeURIComponent(id)}/usage`);
  }

  setBudget(
    id: string,
    budgetUsd: number | null,
  ): Promise<{ budgetUsd?: number | null; usage?: SessionUsageSummary }> {
    return this.request(`/api/councils/${encodeURIComponent(id)}/budget`, {
      method: 'PUT',
      body: JSON.stringify({ budgetUsd, budgetCapUsd: budgetUsd }),
    });
  }

  getOllamaModels(baseUrl?: string): Promise<OllamaModelsResponse> {
    const q = baseUrl ? `?baseUrl=${encodeURIComponent(baseUrl)}` : '';
    return this.request(`/api/providers/ollama/models${q}`);
  }

  // ── Global library ────────────────────────────────────────────────
  getLibrary(filter?: { collectionId?: string; tag?: string; q?: string }): Promise<LibrarySnapshot> {
    const params = new URLSearchParams();
    if (filter?.collectionId) params.set('collectionId', filter.collectionId);
    if (filter?.tag) params.set('tag', filter.tag);
    if (filter?.q) params.set('q', filter.q);
    const qs = params.toString();
    return this.request(`/api/library/documents${qs ? `?${qs}` : ''}`);
  }

  getLibraryDocument(docId: string): Promise<LibraryDocumentDetail> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}`);
  }

  getLibraryFileUrl(docId: string): string {
    return `${this.base}/api/library/documents/${encodeURIComponent(docId)}/file`;
  }

  async getLibraryRawText(docId: string): Promise<string | null> {
    try {
      const res = await fetch(this.getLibraryFileUrl(docId));
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  }

  async uploadLibraryFiles(
    files: File[],
    opts?: { councilId?: string; collectionId?: string },
  ): Promise<LibraryImportResult> {
    const form = new FormData();
    if (opts?.councilId) form.append('councilId', opts.councilId);
    if (opts?.collectionId) form.append('collectionId', opts.collectionId);
    for (const file of files) form.append('files', file);
    const res = await fetch(`${this.base}/api/library/upload`, { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Upload failed (${res.status})`);
    }
    return data as LibraryImportResult;
  }

  updateLibraryDocument(
    docId: string,
    patch: { title?: string; tags?: string[]; collectionIds?: string[] },
  ): Promise<{ document: LibraryDocument }> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  deleteLibraryDocument(docId: string): Promise<{ ok: boolean }> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}`, {
      method: 'DELETE',
    });
  }

  batchDeleteLibraryDocuments(ids: string[]): Promise<{ ok: boolean; deleted?: number }> {
    return this.request('/api/library/documents/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  }

  linkLibraryDocument(
    docId: string,
    councilId: string,
    linked: boolean,
  ): Promise<{ document: LibraryDocument }> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}/link`, {
      method: 'POST',
      body: JSON.stringify({ councilId, linked }),
    });
  }

  createLibraryCollection(name: string): Promise<{ collection: LibraryCollection }> {
    return this.request('/api/library/collections', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  renameLibraryCollection(id: string, name: string): Promise<{ collection: LibraryCollection }> {
    return this.request(`/api/library/collections/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
  }

  deleteLibraryCollection(id: string): Promise<{ ok: boolean }> {
    return this.request(`/api/library/collections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  searchLibrary(body: {
    query: string;
    topK?: number;
    scopedDocIds?: string[];
    councilId?: string;
  }): Promise<{ query: string; hits: LibraryHit[] }> {
    return this.request('/api/library/search', { method: 'POST', body: JSON.stringify(body) });
  }

  askLibrary(body: {
    question: string;
    scopedDocIds?: string[];
    councilId?: string;
    topK?: number;
  }): Promise<LibraryAskResult> {
    return this.request('/api/library/ask', { method: 'POST', body: JSON.stringify(body) });
  }

  importIdentifiers(body: {
    text: string;
    councilId?: string;
    collectionId?: string;
  }): Promise<LibraryImportResult> {
    return this.request('/api/import/identifiers', { method: 'POST', body: JSON.stringify(body) });
  }

  importReferences(body: {
    content: string;
    format: 'bibtex' | 'ris';
    councilId?: string;
    collectionId?: string;
  }): Promise<LibraryImportResult> {
    return this.request('/api/import/references', { method: 'POST', body: JSON.stringify(body) });
  }

  importZotero(body: {
    mode: 'local' | 'web';
    sqlitePath?: string;
    userId?: string;
    apiKey?: string;
    collectionId?: string;
    councilId?: string;
  }): Promise<LibraryImportResult> {
    return this.request('/api/import/zotero', { method: 'POST', body: JSON.stringify(body) });
  }

  postMessage(
    councilId: string,
    body: { text: string; channel?: string; asAuthor?: string },
  ): Promise<BoardMessage> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  relayFeedback(
    councilId: string,
    body: { feedback: string; isDefault?: boolean },
  ): Promise<{ message: BoardMessage; prefs: string[] }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/feedback`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  spawnPiece(
    councilId: string,
    body: {
      name: string;
      role: MemberRole;
      title?: string;
      brief: string;
      model?: string;
      channels?: string[];
      ownedSections?: string[];
      fork?: string;
      n?: number;
    },
  ): Promise<{ pieces: unknown[] }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/pieces`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  killPiece(councilId: string, name: string): Promise<{ killed: unknown[] }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pieces/${encodeURIComponent(name)}/kill`,
      { method: 'POST' },
    );
  }

  switchPieceModel(councilId: string, name: string, model: string): Promise<{ piece: unknown }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pieces/${encodeURIComponent(name)}/model`,
      { method: 'POST', body: JSON.stringify({ model }) },
    );
  }

  runPieceTurn(councilId: string, name: string): Promise<{ ok: boolean }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pieces/${encodeURIComponent(name)}/run`,
      { method: 'POST' },
    );
  }

  manageChannel(
    councilId: string,
    body: {
      op: 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive';
      channel?: string;
      topic?: string;
      name?: string;
    },
  ): Promise<{ ok: boolean }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/channels`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  runMonitorTick(councilId: string): Promise<{
    decision: { action: string; reason: string; target?: string };
    alertPost?: BoardMessage;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/monitor/tick`, {
      method: 'POST',
    });
  }

  getProviders(refresh = false): Promise<ProvidersSnapshotResponse> {
    return this.request(`/api/providers${refresh ? '?refresh=1' : ''}`);
  }

  saveProviderKey(
    providerId: ApiKeyProviderId,
    body: {
      apiKey?: string;
      baseUrl?: string;
      customBaseUrl?: string;
      rpmLimit?: number;
      concurrencyLimit?: number;
    },
  ): Promise<{ key: ProviderKeySummary } & ProvidersSnapshotResponse> {
    const resolvedBaseUrl = body.baseUrl ?? body.customBaseUrl;
    const path = resolvedBaseUrl
      ? `/api/providers/${encodeURIComponent(providerId)}/config`
      : `/api/keys/${encodeURIComponent(providerId)}`;
    return this.request(path, {
      method: 'PUT',
      body: JSON.stringify({
        ...body,
        ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      }),
    });
  }

  testCustomProvider(body: {
    baseUrl: string;
    apiKey?: string;
    model?: string;
  }): Promise<{ ok: boolean; latencyMs: number; models: string[]; message: string }> {
    return this.request('/api/providers/custom/test', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteProviderKey(
    providerId: ApiKeyProviderId,
  ): Promise<{ ok: boolean } & ProvidersSnapshotResponse> {
    return this.request(`/api/keys/${encodeURIComponent(providerId)}`, {
      method: 'DELETE',
    });
  }

  testProviderKey(
    providerId: ApiKeyProviderId,
    body?: { apiKey?: string },
  ): Promise<KeyTestResult> {
    return this.request(`/api/keys/${encodeURIComponent(providerId)}/test`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  updateModelReasoningOverride(body: {
    modelId: string;
    mode: ReasoningOverrideMode;
    levels?: string[];
  }): Promise<{
    models: ModelCatalogEntry[];
    catalogMeta: ModelCatalogMeta;
  }> {
    return this.request('/api/models/reasoning-override', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  updateProviderLimits(
    providerId: ApiKeyProviderId,
    body: { rpmLimit?: number; concurrencyLimit?: number },
  ): Promise<ProvidersSnapshotResponse> {
    return this.request(`/api/providers/${encodeURIComponent(providerId)}/limits`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  updateVisibleModels(visibleModelIds: string[]): Promise<{
    models: ModelCatalogEntry[];
    catalogMeta: ModelCatalogMeta;
  }> {
    return this.request('/api/models/preferences', {
      method: 'PUT',
      body: JSON.stringify({ visibleModelIds }),
    });
  }

  updateProviderPolicy(
    councilId: string,
    policy: ProviderRoutingPolicy,
  ): Promise<{ providerPolicy: ProviderRoutingPolicy }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/provider-policy`, {
      method: 'PUT',
      body: JSON.stringify(policy),
    });
  }

  testProviderSearch(body: {
    query: string;
    provider: ProviderRoutingMode;
    maxResults?: number;
  }): Promise<SearchQueryResult> {
    return this.request('/api/providers/test', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  startChatResearch(body: {
    prompt: string;
    model?: string;
    thinkingLevel?: ThinkingLevelOption;
    providerMode?: ProviderRoutingMode;
    researchMode?: ResearchMode;
    scopedDocIds?: string[];
  }): Promise<CouncilSession> {
    return this.request('/api/chat/research', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  continueChat(
    councilId: string,
    body: {
      prompt: string;
      model?: string;
      thinkingLevel?: ThinkingLevelOption;
      providerMode?: ProviderRoutingMode;
      researchMode?: ResearchMode;
      scopedDocIds?: string[];
    },
  ): Promise<CouncilSession> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/chat`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  stopChatResearch(councilId: string): Promise<CouncilSession> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/stop`, {
      method: 'POST',
    });
  }

  editChatMessage(
    councilId: string,
    messageId: string,
    body: {
      prompt: string;
      model?: string;
      thinkingLevel?: ThinkingLevelOption;
      providerMode?: ProviderRoutingMode;
      researchMode?: ResearchMode;
      chatMode?: 'auto' | 'chat' | 'edit_report' | 'research';
    },
  ): Promise<CouncilSession> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/chat/${encodeURIComponent(messageId)}/edit`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  retryChatMessage(
    councilId: string,
    messageId: string,
    body?: {
      model?: string;
      thinkingLevel?: ThinkingLevelOption;
      providerMode?: ProviderRoutingMode;
      researchMode?: ResearchMode;
      chatMode?: 'auto' | 'chat' | 'edit_report' | 'research';
    },
  ): Promise<CouncilSession> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/chat/${encodeURIComponent(messageId)}/retry`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    );
  }

  saveReport(
    councilId: string,
    body: { markdown: string; title?: string },
  ): Promise<{ report: FinalReportDocument; title: string }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/report`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  updateModelSettings(
    councilId: string,
    body: { model: string; thinkingLevel: ThinkingLevelOption },
  ): Promise<{ defaultModel: string; defaultThinkingLevel: ThinkingLevelOption }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/settings`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  getExportUrl(councilId: string, format: 'md' | 'bib' | 'tex' | 'csv' = 'md'): string {
    const query = format === 'md' ? '' : `?format=${encodeURIComponent(format)}`;
    return `${this.base}/api/councils/${encodeURIComponent(councilId)}/export${query}`;
  }

  getPublicationExportUrl(
    councilId: string,
    kind: 'docx' | 'typst' | 'tex' | 'md' | 'bib' | 'ris' | 'csl-json' | 'proof-html' | 'proof-json' | 'councilpack',
    style: CslStyleId = 'apa',
  ): string {
    const id = encodeURIComponent(councilId);
    const s = encodeURIComponent(style);
    switch (kind) {
      case 'docx':
        return `${this.base}/api/councils/${id}/export/docx?style=${s}`;
      case 'typst':
        return `${this.base}/api/councils/${id}/export/typst?style=${s}`;
      case 'ris':
        return `${this.base}/api/councils/${id}/export/ris`;
      case 'csl-json':
        return `${this.base}/api/councils/${id}/export/csl-json`;
      case 'proof-html':
        return `${this.base}/api/councils/${id}/export/proof-bundle?format=html&style=${s}`;
      case 'proof-json':
        return `${this.base}/api/councils/${id}/export/proof-bundle?format=json&style=${s}`;
      case 'councilpack':
        return `${this.base}/api/councils/${id}/export/councilpack?download=1`;
      case 'tex':
      case 'md':
      case 'bib':
        return `${this.base}/api/councils/${id}/export/formatted?format=${encodeURIComponent(kind)}&style=${s}`;
    }
  }

  // ── Phase 2: Epistemic Rigor, Matrix/PRISMA, Closed-Loop STORM, Revisions & Copilot ──

  updateEpistemicSettings(
    councilId: string,
    body: { blockTier4Sources: boolean },
  ): Promise<{ session: CouncilSession }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/epistemic-settings`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  enrichEpistemicMetadata(
    councilId: string,
    body?: { checkRetractions?: boolean; classifyStance?: boolean },
  ): Promise<{
    session: CouncilSession;
    enrichedCount: number;
    retractedCount: number;
    tierBreakdown: Record<EpistemicTier, number>;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/epistemic/enrich`, {
      method: 'POST',
      body: JSON.stringify(body ?? { checkRetractions: true, classifyStance: true }),
    });
  }

  runFullNliAudit(
    councilId: string,
    body?: { model?: string },
  ): Promise<{
    session: CouncilSession;
    checks: CitationCheck[];
    summary: {
      total: number;
      verified: number;
      partiallySupported: number;
      contradicted: number;
      unsupported: number;
      unaudited: number;
    };
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/epistemic/audit`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  updateMatrixCell(
    councilId: string,
    body: {
      evidenceId: string;
      columnId: string;
      value: string;
      quote?: string;
      confidence?: ExtractionMatrixCell['confidence'];
      humanVerified?: boolean;
    },
  ): Promise<{ session: CouncilSession; matrix: EvidenceExtractionMatrix }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/cell`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  reextractMatrix(
    councilId: string,
    body: { evidenceId?: string; columnId?: string; model?: string },
  ): Promise<{ session: CouncilSession; matrix: EvidenceExtractionMatrix }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/reextract`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteMatrixColumn(
    councilId: string,
    columnId: string,
  ): Promise<{ session: CouncilSession; matrix: EvidenceExtractionMatrix }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/matrix/columns/${encodeURIComponent(columnId)}`,
      { method: 'DELETE' },
    );
  }

  reorderMatrixColumns(
    councilId: string,
    columnIds: string[],
  ): Promise<{ session: CouncilSession; matrix: EvidenceExtractionMatrix }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/columns/reorder`, {
      method: 'PATCH',
      body: JSON.stringify({ columnIds }),
    });
  }

  runPrismaScreening(
    councilId: string,
    body: { inclusionCriteria: string; exclusionCriteria: string; model?: string },
  ): Promise<{ session: CouncilSession; prismaScreening: PrismaScreeningState }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/prisma/screen`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updatePrismaDecision(
    councilId: string,
    body: { evidenceId: string; decision: PrismaDecision; reason?: string },
  ): Promise<{ session: CouncilSession; prismaScreening: PrismaScreeningState }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/prisma/decision`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  saveStormPersonas(
    councilId: string,
    personas: CustomStormPersona[],
  ): Promise<{ session: CouncilSession; customStormPersonas: CustomStormPersona[] }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/personas`, {
      method: 'PUT',
      body: JSON.stringify({ personas }),
    });
  }

  dispatchStormScout(
    councilId: string,
    body: { blindSpotId: string; query?: string },
  ): Promise<{
    session: CouncilSession;
    blindSpot: StormBlindSpot;
    newEvidenceIds: string[];
    newEvidence: EvidenceRecord[];
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/dispatch-scout`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  proposeStormPatch(
    councilId: string,
    body: {
      personaName: string;
      critiquePoint: string;
      citedEvidenceIds?: string[];
      model?: string;
    },
  ): Promise<{ proposal: StormCritiquePatchProposal }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/propose-patch`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateStormBlindSpotStatus(
    councilId: string,
    blindSpotId: string,
    status: 'open' | 'resolved' | 'dismissed',
  ): Promise<{ session: CouncilSession; blindSpot: StormBlindSpot }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/storm/blind-spots/${encodeURIComponent(blindSpotId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  }

  listRevisions(councilId: string): Promise<{ revisions: ReportRevisionSnapshot[] }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/revisions`);
  }

  createRevisionCheckpoint(
    councilId: string,
    body?: { label?: string; author?: string; summary?: string; markdown?: string },
  ): Promise<{ snapshot: ReportRevisionSnapshot }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/revisions`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  restoreRevision(
    councilId: string,
    revId: string,
  ): Promise<{ session: CouncilSession; snapshot: ReportRevisionSnapshot }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/revisions/${encodeURIComponent(revId)}/restore`,
      { method: 'POST' },
    );
  }

  runCopilotAssist(
    councilId: string,
    body: CopilotAssistRequest,
  ): Promise<{ result: CopilotAssistResult }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/copilot/assist`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  extractMatrix(
    councilId: string,
    columns?: Array<{ id?: string; label: string; description?: string; isCustom?: boolean }>,
  ): Promise<{
    matrix: import('./types').EvidenceExtractionMatrix;
    session: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/extract`, {
      method: 'POST',
      body: JSON.stringify(columns ? { columns } : {}),
    });
  }

  addMatrixColumn(
    councilId: string,
    body: { label: string; description?: string },
  ): Promise<{
    matrix: import('./types').EvidenceExtractionMatrix;
    session: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/column`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  runStormRoundtable(
    councilId: string,
    body?: { focusPrompt?: string; customPersonas?: CustomStormPersona[] },
    options?: { signal?: AbortSignal },
  ): Promise<{
    roundtable: StormRoundtableData;
    session: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/run`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      signal: options?.signal,
    });
  }

  getVault(councilId: string): Promise<import('./ragCore').VaultWorkspaceState> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault`);
  }

  getVaultDocument(
    councilId: string,
    docId: string,
  ): Promise<import('./ragCore').VaultDocumentDetail> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/vault/documents/${encodeURIComponent(docId)}`,
    );
  }

  async uploadVaultFiles(
    councilId: string,
    files: File[],
  ): Promise<{
    documents: import('./ragCore').VaultDocumentDetail[];
    errors: Array<{ filename: string; error: string }>;
    vault: import('./ragCore').VaultWorkspaceState;
  }> {
    const form = new FormData();
    for (const file of files) {
      form.append('files', file);
    }
    const res = await fetch(
      `${this.base}/api/councils/${encodeURIComponent(councilId)}/vault/upload`,
      {
        method: 'POST',
        body: form,
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Upload failed (${res.status})`);
    }
    return data as {
      documents: import('./ragCore').VaultDocumentDetail[];
      errors: Array<{ filename: string; error: string }>;
      vault: import('./ragCore').VaultWorkspaceState;
    };
  }

  pasteVaultDocument(
    councilId: string,
    body: { title: string; content: string; format?: 'markdown' | 'csv' | 'json' | 'text' },
  ): Promise<{
    document: import('./ragCore').VaultDocumentDetail;
    vault: import('./ragCore').VaultWorkspaceState;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault/paste`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteVaultDocument(
    councilId: string,
    docId: string,
  ): Promise<{ ok: boolean; vault: import('./ragCore').VaultWorkspaceState }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/vault/documents/${encodeURIComponent(docId)}`,
      { method: 'DELETE' },
    );
  }

  searchVault(
    councilId: string,
    body: { query: string; topK?: number; scopedDocIds?: string[] },
  ): Promise<{
    query: string;
    usedVectorSearch: boolean;
    totalIndexedChunks: number;
    hits: import('./ragCore').VaultSearchHit[];
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault/search`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  askVault(
    councilId: string,
    body: { question: string; scopedDocIds?: string[]; topK?: number },
  ): Promise<{
    message: import('./ragCore').VaultAskMessage;
    vault: import('./ragCore').VaultWorkspaceState;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault/ask`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  wakeAllPieces(
    councilId: string,
    body?: { directive?: string },
  ): Promise<{ woken: string[]; session: CouncilSession }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/orchestrate/wake-all`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    );
  }

  runCitationAuditPass(councilId: string): Promise<{
    checkedCount: number;
    verifiedCount: number;
    flaggedCount: number;
    session: CouncilSession;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/orchestrate/audit`,
      { method: 'POST' },
    );
  }

  allocateSubAgentModels(
    councilId: string,
    preferredModel?: string,
  ): Promise<{
    plan: import('./subAgentAllocator').SubAgentAllocationPlan;
    session: CouncilSession;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/orchestrate/allocate-models`,
      {
        method: 'POST',
        body: JSON.stringify(preferredModel ? { preferredModel } : {}),
      },
    );
  }

  subscribeStream(
    councilId: string,
    onState: (session: CouncilSession) => void,
    onError?: () => void,
    onOpen?: () => void,
  ): () => void {
    const es = new EventSource(`${this.base}/api/councils/${encodeURIComponent(councilId)}/stream?legacy=1`);
    const handleState = (evt: Event) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as CouncilSession;
        onOpen?.();
        onState(parsed);
      } catch {}
    };
    es.onopen = () => {
      onOpen?.();
    };
    es.addEventListener('state', handleState);
    es.onerror = () => {
      onError?.();
    };
    return () => {
      es.removeEventListener('state', handleState);
      es.onopen = null;
      es.onerror = null;
      es.close();
    };
  }
}

export const councilClient = new CouncilClient();
