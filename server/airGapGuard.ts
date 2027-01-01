import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

export type AirGapLayer =
  | 'fetch'
  | 'http.request'
  | 'http.get'
  | 'https.request'
  | 'https.get'
  | 'net.connect'
  | 'tls.connect';

export type AirGapSource = 'cli' | 'env' | 'persisted' | 'runtime' | 'none';

export interface AirGapDisabledFeature {
  id: string;
  label: string;
  description: string;
}

export const AIR_GAP_DISABLED_FEATURES: readonly AirGapDisabledFeature[] = [
  {
    id: 'web_search_mesh',
    label: 'Web Search Mesh',
    description: 'External web search engines (Tavily, Exa, Brave, Perplexity, xAI, TinyFish, Firecrawl) are blocked.',
  },
  {
    id: 'citation_graph_and_alerts',
    label: 'OpenAlex / Crossref Citation Graph & Alerts',
    description: 'Remote citation graph expansion and scheduled research alert checks are paused. Cached graphs remain readable.',
  },
  {
    id: 'unpaywall_zotero_web',
    label: 'Unpaywall / Zotero Web API',
    description: 'Remote open-access lookups and Zotero Web API sync are blocked. Local Zotero SQLite imports remain available.',
  },
  {
    id: 'cloud_llm_providers',
    label: 'Cloud LLM Providers',
    description: 'Gemini, OpenAI, Anthropic, OpenRouter, and unallowlisted remote endpoints are blocked. Loopback & pinned local endpoints remain active.',
  },
  {
    id: 'models_dev_refresh',
    label: 'models.dev Refresh',
    description: 'Startup and manual remote catalog refreshes from models.dev are skipped.',
  },
  {
    id: 'favicon_media_proxy',
    label: 'Favicon / Media Proxy',
    description: 'Remote fetches through /api/favicon and /api/media are blocked.',
  },
];

export const AIR_GAP_BYPASS_CAVEAT =
  'Enforced in-process via fetch/http/https/net/tls guards. Separate native subprocesses, worker threads, or third-party binaries spawned outside Node HTTP/TLS sockets are not intercepted.';

export interface AirGapBlockedAttempt {
  timestamp: string;
  layer: AirGapLayer;
  target: string;
  host: string;
}

export interface AirGapStatus {
  enabled: boolean;
  installed: boolean;
  source: AirGapSource;
  enabledAt: string | null;
  blockedCount: number;
  recentBlocked: AirGapBlockedAttempt[];
  allowedLocalEndpoints: string[];
  disabledFeatures: AirGapDisabledFeature[];
  bypassCaveat: string;
}

export interface AirGapConfig {
  enabled: boolean;
  source: Exclude<AirGapSource, 'runtime' | 'persisted'>;
}

export interface ParsedAllowedLocalEndpoint {
  origin: string;
  scheme: 'http:' | 'https:';
  host: string;
  port: number;
}

export interface AllowedEndpointValidationResult {
  valid: string[];
  invalid: Array<{ value: string; reason: string }>;
}

export interface InstallAirGapGuardOptions {
  enabled?: boolean;
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

export class AirGapViolationError extends Error {
  public readonly code = 'ERR_AIR_GAP_VIOLATION';
  public readonly layer: AirGapLayer;
  public readonly target: string;
  public readonly host: string;

