import type {
  ApiKeyProviderId,
  BoardMessage,
  CouncilSession,
  CouncilSummary,
  FinalReportDocument,
  KeyTestResult,
  LlmProviderStatus,
  MemberRole,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderKeySummary,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ReasoningOverrideMode,
  ResearchMode,
  ResearchProviderStatus,
  SearchQueryResult,
  ThinkingLevelOption,
} from './types';

export interface ProvidersSnapshotResponse {
  providers: ResearchProviderStatus[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta;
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
    body: { apiKey?: string; rpmLimit?: number; concurrencyLimit?: number },
  ): Promise<{ key: ProviderKeySummary } & ProvidersSnapshotResponse> {
    return this.request(`/api/keys/${encodeURIComponent(providerId)}`, {
      method: 'PUT',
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
    body?: { focusPrompt?: string },
  ): Promise<{
    roundtable: import('./types').StormRoundtableData;
    session: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/run`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  // --- Knowledge Vault (RAG & Multimodal OCR) ---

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

  // --- Enhanced Council Orchestration Controls ---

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
  ): () => void {
    const es = new EventSource(`${this.base}/api/councils/${encodeURIComponent(councilId)}/stream`);
    const handleState = (evt: Event) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as CouncilSession;
        onState(parsed);
      } catch {}
    };
    es.addEventListener('state', handleState);
    es.onerror = () => {
      onError?.();
    };
    return () => {
      es.removeEventListener('state', handleState);
      es.onerror = null;
      es.close();
    };
  }
}

export const councilClient = new CouncilClient();
