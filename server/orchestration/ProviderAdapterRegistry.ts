import type {
  ProviderAdapter,
} from '../providers/ByokProviderAdapter';
import type {
  ProviderCapabilities,
  ProviderDriverKind,
  ProviderInstanceId,
} from './types';

export interface ProviderAdapterMetadata {
  readonly driver: ProviderDriverKind;
  readonly continuationKey: string;
  readonly enabled: boolean;
  readonly capabilities: ProviderCapabilities;
}

export class ProviderAdapterRegistryLookupError extends Error {
  readonly code = 'ADAPTER_NOT_FOUND';
  readonly instanceId: ProviderInstanceId;

  constructor(instanceId: ProviderInstanceId) {
    super(`No orchestration provider adapter is registered for "${instanceId}".`);
    this.name = 'ProviderAdapterRegistryLookupError';
    this.instanceId = instanceId;
  }
}

export class ProviderAdapterRegistry {
  private readonly adapters = new Map<ProviderInstanceId, ProviderAdapter>();
  private readonly continuationKeys = new Map<ProviderInstanceId, string>();
  private readonly enabledFlags = new Map<ProviderInstanceId, boolean>();

  register(
    adapter: ProviderAdapter,
    options?: { readonly continuationKey?: string; readonly enabled?: boolean },
  ): void {
    this.adapters.set(adapter.instanceId, adapter);
    this.continuationKeys.set(
      adapter.instanceId,
      options?.continuationKey ?? `${adapter.driver}:${adapter.instanceId}`,
    );
    this.enabledFlags.set(adapter.instanceId, options?.enabled ?? true);
  }

  unregister(instanceId: ProviderInstanceId): boolean {
    this.continuationKeys.delete(instanceId);
    this.enabledFlags.delete(instanceId);
    return this.adapters.delete(instanceId);
  }

  setEnabled(instanceId: ProviderInstanceId, enabled: boolean): void {
    if (this.adapters.has(instanceId)) {
      this.enabledFlags.set(instanceId, enabled);
    }
  }

  get(instanceId: ProviderInstanceId): ProviderAdapter {
    const adapter = this.adapters.get(instanceId);
    if (!adapter) {
      throw new ProviderAdapterRegistryLookupError(instanceId);
    }
    return adapter;
  }

  has(instanceId: ProviderInstanceId): boolean {
    return this.adapters.has(instanceId);
  }

  list(): Array<ProviderInstanceId> {
    return Array.from(this.adapters.keys());
  }

  async getMetadata(instanceId: ProviderInstanceId): Promise<ProviderAdapterMetadata> {
    const adapter = this.get(instanceId);
    const capabilities = await adapter.getCapabilities();
    return {
      driver: adapter.driver,
      continuationKey: this.continuationKeys.get(instanceId) ?? `${adapter.driver}:${instanceId}`,
      enabled: this.enabledFlags.get(instanceId) ?? true,
      capabilities,
    };
  }
}
