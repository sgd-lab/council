import { useCallback, useState } from 'react';
import type {
  ApiKeyProviderId,
  KeyTestResult,
  ProviderKeySummary,
} from '../../council/types';
import { councilClient, type ProvidersSnapshotResponse } from '../../council/client';
import type { BannerMessage, OllamaDiscoveryState } from './types';

interface UseProvidersVaultOptions {
  onRefreshCatalog: (force?: boolean) => Promise<void>;
  onSnapshotUpdated?: (snapshot: ProvidersSnapshotResponse) => void;
}

export function useProvidersVault({
  onRefreshCatalog,
  onSnapshotUpdated,
}: UseProvidersVaultOptions) {
  const [expandedKeyId, setExpandedKeyId] = useState<ApiKeyProviderId | null>(null);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [baseUrlDrafts, setBaseUrlDrafts] = useState<Record<string, string>>({});
  const [ollamaDiscovery, setOllamaDiscovery] = useState<OllamaDiscoveryState>({
    loading: false,
    models: [],
  });
  const [keyVisible, setKeyVisible] = useState<Record<string, boolean>>({});
  const [keyBusyId, setKeyBusyId] = useState<string | null>(null);
  const [keyTestingId, setKeyTestingId] = useState<string | null>(null);
  const [keyTestResults, setKeyTestResults] = useState<Record<string, KeyTestResult>>({});
  const [vaultBanner, setVaultBanner] = useState<BannerMessage | null>(null);

  const sanitizeApiKeyDraft = (raw: string): string => {
    let cleaned = raw.trim();
    cleaned = cleaned.replace(/^export\s+[A-Z0-9_]+\s*=\s*/i, '');
    cleaned = cleaned.replace(/^[A-Z0-9_]+_API_KEY\s*=\s*/i, '');
    cleaned = cleaned.replace(/^Bearer\s+/i, '');
    if (
      (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'"))
    ) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    return cleaned;
  };

  const setKeyDraft = useCallback((providerId: ApiKeyProviderId, value: string) => {
    const cleaned = sanitizeApiKeyDraft(value);
    setKeyDrafts((prev) => ({ ...prev, [providerId]: cleaned }));
    setKeyTestResults((prev) => {
      if (!(providerId in prev)) return prev;
      const next = { ...prev };
      delete next[providerId];
      return next;
    });
  }, []);

  const setBaseUrlDraft = useCallback((providerId: ApiKeyProviderId, value: string) => {
    setBaseUrlDrafts((prev) => ({ ...prev, [providerId]: value }));
    setKeyTestResults((prev) => {
      if (!(providerId in prev)) return prev;
      const next = { ...prev };
      delete next[providerId];
      return next;
    });
  }, []);

  const toggleKeyVisible = useCallback((providerId: ApiKeyProviderId) => {
    setKeyVisible((prev) => ({ ...prev, [providerId]: !prev[providerId] }));
  }, []);

  const toggleExpandedKey = useCallback((providerId: ApiKeyProviderId) => {
    setExpandedKeyId((prev) => {
      if (prev === providerId) {
        setKeyVisible((vis) => (vis[providerId] ? { ...vis, [providerId]: false } : vis));
        return null;
      }
      return providerId;
    });
  }, []);

  const isValidHttpUrl = (raw: string): boolean => {
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  const handleSaveKey = useCallback(
    async (providerId: ApiKeyProviderId, entry?: ProviderKeySummary) => {
      const draft = (keyDrafts[providerId] ?? '').trim();
      const baseUrl = (baseUrlDrafts[providerId] ?? entry?.customBaseUrl ?? '').trim();
      const needsKey = entry?.requiresKey !== false;
      if (!draft && needsKey && !baseUrl) {
        setVaultBanner({ kind: 'err', text: 'Paste an API key before saving.' });
        return;
      }
      if (entry?.supportsCustomBaseUrl && baseUrl && !isValidHttpUrl(baseUrl)) {
        setVaultBanner({ kind: 'err', text: 'Custom base URL must start with http:// or https://.' });
        return;
      }
      setVaultBanner(null);
      setKeyBusyId(providerId);
      try {
        const payload: { apiKey?: string; customBaseUrl?: string } = {};
        if (draft) payload.apiKey = draft;
        if (entry?.supportsCustomBaseUrl && baseUrl) payload.customBaseUrl = baseUrl;
        const res = await councilClient.saveProviderKey(providerId, payload);
        onSnapshotUpdated?.(res);
        setKeyDrafts((prev) => ({ ...prev, [providerId]: '' }));
        setVaultBanner({
          kind: 'ok',
          text: `Saved ${res.key.name} configuration (${res.key.maskedKey ?? (baseUrl || 'configured')}). Live catalog refreshed.`,
        });
        setKeyVisible((vis) => (vis[providerId] ? { ...vis, [providerId]: false } : vis));
        setExpandedKeyId(null);
      } catch (err) {
        setVaultBanner({
          kind: 'err',
          text: err instanceof Error ? err.message : 'Unable to save provider configuration.',
        });
      } finally {
        setKeyBusyId(null);
      }
    },
    [baseUrlDrafts, keyDrafts, onSnapshotUpdated],
  );

  const handleDiscoverOllama = useCallback(
    async (baseUrl?: string) => {
      setOllamaDiscovery((prev) => ({ ...prev, loading: true, error: undefined }));
      try {
        const res = await councilClient.getOllamaModels(baseUrl);
        setOllamaDiscovery({
          loading: false,
          reachable: res.reachable,
          models: res.models ?? [],
          error: res.error,
        });
        if (res.reachable) {
          await onRefreshCatalog(true).catch(() => {});
        }
      } catch (err) {
        setOllamaDiscovery({
          loading: false,
          reachable: false,
          models: [],
          error: err instanceof Error ? err.message : 'Unable to reach Ollama daemon.',
        });
      }
    },
    [onRefreshCatalog],
  );

  const handleDeleteKey = useCallback(
    async (providerId: ApiKeyProviderId, providerName: string) => {
      setVaultBanner(null);
      setKeyBusyId(providerId);
      try {
        const res = await councilClient.deleteProviderKey(providerId);
        onSnapshotUpdated?.(res);
        setKeyDrafts((prev) => ({ ...prev, [providerId]: '' }));
        setKeyTestResults((prev) => {
          const next = { ...prev };
          delete next[providerId];
          return next;
        });
        setVaultBanner({
          kind: 'ok',
          text: `Removed ${providerName} vault key. Falling back to environment if configured.`,
        });
      } catch (err) {
        setVaultBanner({
          kind: 'err',
          text: err instanceof Error ? err.message : 'Unable to remove API key.',
        });
      } finally {
        setKeyBusyId(null);
      }
    },
    [onSnapshotUpdated],
  );

  const handleTestKey = useCallback(
    async (providerId: ApiKeyProviderId, entry?: ProviderKeySummary) => {
      setVaultBanner(null);
      setKeyTestingId(providerId);
      try {
        const draft = (keyDrafts[providerId] ?? '').trim();
        const baseUrl = (
          baseUrlDrafts[providerId] ??
          entry?.customBaseUrl ??
          entry?.defaultBaseUrl ??
          ''
        ).trim();
        if (providerId === 'custom' && baseUrl) {
          if (!isValidHttpUrl(baseUrl)) {
            setKeyTestResults((prev) => ({
              ...prev,
              [providerId]: {
                ok: false,
                providerId,
                latencyMs: 0,
                message: 'Base URL must be a valid http:// or https:// URL.',
              },
            }));
            return;
          }
          const res = await councilClient.testCustomProvider({
            baseUrl,
            apiKey: draft || undefined,
          });
          setKeyTestResults((prev) => ({
            ...prev,
            [providerId]: {
              ok: res.ok,
              providerId,
              latencyMs: res.latencyMs,
              message: res.message,
              discoveredModels: res.models?.length,
              sampleModels: res.models?.slice(0, 5),
            },
          }));
        } else {
          const result = await councilClient.testProviderKey(
            providerId,
            draft ? { apiKey: draft } : {},
          );
          setKeyTestResults((prev) => ({ ...prev, [providerId]: result }));
        }
      } catch (err) {
        setKeyTestResults((prev) => ({
          ...prev,
          [providerId]: {
            ok: false,
            providerId,
            latencyMs: 0,
            message: err instanceof Error ? err.message : 'Connection test failed.',
          },
        }));
      } finally {
        setKeyTestingId(null);
      }
    },
    [baseUrlDrafts, keyDrafts],
  );

  const dismissVaultBanner = useCallback(() => {
    setVaultBanner(null);
  }, []);

  return {
    expandedKeyId,
    keyDrafts,
    baseUrlDrafts,
    ollamaDiscovery,
    keyVisible,
    keyBusyId,
    keyTestingId,
    keyTestResults,
    vaultBanner,
    setKeyDraft,
    setBaseUrlDraft,
    toggleKeyVisible,
    toggleExpandedKey,
    handleSaveKey,
    handleDiscoverOllama,
    handleDeleteKey,
    handleTestKey,
    dismissVaultBanner,
  };
}
