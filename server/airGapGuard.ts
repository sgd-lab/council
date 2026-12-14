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

export type AirGapSource = 'cli' | 'env' | 'runtime' | 'none';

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
}

export interface AirGapConfig {
  enabled: boolean;
  source: Exclude<AirGapSource, 'runtime'>;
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

let origFetch: typeof globalThis.fetch | null = null;
let origHttpRequest: typeof http.request | null = null;
let origHttpGet: typeof http.get | null = null;
let origHttpsRequest: typeof https.request | null = null;
let origHttpsGet: typeof https.get | null = null;
let origNetSocketConnect: typeof net.Socket.prototype.connect | null = null;
let origTlsConnect: typeof tls.connect | null = null;

export function isLoopbackHost(host: string | undefined | null): boolean {
  if (!host || typeof host !== 'string') return false;
  let normalized = host.trim().toLowerCase();
  if (!normalized) return false;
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

function assertAllowedHost(layer: AirGapLayer, host: string, target: string): void {
  if (!airGapEnabled) return;
  if (isLoopbackHost(host)) return;
  throw recordViolation(layer, host, target);
}

function extractHttpTarget(
  args: unknown[],
  defaultProtocol: 'http:' | 'https:',
): { local: boolean; host: string; target: string } {
  const first = args[0];
  const second = args[1];

  let urlHost = '';
  let urlTarget = '';
  let options: Record<string, unknown> | null = null;

  if (typeof first === 'string') {
    urlTarget = first;
    try {
      const parsed = new URL(first);
      urlHost = parsed.hostname;
    } catch {
      urlHost = stripHostPort(first);
    }
    if (second && typeof second === 'object') {
      options = second as Record<string, unknown>;
    }
  } else if (first instanceof URL) {
    urlTarget = first.href;
    urlHost = first.hostname;
    if (second && typeof second === 'object') {
      options = second as Record<string, unknown>;
    }
  } else if (first && typeof first === 'object') {
    options = first as Record<string, unknown>;
  }

  if (options) {
    if (typeof options.socketPath === 'string' && options.socketPath.trim().length > 0) {
      return { local: true, host: 'localhost', target: options.socketPath };
    }
    const optHostname = typeof options.hostname === 'string' ? options.hostname.trim() : '';
    const optHost = typeof options.host === 'string' ? stripHostPort(options.host) : '';
    const resolvedHost = optHostname || optHost || urlHost;
    if (!resolvedHost) {
      return { local: true, host: 'localhost', target: `${defaultProtocol}//localhost` };
    }
    const proto = typeof options.protocol === 'string' ? options.protocol : defaultProtocol;
    const portPart = options.port !== undefined && options.port !== null ? `:${String(options.port)}` : '';
    const pathPart = typeof options.path === 'string' ? options.path : '';
    const target = urlTarget || `${proto}//${resolvedHost}${portPart}${pathPart}`;
    return { local: false, host: resolvedHost, target };
  }

  if (!urlHost) {
    return { local: true, host: 'localhost', target: `${defaultProtocol}//localhost` };
  }
  return { local: false, host: urlHost, target: urlTarget || `${defaultProtocol}//${urlHost}` };
}

function extractNetConnectTarget(args: unknown[]): { local: boolean; host: string; target: string } {
  const normalizedArgs = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  const first = normalizedArgs[0];
  const second = normalizedArgs[1];

  if (typeof first === 'string') {
    if (!DIGITS_ONLY_RE.test(first)) {
      return { local: true, host: 'localhost', target: first };
    }
    const host = typeof second === 'string' && second.trim() ? second.trim() : 'localhost';
    return { local: false, host, target: `${host}:${first}` };
  }

  if (typeof first === 'number') {
    const host = typeof second === 'string' && second.trim() ? second.trim() : 'localhost';
    return { local: false, host, target: `${host}:${first}` };
  }

  if (first && typeof first === 'object') {
    const opts = first as Record<string, unknown>;
    if (typeof opts.path === 'string' && opts.path.trim().length > 0) {
      return { local: true, host: 'localhost', target: opts.path };
    }
    if (opts.fd !== undefined) {
      return { local: true, host: 'localhost', target: `fd:${String(opts.fd)}` };
    }
    const host = typeof opts.host === 'string' && opts.host.trim() ? opts.host.trim() : 'localhost';
    const port = opts.port !== undefined && opts.port !== null ? `:${String(opts.port)}` : '';
    return { local: false, host, target: `${host}${port}` };
  }

  return { local: true, host: 'localhost', target: 'localhost' };
}

function extractTlsConnectTarget(args: unknown[]): { local: boolean; host: string; target: string } {
  const first = args[0];
  const second = args[1];
  const third = args[2];

  if (typeof first === 'string') {
    if (!DIGITS_ONLY_RE.test(first)) {
      return { local: true, host: 'localhost', target: first };
    }
    const host = typeof second === 'string' && second.trim() ? second.trim() : 'localhost';
    return { local: false, host, target: `tls://${host}:${first}` };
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
    return { local: false, host: explicitHost, target: `tls://${explicitHost}:${first}` };
  }

  if (first && typeof first === 'object') {
    const opts = first as Record<string, unknown>;
    if (typeof opts.path === 'string' && opts.path.trim().length > 0) {
      return { local: true, host: 'localhost', target: opts.path };
    }
    const host =
      typeof opts.host === 'string' && opts.host.trim()
        ? opts.host.trim()
        : typeof opts.servername === 'string' && opts.servername.trim()
          ? opts.servername.trim()
          : undefined;
    if (host) {
      const port = opts.port !== undefined && opts.port !== null ? `:${String(opts.port)}` : '';
      return { local: false, host, target: `tls://${host}${port}` };
    }
    if (opts.socket && typeof opts.socket === 'object') {
      const remoteAddr = (opts.socket as { remoteAddress?: unknown }).remoteAddress;
      if (typeof remoteAddr === 'string' && remoteAddr.trim().length > 0) {
        return { local: false, host: remoteAddr.trim(), target: `tls://${remoteAddr.trim()}` };
      }
      return { local: true, host: 'localhost', target: 'tls://socket' };
    }
    return { local: true, host: 'localhost', target: 'tls://localhost' };
  }

  return { local: true, host: 'localhost', target: 'tls://localhost' };
}

function extractFetchTarget(input: RequestInfo | URL): { local: boolean; host: string; target: string } {
  const urlStr =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:' || parsed.protocol === 'file:') {
      return { local: true, host: 'localhost', target: urlStr };
    }
    return { local: false, host: parsed.hostname, target: parsed.href };
  } catch {
    return { local: false, host: urlStr || 'unknown', target: urlStr || 'unknown' };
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
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (airGapEnabled) {
        const check = extractFetchTarget(input);
        if (!check.local) {
          assertAllowedHost('fetch', check.host, check.target);
        }
      }
      return capturedFetch(input, init);
    }) as typeof globalThis.fetch;

    const capturedHttpRequest = origHttpRequest;
    http.request = function airGapHttpRequest(
      ...args: Parameters<typeof http.request>
    ): ReturnType<typeof http.request> {
      if (airGapEnabled) {
        const check = extractHttpTarget(args, 'http:');
        if (!check.local) {
          assertAllowedHost('http.request', check.host, check.target);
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
          assertAllowedHost('http.get', check.host, check.target);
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
          assertAllowedHost('https.request', check.host, check.target);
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
          assertAllowedHost('https.get', check.host, check.target);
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
          assertAllowedHost('net.connect', check.host, check.target);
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
          assertAllowedHost('tls.connect', check.host, check.target);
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
  origFetch = null;
  origHttpRequest = null;
  origHttpGet = null;
  origHttpsRequest = null;
  origHttpsGet = null;
  origNetSocketConnect = null;
  origTlsConnect = null;
}