  constructor(layer: AirGapLayer, host: string, target: string) {
    super(`Air-gap mode blocked outbound ${layer} to "${target}" (host "${host}")`);
    this.name = 'AirGapViolationError';
    this.layer = layer;
    this.host = host;
    this.target = target;
  }
}

const MAX_RECENT_BLOCKED = 50;
const IPV4_LOOPBACK_RE = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_MAPPED_HEX_LOOPBACK_RE = /^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/;
const DIGITS_ONLY_RE = /^\d+$/;

let guardInstalled = false;
let airGapEnabled = false;
let airGapSource: AirGapSource = 'none';
let airGapEnabledAt: string | null = null;
let blockedCount = 0;
let recentBlocked: AirGapBlockedAttempt[] = [];
let allowedLocalEndpoints: ParsedAllowedLocalEndpoint[] = [];

let origFetch: typeof globalThis.fetch | null = null;
let origHttpRequest: typeof http.request | null = null;
let origHttpGet: typeof http.get | null = null;
let origHttpsRequest: typeof https.request | null = null;
let origHttpsGet: typeof https.get | null = null;
let origNetSocketConnect: typeof net.Socket.prototype.connect | null = null;
let origTlsConnect: typeof tls.connect | null = null;

function normalizeHostLiteral(host: string | undefined | null): string {
  if (!host || typeof host !== 'string') return '';
  let normalized = host.trim().toLowerCase();
  if (!normalized) return '';
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1);
  }
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }
  if (normalized.endsWith('.')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

function isPinnedPrivateLanIp(host: string): boolean {
  const normalized = normalizeHostLiteral(host);
  if (!normalized) return false;
  // IPv4 RFC1918 only (strictly excludes 0.0.0.0, 169.254.0.0/16 cloud metadata, and public IPs).
  const v4 = parseIpv4Octets(normalized);
  if (v4) {
    const [a, b] = v4;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  // IPv4-mapped IPv6 RFC1918 (::ffff:192.168.1.5)
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    const mappedV4 = parseIpv4Octets(mapped);
    if (mappedV4) {
      const [a, b] = mappedV4;
      if (a === 10) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
    }
    return false;
  }
  // IPv6 Unique Local Address (fc00::/7 => fc** or fd** with full 4-hex first hextet)
  if (net.isIPv6(normalized)) {
    return /^f[cd][0-9a-f]{2}:/i.test(normalized);
  }
  return false;
}

export function validateAllowedLocalEndpoint(
  raw: string,
): { ok: true; endpoint: ParsedAllowedLocalEndpoint } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'Endpoint must be a string URL.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Endpoint cannot be empty.' };
  }
  if (trimmed.includes('*')) {
    return { ok: false, reason: 'Wildcards are not allowed in local endpoint allowlists.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid URL format. Use e.g. http://127.0.0.1:11434 or http://192.168.1.50:11434.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Unsupported protocol "${parsed.protocol}". Only http: and https: are permitted.` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded credentials are not permitted in allowlisted endpoints.' };
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    return { ok: false, reason: 'Specify an origin only (scheme, host, and optional port) without path, query, or hash.' };
  }
  const host = normalizeHostLiteral(parsed.hostname);
  if (!host) {
    return { ok: false, reason: 'Endpoint host is missing.' };
  }
  if (host === '0.0.0.0' || host === '::') {
    return { ok: false, reason: 'Unspecified bind addresses (0.0.0.0 / ::) are not allowed.' };
  }
  const v4 = parseIpv4Octets(host);
  if (v4 && v4[0] === 169 && v4[1] === 254) {
    return { ok: false, reason: 'Link-local metadata addresses (169.254.0.0/16) are blocked.' };
  }
  const isLoop = isLoopbackHost(host);
  const isLanIp = isPinnedPrivateLanIp(host);
  if (!isLoop && !isLanIp) {
    return {
      ok: false,
      reason:
        'Only loopback (localhost, 127.x.x.x, ::1) or pinned RFC1918 / IPv6 ULA IP literals (e.g. 192.168.x.x, 10.x.x.x, 172.16-31.x.x, fc00::/7) are allowed to prevent SSRF and DNS rebinding.',
    };
  }
  const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, reason: `Invalid port "${parsed.port}".` };
  }
  const formattedHost = net.isIPv6(host) ? `[${host}]` : host;
  const origin =
    port === defaultPort
      ? `${parsed.protocol}//${formattedHost}`
      : `${parsed.protocol}//${formattedHost}:${port}`;
  return {
    ok: true,
    endpoint: {
      origin,
      scheme: parsed.protocol,
      host,
      port,
    },
  };
}

export function normalizeAndValidateAllowedLocalEndpoints(
  rawList: readonly string[],
): AllowedEndpointValidationResult {
  const valid: string[] = [];
  const invalid: Array<{ value: string; reason: string }> = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed) continue;
    const res = validateAllowedLocalEndpoint(trimmed);
    if (!res.ok) {
      invalid.push({ value: trimmed, reason: res.reason });
      continue;
    }
    if (!seen.has(res.endpoint.origin)) {
      seen.add(res.endpoint.origin);
      valid.push(res.endpoint.origin);
    }
  }
  return { valid, invalid };
}

