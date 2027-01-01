import fs from 'node:fs';
import path from 'node:path';

export type StructuredLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  seq: number;
  ts: string;
  level: StructuredLogLevel;
  scope: string;
  message: string;
  runId?: string;
  councilId?: string;
  stage?: string;
  agent?: string;
  meta?: Record<string, unknown>;
}

export interface LogFilterOptions {
  level?: StructuredLogLevel | 'all';
  limit?: number;
  runId?: string;
  councilId?: string;
  stage?: string;
  search?: string;
}

const LEVEL_WEIGHT: Record<StructuredLogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export const MAX_LOG_RING_ENTRIES = 500;
const MAX_STRING_CHARS = 4_000;
const MAX_OBJECT_DEPTH = 4;

const SENSITIVE_KEY_RE =
  /(?:api[-_]?key|authorization|bearer|cookie|set[-_]?cookie|access[-_]?token|refresh[-_]?token|id[-_]?token|client[-_]?secret|private[-_]?key|password|passwd|secret|x[-_]?api[-_]?key|x[-_]?council[-_]?token)/i;

const SECRET_TEXT_PATTERNS: ReadonlyArray<{ re: RegExp; replacement: string }> = [
  // PEM private key blocks
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  // Authorization / Cookie headers
  {
    re: /\b(Authorization|Proxy-Authorization)\s*[:=]\s*Bearer\s+[A-Za-z0-9\-._~+/=]{6,}/gi,
    replacement: '$1: Bearer [REDACTED]',
  },
  {
    re: /\bBearer\s+[A-Za-z0-9\-._~+/=]{12,}/gi,
    replacement: 'Bearer [REDACTED]',
  },
  {
    re: /\b(Cookie|Set-Cookie|x-api-key|x-council-token)\s*[:=]\s*[^\r\n;,]{4,}/gi,
    replacement: '$1: [REDACTED]',
  },
  // Provider-specific key prefixes
  {
    re: /\bsk-(?:proj-|ant-|or-v1-|live-|test-)?[A-Za-z0-9_\-]{12,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    re: /\bAIza[0-9A-Za-z_\-]{16,}\b/g,
    replacement: '[REDACTED_GEMINI_KEY]',
  },
  {
    re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]',
  },
  {
    re: /\bxox[baprs]-[A-Za-z0-9\-]{12,}\b/g,
    replacement: '[REDACTED_SLACK_TOKEN]',
  },
  {
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED_AWS_KEY]',
  },
  {
    re: /\btvly-[A-Za-z0-9_\-]{12,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    re: /\bpplx-[A-Za-z0-9_\-]{12,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    re: /\bfc-[A-Za-z0-9_\-]{16,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    re: /\b(?:gsk_|hf_|r8_|xai-)[A-Za-z0-9_\-]{12,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  // Query string secrets: ?key=..., &token=..., &api_key=...
  {
    re: /([?&](?:key|api[-_]?key|apikey|token|access[-_]?token|auth)=)([^&\s#"']{6,})/gi,
    replacement: '$1[REDACTED]',
  },
  // Key-value query/body secrets: api_key=..., token=..., password=...
  {
    re: /((?:api[-_]?key|access[-_]?token|client[-_]?secret|password|passwd|auth[-_]?token)\s*["']?\s*[:=]\s*["']?)([A-Za-z0-9\-._~+/=]{8,})/gi,
    replacement: '$1[REDACTED]',
  },
];

export function redactSecrets(input: string, maxChars = MAX_STRING_CHARS): string {
  if (!input) return '';
  let out = String(input);
  for (const { re, replacement } of SECRET_TEXT_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, replacement);
  }
  if (maxChars > 0 && out.length > maxChars) {
    return `${out.slice(0, maxChars)}… [truncated ${out.length - maxChars} chars]`;
  }
  return out;
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value, 1_000);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSecrets(value.message, 500),
    };
  }
  if (depth >= MAX_OBJECT_DEPTH) {
    return '[TruncatedDepth]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 40);
    for (const [key, val] of entries) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactValue(val, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function formatLogLine(entry: StructuredLogEntry, format?: string): string {
  const mode = (format ?? process.env.COUNCIL_LOG_FORMAT ?? '').trim().toLowerCase();
  if (mode === 'json') {
    return JSON.stringify(entry);
  }
  const ctxParts = [
    entry.runId ? `run=${entry.runId}` : '',
    entry.councilId ? `council=${entry.councilId}` : '',
    entry.stage ? `stage=${entry.stage}` : '',
    entry.agent ? `agent=${entry.agent}` : '',
  ].filter(Boolean);
  const ctxStr = ctxParts.length > 0 ? ` (${ctxParts.join(' ')})` : '';
  return `[${entry.ts}] ${entry.level.toUpperCase()} [${entry.scope}]${ctxStr} ${entry.message}`;
}

export class StructuredLogger {
  private readonly maxEntries: number;
  private readonly ring: StructuredLogEntry[] = [];
  private nextSeq = 1;
  private totalDropped = 0;

  constructor(maxEntries = MAX_LOG_RING_ENTRIES) {
    this.maxEntries = Math.max(10, Math.min(5_000, Math.floor(maxEntries)));
  }

  public log(
    level: StructuredLogLevel,
    scope: string,
    message: string,
    context?: {
      runId?: string;
      councilId?: string;
      stage?: string;
      agent?: string;
      meta?: Record<string, unknown>;
      emitConsole?: boolean;
    },
  ): StructuredLogEntry {
    const entry: StructuredLogEntry = {
      seq: this.nextSeq++,
      ts: new Date().toISOString(),
      level,
      scope: redactSecrets(scope || 'server', 80),
      message: redactSecrets(message, 1_500),
      ...(context?.runId ? { runId: redactSecrets(context.runId, 120) } : {}),
      ...(context?.councilId ? { councilId: redactSecrets(context.councilId, 120) } : {}),
      ...(context?.stage ? { stage: redactSecrets(context.stage, 80) } : {}),
      ...(context?.agent ? { agent: redactSecrets(context.agent, 80) } : {}),
      ...(context?.meta ? { meta: redactValue(context.meta) as Record<string, unknown> } : {}),
    };

    this.ring.push(entry);
    if (this.ring.length > this.maxEntries) {
      this.ring.shift();
      this.totalDropped += 1;
    }

    const shouldEmitJson = (process.env.COUNCIL_LOG_FORMAT ?? '').trim().toLowerCase() === 'json';
    const emitConsole = context?.emitConsole ?? (shouldEmitJson || level === 'error');
    if (emitConsole && process.env.COUNCIL_LOG_SILENT !== '1') {
      const line = formatLogLine(entry);
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
      else console.log(line);
    }

    const logFilePath = process.env.COUNCIL_LOG_FILE?.trim();
    if (logFilePath) {
      this.appendNdjsonFile(logFilePath, entry);
    }

    return entry;
  }

  private appendNdjsonFile(filePath: string, entry: StructuredLogEntry): void {
    try {
      const maxBytes = Number(process.env.COUNCIL_LOG_MAX_BYTES) || 10 * 1024 * 1024;
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      if (fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        if (stat.size >= maxBytes) {
          const rotated = `${filePath}.1`;
          try {
            if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
            fs.renameSync(filePath, rotated);
          } catch {
            // ignore rotation race
          }
        }
      }
      fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Never crash request paths if optional NDJSON file sink is unwritable.
    }
  }

  public debug(
    scope: string,
    message: string,
    context?: Omit<Parameters<StructuredLogger['log']>[3], never>,
  ): StructuredLogEntry {
    return this.log('debug', scope, message, context);
  }

  public info(
    scope: string,
    message: string,
    context?: Omit<Parameters<StructuredLogger['log']>[3], never>,
  ): StructuredLogEntry {
    return this.log('info', scope, message, context);
  }

  public warn(
    scope: string,
    message: string,
    context?: Omit<Parameters<StructuredLogger['log']>[3], never>,
  ): StructuredLogEntry {
    return this.log('warn', scope, message, context);
  }

  public error(
    scope: string,
    message: string,
    context?: Omit<Parameters<StructuredLogger['log']>[3], never>,
  ): StructuredLogEntry {
    return this.log('error', scope, message, context);
  }

  public getRecent(options?: LogFilterOptions): StructuredLogEntry[] {
    const levelFilter = options?.level && options.level !== 'all' ? options.level : undefined;
    const minWeight = levelFilter ? LEVEL_WEIGHT[levelFilter] : 0;
    const limit = Math.max(1, Math.min(this.maxEntries, Math.floor(options?.limit ?? 100)));
    const search = options?.search?.trim().toLowerCase() ?? '';
    const runId = options?.runId?.trim();
    const councilId = options?.councilId?.trim();
    const stage = options?.stage?.trim();

    const matched: StructuredLogEntry[] = [];
    for (let i = this.ring.length - 1; i >= 0; i -= 1) {
      const entry = this.ring[i];
      if (minWeight > 0 && LEVEL_WEIGHT[entry.level] < minWeight) continue;
      if (runId && entry.runId !== runId) continue;
      if (councilId && entry.councilId !== councilId) continue;
      if (stage && entry.stage !== stage) continue;
      if (search) {
        const hay = `${entry.scope} ${entry.message} ${entry.runId ?? ''} ${entry.councilId ?? ''} ${entry.stage ?? ''} ${entry.agent ?? ''}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }
      matched.push(entry);
      if (matched.length >= limit) break;
    }
    return matched;
  }

  public getStats(): {
    bufferedCount: number;
    maxEntries: number;
    totalDropped: number;
    nextSeq: number;
    format: 'json' | 'text';
  } {
    return {
      bufferedCount: this.ring.length,
      maxEntries: this.maxEntries,
      totalDropped: this.totalDropped,
      nextSeq: this.nextSeq,
      format: (process.env.COUNCIL_LOG_FORMAT ?? '').trim().toLowerCase() === 'json' ? 'json' : 'text',
    };
  }

  public clear(): void {
    this.ring.length = 0;
    this.totalDropped = 0;
  }
}

export const structuredLogger = new StructuredLogger(MAX_LOG_RING_ENTRIES);
