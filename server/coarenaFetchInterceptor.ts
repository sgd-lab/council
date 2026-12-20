import { AsyncLocalStorage } from 'node:async_hooks';
import {
  buildFallbackModelCandidates,
  classifyModelError,
  isModelQuarantined,
  matchCatalogModelsByNames,
  quarantineModel,
} from '../src/council/modelResilience';
import type { SessionModelPolicy } from '../src/council/types';
import { getCachedModelCatalog } from './modelCatalog';

const COARENA_COMPLETIONS_URL = 'https://coarena.ai/api/v1/chat/completions';

let installed = false;
let currentModelPolicy: SessionModelPolicy | undefined;
const policyStorage = new AsyncLocalStorage<{ policy?: SessionModelPolicy }>();
const managedRetryBypassStorage = new AsyncLocalStorage<boolean>();

export function runWithoutCoarenaInterceptorRetry<T>(fn: () => T): T {
  return managedRetryBypassStorage.run(true, fn);
}

export function setActiveModelPolicy(policy?: SessionModelPolicy): void {
  currentModelPolicy = policy;
}

export function getActiveModelPolicy(): SessionModelPolicy | undefined {
  const store = policyStorage.getStore();
  if (store) return store.policy;
  return currentModelPolicy;
}

export function runWithModelPolicy<T>(
  policy: SessionModelPolicy | undefined,
  fn: () => T,
): T {
  return policyStorage.run({ policy }, fn);
}

function stripCoarena(id: string): string {
  return id.replace(/^coarena:/i, '');
}

export function createResilientCoarenaFetch(
  baseFetch: typeof fetch,
  getCatalog = () => getCachedModelCatalog().models,
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (
      !urlStr.startsWith(COARENA_COMPLETIONS_URL) ||
      !init?.body ||
      typeof init.body !== 'string'
    ) {
      return baseFetch(input, init);
    }

    let parsedBody: Record<string, unknown>;
    try {
      parsedBody = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      return baseFetch(input, init);
    }

    const requestedRaw = typeof parsedBody.model === 'string' ? parsedBody.model.trim() : '';
    if (!requestedRaw) {
      return baseFetch(input, init);
    }

    const catalog = getCatalog();
    const policy = getActiveModelPolicy();
    const requestedId = requestedRaw.startsWith('coarena:')
      ? requestedRaw
      : `coarena:${requestedRaw}`;

    const queue = buildFallbackModelCandidates({
      primaryModel: requestedId,
      catalog,
      policy: {
        ...(policy ?? {}),
        blockedProviders: Array.from(new Set([...(policy?.blockedProviders ?? []), 'gemini'])),
        preferredProvider: 'coarena',
      },
      geminiConfigured: false,
      coarenaConfigured: true,
      maxCandidates: 6,
    });

    const allowSet =
      policy?.allowedModelIds && policy.allowedModelIds.length > 0
        ? new Set(policy.allowedModelIds)
        : null;
    if (
      !isModelQuarantined(requestedId) &&
      (!allowSet || allowSet.has(requestedId)) &&
      !queue.includes(requestedId)
    ) {
      queue.unshift(requestedId);
    }

    if (queue.length === 0) {
      queue.push(requestedId);
    }

    const tried = new Set<string>();
    let lastResponse: Response | null = null;
    let attempts = 0;
    const MAX_ATTEMPTS = managedRetryBypassStorage.getStore() ? 1 : 5;

    while (queue.length > 0 && attempts < MAX_ATTEMPTS) {
      const candidateId = queue.shift()!;
      if (tried.has(candidateId)) continue;
      tried.add(candidateId);
      attempts += 1;

      const nextBody = JSON.stringify({
        ...parsedBody,
        model: stripCoarena(candidateId),
      });

      const res = await baseFetch(input, {
        ...init,
        body: nextBody,
      });

      if (res.ok) {
        return res;
      }

      lastResponse = res;
      const errText = await res.clone().text().catch(() => '');
      const classified = classifyModelError(
        new Error(`Coarena.ai HTTP ${res.status}${errText ? `: ${errText}` : ''}`),
      );

      if (classified.quarantineMs > 0) {
        quarantineModel(candidateId, classified.reason, classified.quarantineMs, classified.kind);
      }

      if (classified.suggestedFreeModels.length > 0) {
        const matched = matchCatalogModelsByNames(
          classified.suggestedFreeModels,
          catalog,
          'coarena',
        );
        for (const entry of matched.reverse()) {
          if (tried.has(entry.id)) continue;
          if (allowSet && !allowSet.has(entry.id)) continue;
          if (!queue.includes(entry.id)) {
            queue.unshift(entry.id);
          }
        }
      }

      if (!classified.retryable) {
        return res;
      }
    }

    return lastResponse ?? baseFetch(input, init);
  };
}

export function installCoarenaResilientFetch(): void {
  if (installed) return;
  installed = true;
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = createResilientCoarenaFetch(originalFetch);
}