export function setAllowedLocalEndpoints(rawList: readonly string[]): string[] {
  const { valid, invalid } = normalizeAndValidateAllowedLocalEndpoints(rawList);
  if (invalid.length > 0) {
    throw new Error(
      `Invalid allowed local endpoint "${invalid[0].value}": ${invalid[0].reason}`,
    );
  }
  allowedLocalEndpoints = valid
    .map((entry) => validateAllowedLocalEndpoint(entry))
    .filter((r): r is { ok: true; endpoint: ParsedAllowedLocalEndpoint } => r.ok)
    .map((r) => r.endpoint);
  return getAllowedLocalEndpoints();
}

export function getAllowedLocalEndpoints(): string[] {
  return allowedLocalEndpoints.map((e) => e.origin);
}

export function isAllowedLocalTarget(
  host: string | undefined | null,
  port?: number | null,
  protocol?: string | null,
): boolean {
  if (isLoopbackHost(host)) return true;
  if (allowedLocalEndpoints.length === 0) return false;
  const normalizedHost = normalizeHostLiteral(host);
  if (!normalizedHost) return false;
  const normalizedProto = protocol ? protocol.trim().toLowerCase() : '';
  const effectivePort =
    typeof port === 'number' && Number.isInteger(port) && port > 0
      ? port
      : normalizedProto === 'https:'
        ? 443
        : normalizedProto === 'http:'
          ? 80
          : null;
  if (effectivePort === null) return false;
  return allowedLocalEndpoints.some((entry) => {
    if (entry.host !== normalizedHost) return false;
    if (entry.port !== effectivePort) return false;
    if (normalizedProto && entry.scheme !== normalizedProto) return false;
    return true;
  });
}

export function isLoopbackHost(host: string | undefined | null): boolean {
  const normalized = normalizeHostLiteral(host);
  if (!normalized) return false;
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return true;
  }
  if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') {
    return true;
  }
  if (IPV4_LOOPBACK_RE.test(normalized)) {
    return true;
  }
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    if (IPV4_LOOPBACK_RE.test(mapped) || IPV6_MAPPED_HEX_LOOPBACK_RE.test(mapped)) {
      return true;
    }
  }
  return false;
}

export function parseAirGapConfig(
  argv: string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): AirGapConfig {
  const cliEnabled = argv.some(
    (arg) =>
      arg === '--air-gap' ||
      arg === '--airgap' ||
      arg === '--air-gap=1' ||
      arg === '--air-gap=true',
  );
  if (cliEnabled) {
    return { enabled: true, source: 'cli' };
  }
  const rawEnv = (env.COUNCIL_AIR_GAP ?? '').trim().toLowerCase();
  if (rawEnv === '1' || rawEnv === 'true' || rawEnv === 'yes' || rawEnv === 'on') {
    return { enabled: true, source: 'env' };
  }
  return { enabled: false, source: 'none' };
}

function stripHostPort(rawHost: string): string {
  const trimmed = rawHost.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx !== -1) {
      return trimmed.slice(1, closeIdx);
    }
    return trimmed;
  }
  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon !== -1 && firstColon === lastColon) {
    return trimmed.slice(0, firstColon);
  }
  return trimmed;
}

function recordViolation(layer: AirGapLayer, host: string, target: string): AirGapViolationError {
  blockedCount += 1;
  recentBlocked.push({
    timestamp: new Date().toISOString(),
    layer,
    target,
    host,
  });
  if (recentBlocked.length > MAX_RECENT_BLOCKED) {
    recentBlocked = recentBlocked.slice(recentBlocked.length - MAX_RECENT_BLOCKED);
  }
  return new AirGapViolationError(layer, host, target);
}

function parsePortValue(raw: unknown, defaultProtocol?: string): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && raw <= 65535) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number(raw.trim());
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) return parsed;
  }
  if (defaultProtocol === 'https:') return 443;
  if (defaultProtocol === 'http:') return 80;
  return null;
}

