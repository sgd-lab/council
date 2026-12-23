export type McpRateLimitScope = 'client' | 'tool' | 'concurrency';

export class McpRateLimitError extends Error {
  public readonly code: 'ERR_MCP_RATE_LIMITED' | 'ERR_MCP_CONCURRENCY_LIMIT';
  public readonly httpStatus = 429;
  public readonly retryAfterMs: number;
  public readonly scope: McpRateLimitScope;

  constructor(
    message: string,
    params: {
      code: 'ERR_MCP_RATE_LIMITED' | 'ERR_MCP_CONCURRENCY_LIMIT';
      retryAfterMs: number;
      scope: McpRateLimitScope;
    },
  ) {
    super(message);
    this.name = 'McpRateLimitError';
    this.code = params.code;
    this.retryAfterMs = Math.max(100, Math.ceil(params.retryAfterMs));
    this.scope = params.scope;
  }
}

export interface McpRateLimiterOptions {
  maxRpm?: number;
  maxConcurrency?: number;
  toolMaxRpm?: Record<string, number>;
  windowMs?: number;
  maxTrackedClients?: number;
  now?: () => number;
}

export interface McpRateLimitLease {
  release: () => void;
}

export interface McpRateLimiterStats {
  maxRpm: number;
  maxConcurrency: number;
  windowMs: number;
  activeCalls: number;
  trackedClients: number;
  totalAllowed: number;
  totalRejected: number;
  toolMaxRpm: Record<string, number>;
}

export const DEFAULT_MCP_MAX_RPM = 60;
export const DEFAULT_MCP_MAX_CONCURRENCY = 8;
export const DEFAULT_MCP_RESEARCH_MAX_RPM = 6;

function parsePositiveIntEnv(raw: string | undefined, fallback: number, min = 1, max = 10_000): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(max, parsed);
}

export function resolveMcpRateLimitConfigFromEnv(env: NodeJS.ProcessEnv = process.env): {
  maxRpm: number;
  maxConcurrency: number;
  toolMaxRpm: Record<string, number>;
} {
  const maxRpm = parsePositiveIntEnv(env.COUNCIL_MCP_MAX_RPM, DEFAULT_MCP_MAX_RPM, 1, 10_000);
  const maxConcurrency = parsePositiveIntEnv(
    env.COUNCIL_MCP_MAX_CONCURRENCY,
    DEFAULT_MCP_MAX_CONCURRENCY,
    1,
    256,
  );
  const researchRpm = parsePositiveIntEnv(
    env.COUNCIL_MCP_RESEARCH_MAX_RPM,
    Math.min(maxRpm, DEFAULT_MCP_RESEARCH_MAX_RPM),
    1,
    maxRpm,
  );
  return {
    maxRpm,
    maxConcurrency,
    toolMaxRpm: {
      council_run_research: researchRpm,
    },
  };
}

export class McpRateLimiter {
  public readonly maxRpm: number;
  public readonly maxConcurrency: number;
  public readonly windowMs: number;
  private readonly toolMaxRpm: Record<string, number>;
  private readonly maxTrackedClients: number;
  private readonly now: () => number;

  private readonly clientHits = new Map<string, number[]>();
  private readonly toolHits = new Map<string, number[]>();
  private activeCalls = 0;
  private totalAllowed = 0;
  private totalRejected = 0;