function assertAllowedHost(
  layer: AirGapLayer,
  host: string,
  target: string,
  port?: number | null,
  protocol?: string | null,
): void {
  if (!airGapEnabled) return;
  if (isAllowedLocalTarget(host, port, protocol)) return;
  throw recordViolation(layer, host, target);
}

function extractHttpTarget(
  args: unknown[],
  defaultProtocol: 'http:' | 'https:',
): { local: boolean; host: string; target: string; port: number | null; protocol: 'http:' | 'https:' } {
  const first = args[0];
  const second = args[1];

  let urlHost = '';
  let urlTarget = '';
  let urlPort: number | null = null;
  let urlProtocol: 'http:' | 'https:' = defaultProtocol;
  let options: Record<string, unknown> | null = null;

  if (typeof first === 'string') {
    urlTarget = first;
    try {
      const parsed = new URL(first);
      urlHost = parsed.hostname;
      urlProtocol = parsed.protocol === 'https:' ? 'https:' : 'http:';
      urlPort = parsePortValue(parsed.port, parsed.protocol);
    } catch {
      urlHost = stripHostPort(first);
      urlPort = parsePortValue(undefined, defaultProtocol);
    }
    if (second && typeof second === 'object') {
      options = second as Record<string, unknown>;
    }
  } else if (first instanceof URL) {
    urlTarget = first.href;
    urlHost = first.hostname;
    urlProtocol = first.protocol === 'https:' ? 'https:' : 'http:';
    urlPort = parsePortValue(first.port, first.protocol);
    if (second && typeof second === 'object') {
      options = second as Record<string, unknown>;
    }
  } else if (first && typeof first === 'object') {
    options = first as Record<string, unknown>;
  }

  if (options) {
    if (typeof options.socketPath === 'string' && options.socketPath.trim().length > 0) {
      return { local: true, host: 'localhost', target: options.socketPath, port: null, protocol: defaultProtocol };
    }
    const optHostname = typeof options.hostname === 'string' ? options.hostname.trim() : '';
    const optHostRaw = typeof options.host === 'string' ? options.host.trim() : '';
    const optHost = optHostRaw ? stripHostPort(optHostRaw) : '';
    const resolvedHost = optHostname || optHost || urlHost;
    if (!resolvedHost) {
      return { local: true, host: 'localhost', target: `${defaultProtocol}//localhost`, port: null, protocol: defaultProtocol };
    }
    const proto = (typeof options.protocol === 'string' ? options.protocol.toLowerCase() : urlProtocol) === 'https:'
      ? 'https:'
      : 'http:';
    let hostHeaderPort: string | undefined;
    if (optHostRaw && !optHostRaw.startsWith('[') && optHostRaw.includes(':') && optHostRaw.indexOf(':') === optHostRaw.lastIndexOf(':')) {
      hostHeaderPort = optHostRaw.slice(optHostRaw.lastIndexOf(':') + 1);
    } else if (optHostRaw.startsWith('[')) {
      const closeIdx = optHostRaw.indexOf(']:');
      if (closeIdx !== -1) hostHeaderPort = optHostRaw.slice(closeIdx + 2);
    }
    const resolvedPort = parsePortValue(options.port ?? hostHeaderPort ?? urlPort, proto);
    const portPart = options.port !== undefined && options.port !== null ? `:${String(options.port)}` : '';
    const pathPart = typeof options.path === 'string' ? options.path : '';
    const target = urlTarget || `${proto}//${resolvedHost}${portPart}${pathPart}`;
    return { local: false, host: resolvedHost, target, port: resolvedPort, protocol: proto };
  }

  if (!urlHost) {
    return { local: true, host: 'localhost', target: `${defaultProtocol}//localhost`, port: null, protocol: defaultProtocol };
  }
  return {
    local: false,
    host: urlHost,
    target: urlTarget || `${urlProtocol}//${urlHost}`,
    port: urlPort ?? parsePortValue(undefined, urlProtocol),
    protocol: urlProtocol,
  };
}

function extractNetConnectTarget(args: unknown[]): { local: boolean; host: string; target: string; port: number | null } {
  const normalizedArgs = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  const first = normalizedArgs[0];
  const second = normalizedArgs[1];

  if (typeof first === 'string') {
    if (!DIGITS_ONLY_RE.test(first)) {
      return { local: true, host: 'localhost', target: first, port: null };
    }
    const host = typeof second === 'string' && second.trim() ? second.trim() : 'localhost';
    return { local: false, host, target: `${host}:${first}`, port: parsePortValue(first) };
  }

  if (typeof first === 'number') {
    const host = typeof second === 'string' && second.trim() ? second.trim() : 'localhost';
    return { local: false, host, target: `${host}:${first}`, port: parsePortValue(first) };
  }

  if (first && typeof first === 'object') {
    const opts = first as Record<string, unknown>;
    if (typeof opts.path === 'string' && opts.path.trim().length > 0) {
      return { local: true, host: 'localhost', target: opts.path, port: null };
    }
    if (opts.fd !== undefined) {
      return { local: true, host: 'localhost', target: `fd:${String(opts.fd)}`, port: null };
    }
    const host = typeof opts.host === 'string' && opts.host.trim() ? opts.host.trim() : 'localhost';
    const port = opts.port !== undefined && opts.port !== null ? `:${String(opts.port)}` : '';
    return { local: false, host, target: `${host}${port}`, port: parsePortValue(opts.port) };
  }

  return { local: true, host: 'localhost', target: 'localhost', port: null };
}

function extractTlsConnectTarget(args: unknown[]): { local: boolean; host: string; target: string; port: number | null; protocol: 'https:' | null } {
  const first = args[0];
  const second = args[1];
  const third = args[2];

  if (typeof first === 'string') {
    if (!DIGITS_ONLY_RE.test(first)) {
      return { local: true, host: 'localhost', target: first, port: null, protocol: null };
    }
    const host = typeof second === 'string' && second.trim() ? second.trim() : 'localhost';
    return { local: false, host, target: `tls://${host}:${first}`, port: parsePortValue(first), protocol: 'https:' };
  }

  if (typeof first === 'number') {
    const opts =
      second && typeof second === 'object'
        ? (second as Record<string, unknown>)
        : third && typeof third === 'object'
          ? (third as Record<string, unknown>)
          : null;
    const explicitHost =
      typeof second === 'string' && second.trim()
        ? second.trim()
        : typeof opts?.host === 'string' && opts.host.trim()
          ? opts.host.trim()
          : typeof opts?.servername === 'string' && opts.servername.trim()
            ? opts.servername.trim()
            : 'localhost';
    return { local: false, host: explicitHost, target: `tls://${explicitHost}:${first}`, port: parsePortValue(first), protocol: 'https:' };
  }

  if (first && typeof first === 'object') {
    const opts = first as Record<string, unknown>;
    if (typeof opts.path === 'string' && opts.path.trim().length > 0) {
      return { local: true, host: 'localhost', target: opts.path, port: null, protocol: null };
    }
    const host =
      typeof opts.host === 'string' && opts.host.trim()
        ? opts.host.trim()
        : typeof opts.servername === 'string' && opts.servername.trim()
          ? opts.servername.trim()
          : undefined;
    if (host) {
      const port = opts.port !== undefined && opts.port !== null ? `:${String(opts.port)}` : '';
      return { local: false, host, target: `tls://${host}${port}`, port: parsePortValue(opts.port, 'https:'), protocol: 'https:' };
    }
    if (opts.socket && typeof opts.socket === 'object') {
      const remoteAddr = (opts.socket as { remoteAddress?: unknown }).remoteAddress;
      const remotePort = (opts.socket as { remotePort?: unknown }).remotePort;
      if (typeof remoteAddr === 'string' && remoteAddr.trim().length > 0) {
        return { local: false, host: remoteAddr.trim(), target: `tls://${remoteAddr.trim()}`, port: parsePortValue(remotePort, 'https:'), protocol: 'https:' };
      }
      return { local: true, host: 'localhost', target: 'tls://socket', port: null, protocol: null };
    }
    return { local: true, host: 'localhost', target: 'tls://localhost', port: null, protocol: null };
  }

  return { local: true, host: 'localhost', target: 'tls://localhost', port: null, protocol: null };
}