  constructor(options: McpRateLimiterOptions = {}) {
    const envDefaults = resolveMcpRateLimitConfigFromEnv();
    this.maxRpm = Math.max(1, Math.floor(options.maxRpm ?? envDefaults.maxRpm));
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? envDefaults.maxConcurrency));
    this.windowMs = Math.max(1_000, Math.floor(options.windowMs ?? 60_000));
    this.toolMaxRpm = {
      ...envDefaults.toolMaxRpm,
      ...(options.toolMaxRpm ?? {}),
    };
    this.maxTrackedClients = Math.max(16, Math.floor(options.maxTrackedClients ?? 512));
    this.now = options.now ?? (() => Date.now());
  }

  public acquire(clientId: string, toolName?: string): McpRateLimitLease {
    const nowMs = this.now();
    const safeClient = (clientId || 'default').slice(0, 128);

    if (this.activeCalls >= this.maxConcurrency) {
      this.totalRejected += 1;
      throw new McpRateLimitError(
        `MCP concurrency limit reached (${this.maxConcurrency} in-flight calls). Retry shortly.`,
        {
          code: 'ERR_MCP_CONCURRENCY_LIMIT',
          retryAfterMs: 1_000,
          scope: 'concurrency',
        },
      );
    }

    const clientTimestamps = this.pruneWindow(this.clientHits, safeClient, nowMs);
    if (clientTimestamps.length >= this.maxRpm) {
      const oldest = clientTimestamps[0] ?? nowMs;
      const retryAfterMs = Math.max(100, this.windowMs - (nowMs - oldest));
      this.totalRejected += 1;
      throw new McpRateLimitError(
        `MCP rate limit exceeded (${this.maxRpm} requests per ${Math.round(this.windowMs / 1000)}s for client "${safeClient}").`,
        {
          code: 'ERR_MCP_RATE_LIMITED',
          retryAfterMs,
          scope: 'client',
        },
      );
    }

    let toolKey: string | null = null;
    let toolTimestamps: number[] | null = null;
    if (toolName) {
      const perToolLimit = this.toolMaxRpm[toolName];
      if (typeof perToolLimit === 'number' && Number.isFinite(perToolLimit) && perToolLimit > 0) {
        toolKey = `${safeClient}::${toolName}`;
        toolTimestamps = this.pruneWindow(this.toolHits, toolKey, nowMs);
        if (toolTimestamps.length >= perToolLimit) {
          const oldest = toolTimestamps[0] ?? nowMs;
          const retryAfterMs = Math.max(100, this.windowMs - (nowMs - oldest));
          this.totalRejected += 1;
          throw new McpRateLimitError(
            `MCP tool rate limit exceeded for "${toolName}" (${perToolLimit} calls per ${Math.round(this.windowMs / 1000)}s).`,
            {
              code: 'ERR_MCP_RATE_LIMITED',
              retryAfterMs,
              scope: 'tool',
            },
          );
        }
      }
    }

    this.evictIfNeeded(this.clientHits, safeClient);
    clientTimestamps.push(nowMs);
    this.clientHits.delete(safeClient);
    this.clientHits.set(safeClient, clientTimestamps);

    if (toolKey && toolTimestamps) {
      this.evictIfNeeded(this.toolHits, toolKey);
      toolTimestamps.push(nowMs);
      this.toolHits.delete(toolKey);
      this.toolHits.set(toolKey, toolTimestamps);
    }

    this.activeCalls += 1;
    this.totalAllowed += 1;

    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.activeCalls = Math.max(0, this.activeCalls - 1);
      },
    };
  }

  public getStats(): McpRateLimiterStats {
    return {
      maxRpm: this.maxRpm,
      maxConcurrency: this.maxConcurrency,
      windowMs: this.windowMs,
      activeCalls: this.activeCalls,
      trackedClients: this.clientHits.size,
      totalAllowed: this.totalAllowed,
      totalRejected: this.totalRejected,
      toolMaxRpm: { ...this.toolMaxRpm },
    };
  }

  private pruneWindow(map: Map<string, number[]>, key: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const existing = map.get(key);
    if (!existing || existing.length === 0) return [];
    let firstValid = 0;
    while (firstValid < existing.length && existing[firstValid] <= cutoff) {
      firstValid += 1;
    }
    if (firstValid === 0) return existing;
    const pruned = existing.slice(firstValid);
    if (pruned.length === 0) {
      map.delete(key);
      return [];
    }
    map.set(key, pruned);
    return pruned;
  }

  private evictIfNeeded(map: Map<string, number[]>, incomingKey: string): void {
    if (map.has(incomingKey) || map.size < this.maxTrackedClients) return;
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
}