function extractFetchTarget(
  input: RequestInfo | URL,
): { local: boolean; host: string; target: string; port: number | null; protocol: string | null } {
  const urlStr =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:' || parsed.protocol === 'file:') {
      return { local: true, host: 'localhost', target: urlStr, port: null, protocol: parsed.protocol };
    }
    return {
      local: false,
      host: parsed.hostname,
      target: parsed.href,
      port: parsePortValue(parsed.port, parsed.protocol),
      protocol: parsed.protocol.toLowerCase(),
    };
  } catch {
    return { local: false, host: urlStr || 'unknown', target: urlStr || 'unknown', port: null, protocol: null };
  }
}

export function installAirGapGuard(options: InstallAirGapGuardOptions = {}): AirGapStatus {
  const parsedConfig = parseAirGapConfig(options.argv, options.env);

  if (!guardInstalled) {
    origFetch = globalThis.fetch;
    origHttpRequest = http.request;
    origHttpGet = http.get;
    origHttpsRequest = https.request;
    origHttpsGet = https.get;
    origNetSocketConnect = net.Socket.prototype.connect;
    origTlsConnect = tls.connect;

    const capturedFetch = origFetch;
    const MAX_AIRGAP_REDIRECTS = 10;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (!airGapEnabled) {
        return capturedFetch(input, init);
      }
      const initialCheck = extractFetchTarget(input);
      if (!initialCheck.local) {
        assertAllowedHost('fetch', initialCheck.host, initialCheck.target, initialCheck.port, initialCheck.protocol);
      }
      const requestedRedirect = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow');
      if (requestedRedirect !== 'follow') {
        return capturedFetch(input, init);
      }
      let currentInput: RequestInfo | URL = input;
      let currentInit: RequestInit | undefined = { ...init, redirect: 'manual' };
      let bodyClone: Request | null =
        input instanceof Request && input.body !== null && init?.body === undefined
          ? input.clone()
          : null;
      let bufferedRequestBody: ArrayBuffer | undefined;
      try {
        for (let hop = 0; hop <= MAX_AIRGAP_REDIRECTS; hop += 1) {
          const response: Response = await capturedFetch(currentInput, currentInit);
          const isRedirect =
            response.status === 301 ||
            response.status === 302 ||
            response.status === 303 ||
            response.status === 307 ||
            response.status === 308;
          const location = isRedirect ? response.headers.get('location') : null;
          if (!isRedirect || !location) {
            return response;
          }
          if (hop === MAX_AIRGAP_REDIRECTS) {
            void response.body?.cancel().catch(() => {});
            throw new Error(`Air-gap fetch exceeded maximum redirect hops (${MAX_AIRGAP_REDIRECTS}).`);
          }
          const baseHref =
            typeof currentInput === 'string'
              ? currentInput
              : currentInput instanceof URL
                ? currentInput.href
                : currentInput.url;
          let nextUrl: URL;
          try {
            nextUrl = new URL(location, baseHref);
          } catch (err) {
            void response.body?.cancel().catch(() => {});
            throw err;
          }
          const redirectCheck = extractFetchTarget(nextUrl);
          if (!redirectCheck.local) {
            try {
              assertAllowedHost('fetch', redirectCheck.host, redirectCheck.target, redirectCheck.port, redirectCheck.protocol);
            } catch (err) {
              void response.body?.cancel().catch(() => {});
              throw err;
            }
          }
          void response.body?.cancel().catch(() => {});
          const currentMethod = (currentInit?.method ?? (currentInput instanceof Request ? currentInput.method : 'GET')).toUpperCase();
          const switchToGet: boolean = response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === 'POST');
          const nextHeaders = new Headers(
            currentInit?.headers ?? (currentInput instanceof Request ? currentInput.headers : undefined),
          );
          if (switchToGet) {
            nextHeaders.delete('content-length');
            nextHeaders.delete('content-type');
            nextHeaders.delete('transfer-encoding');
            if (bodyClone) {
              void bodyClone.body?.cancel().catch(() => {});
              bodyClone = null;
            }
            bufferedRequestBody = undefined;
          } else if (bufferedRequestBody === undefined && bodyClone) {
            bufferedRequestBody = await bodyClone.arrayBuffer();
            bodyClone = null;
          }
          const prevUrl = new URL(baseHref);
          if (
            nextUrl.origin !== prevUrl.origin ||
            (prevUrl.protocol === 'https:' && nextUrl.protocol === 'http:')
          ) {
            nextHeaders.delete('authorization');
            nextHeaders.delete('proxy-authorization');
            nextHeaders.delete('cookie');
            nextHeaders.delete('x-api-key');
            nextHeaders.delete('x-goog-api-key');
            nextHeaders.delete('zotero-api-key');
            nextHeaders.delete('x-council-token');
            nextHeaders.delete('private-token');
          }
          const preservedSignal: AbortSignal | null | undefined =
            currentInit?.signal ?? (currentInput instanceof Request ? currentInput.signal : undefined);
          const preservedRequestFields: Partial<RequestInit> =
            currentInput instanceof Request
              ? {
                  ...(currentInit?.cache === undefined ? { cache: currentInput.cache } : {}),
                  ...(currentInit?.credentials === undefined ? { credentials: currentInput.credentials } : {}),
                  ...(currentInit?.integrity === undefined ? { integrity: currentInput.integrity } : {}),
                  ...(currentInit?.keepalive === undefined ? { keepalive: currentInput.keepalive } : {}),
                  ...(currentInit?.mode === undefined ? { mode: currentInput.mode } : {}),
                  ...(currentInit?.referrer === undefined ? { referrer: currentInput.referrer } : {}),
                  ...(currentInit?.referrerPolicy === undefined ? { referrerPolicy: currentInput.referrerPolicy } : {}),
                }
              : {};
          currentInput = nextUrl;
          currentInit = {
            ...preservedRequestFields,
            ...currentInit,
            ...(preservedSignal ? { signal: preservedSignal } : {}),
            headers: nextHeaders,
            redirect: 'manual',
            ...(switchToGet
              ? { method: 'GET', body: undefined }
              : {
                  method: currentMethod,
                  ...(bufferedRequestBody !== undefined ? { body: bufferedRequestBody } : {}),
                }),
          };
        }
        throw new Error('Air-gap fetch redirect loop terminated unexpectedly.');
      } finally {
        if (bodyClone) {
          void bodyClone.body?.cancel().catch(() => {});
        }
      }
    }) as typeof globalThis.fetch;

    const capturedHttpRequest = origHttpRequest;
    http.request = function airGapHttpRequest(
      ...args: Parameters<typeof http.request>
    ): ReturnType<typeof http.request> {
      if (airGapEnabled) {
        const check = extractHttpTarget(args, 'http:');
        if (!check.local) {
          assertAllowedHost('http.request', check.host, check.target, check.port, check.protocol);
        }
      }
      return (capturedHttpRequest as (...a: unknown[]) => http.ClientRequest).apply(http, args);
    } as typeof http.request;

    const capturedHttpGet = origHttpGet;
    http.get = function airGapHttpGet(
      ...args: Parameters<typeof http.get>
    ): ReturnType<typeof http.get> {
      if (airGapEnabled) {
        const check = extractHttpTarget(args, 'http:');
        if (!check.local) {
          assertAllowedHost('http.get', check.host, check.target, check.port, check.protocol);
        }
      }
      return (capturedHttpGet as (...a: unknown[]) => http.ClientRequest).apply(http, args);
    } as typeof http.get;

    const capturedHttpsRequest = origHttpsRequest;
    https.request = function airGapHttpsRequest(
      ...args: Parameters<typeof https.request>
    ): ReturnType<typeof https.request> {
      if (airGapEnabled) {
        const check = extractHttpTarget(args, 'https:');
        if (!check.local) {
          assertAllowedHost('https.request', check.host, check.target, check.port, check.protocol);
        }
      }
      return (capturedHttpsRequest as (...a: unknown[]) => http.ClientRequest).apply(https, args);
    } as typeof https.request;

    const capturedHttpsGet = origHttpsGet;
    https.get = function airGapHttpsGet(
      ...args: Parameters<typeof https.get>
    ): ReturnType<typeof https.get> {
      if (airGapEnabled) {
        const check = extractHttpTarget(args, 'https:');
        if (!check.local) {
          assertAllowedHost('https.get', check.host, check.target, check.port, check.protocol);
        }
      }
      return (capturedHttpsGet as (...a: unknown[]) => http.ClientRequest).apply(https, args);
    } as typeof https.get;

    const capturedNetConnect = origNetSocketConnect;
    net.Socket.prototype.connect = function airGapSocketConnect(
      this: net.Socket,
      ...args: unknown[]
    ): net.Socket {
      if (airGapEnabled) {
        const check = extractNetConnectTarget(args);
        if (!check.local) {
          assertAllowedHost('net.connect', check.host, check.target, check.port, null);
        }
      }
      return (capturedNetConnect as (...a: unknown[]) => net.Socket).apply(this, args);
    } as typeof net.Socket.prototype.connect;

    const capturedTlsConnect = origTlsConnect;
    tls.connect = function airGapTlsConnect(
      ...args: Parameters<typeof tls.connect>
    ): ReturnType<typeof tls.connect> {
      if (airGapEnabled) {
        const check = extractTlsConnectTarget(args);
        if (!check.local) {
          assertAllowedHost('tls.connect', check.host, check.target, check.port, check.protocol);
        }
      }
      return (capturedTlsConnect as (...a: unknown[]) => tls.TLSSocket).apply(tls, args);
    } as typeof tls.connect;

    guardInstalled = true;
  }

  if (options.enabled === true) {
    airGapEnabled = true;
    airGapSource = parsedConfig.enabled ? parsedConfig.source : 'runtime';
    airGapEnabledAt = airGapEnabledAt ?? new Date().toISOString();
  } else if (options.enabled === false) {
    airGapEnabled = false;
    airGapSource = 'none';
    airGapEnabledAt = null;
  } else if (parsedConfig.enabled) {
    airGapEnabled = true;
    airGapSource = parsedConfig.source;
    airGapEnabledAt = airGapEnabledAt ?? new Date().toISOString();
  }

  return getAirGapStatus();
}

export function enableAirGapMode(source: AirGapSource = 'runtime'): AirGapStatus {
  if (!guardInstalled) {
    installAirGapGuard({ enabled: true });
  }
  airGapEnabled = true;
  airGapSource = source;
  airGapEnabledAt = new Date().toISOString();
  return getAirGapStatus();
}

export function disableAirGapMode(): AirGapStatus {
  if (airGapEnabled && (airGapSource === 'cli' || airGapSource === 'env')) {
    throw new Error(
      `Cannot disable air-gap mode at runtime while locked by ${airGapSource.toUpperCase()} configuration.`,
    );
  }
  airGapEnabled = false;
  airGapSource = 'none';
  airGapEnabledAt = null;
  return getAirGapStatus();
}

export function isAirGapEnabled(): boolean {
  return airGapEnabled;
}

export function getAirGapStatus(): AirGapStatus {
  return {
    enabled: airGapEnabled,
    installed: guardInstalled,
    source: airGapSource,
    enabledAt: airGapEnabledAt,
    blockedCount,
    recentBlocked: recentBlocked.map((entry) => ({ ...entry })),
    allowedLocalEndpoints: getAllowedLocalEndpoints(),
    disabledFeatures: AIR_GAP_DISABLED_FEATURES.map((f) => ({ ...f })),
    bypassCaveat: AIR_GAP_BYPASS_CAVEAT,
  };
}

export function resetAirGapGuardForTests(): void {
  if (guardInstalled) {
    if (origFetch) globalThis.fetch = origFetch;
    if (origHttpRequest) http.request = origHttpRequest;
    if (origHttpGet) http.get = origHttpGet;
    if (origHttpsRequest) https.request = origHttpsRequest;
    if (origHttpsGet) https.get = origHttpsGet;
    if (origNetSocketConnect) net.Socket.prototype.connect = origNetSocketConnect;
    if (origTlsConnect) tls.connect = origTlsConnect;
  }
  guardInstalled = false;
  airGapEnabled = false;
  airGapSource = 'none';
  airGapEnabledAt = null;
  blockedCount = 0;
  recentBlocked = [];
  allowedLocalEndpoints = [];
  origFetch = null;
  origHttpRequest = null;
  origHttpGet = null;
  origHttpsRequest = null;
  origHttpsGet = null;
  origNetSocketConnect = null;
  origTlsConnect = null;
}
