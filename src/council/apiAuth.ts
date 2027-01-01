/**
 * Shared frontend API authentication token helper.
 *
 * When the Council backend enforces Bearer auth (`COUNCIL_API_TOKEN` or non-loopback `HOST`),
 * API requests send `Authorization: Bearer <token>` and SSE/WebSocket streams append `?token=<token>`.
 * When no token is configured (default loopback mode), all helpers are zero-overhead no-ops.
 */

const TOKEN_STORAGE_KEY = 'council_api_token';

let inMemoryApiToken: string | null = null;
let locationBootstrapped = false;

function readStorage(storage: Storage | undefined, key: string): string {
  try {
    return storage?.getItem(key)?.trim() ?? '';
  } catch {
    return '';
  }
}

function writeStorage(storage: Storage | undefined, key: string, value: string | null): void {
  try {
    if (!storage) return;
    if (value) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch {
    // Storage may be unavailable in private browsing or Node test environments.
  }
}

/**
 * Extracts a one-time `#token=...` or `?token=...` bootstrap token from `window.location`,
 * persists it to `sessionStorage`, and scrubs it from the address bar via `history.replaceState`.
 */
export function bootstrapApiTokenFromLocation(): string {
  if (typeof window === 'undefined' || !window.location) return '';

  try {
    const loc = window.location;
    let found = '';
    let nextHash = loc.hash;
    let nextSearch = loc.search;
    let mutated = false;

    if (loc.hash && loc.hash.length > 1) {
      const hashBody = loc.hash.slice(1);
      const hashParams = new URLSearchParams(hashBody);
      const hashToken = hashParams.get('token')?.trim() ?? '';
      if (hashToken) {
        found = hashToken;
        hashParams.delete('token');
        const remaining = hashParams.toString();
        nextHash = remaining ? `#${remaining}` : '';
        mutated = true;
      }
    }

    if (!found && loc.search) {
      const searchParams = new URLSearchParams(loc.search);
      const queryToken = searchParams.get('token')?.trim() ?? '';
      if (queryToken) {
        found = queryToken;
        searchParams.delete('token');
        const remaining = searchParams.toString();
        nextSearch = remaining ? `?${remaining}` : '';
        mutated = true;
      }
    }

    if (found) {
      inMemoryApiToken = found;
      writeStorage(window.sessionStorage, TOKEN_STORAGE_KEY, found);
      if (mutated && typeof window.history?.replaceState === 'function') {
        const cleanUrl = `${loc.pathname}${nextSearch}${nextHash}`;
        window.history.replaceState(window.history.state, '', cleanUrl);
      }
      return found;
    }
  } catch {
    // Ignore malformed URLs or restricted history APIs.
  }
  return '';
}

export function setCouncilApiToken(
  token: string | null | undefined,
  options?: { persist?: boolean },
): void {
  const cleaned = typeof token === 'string' ? token.trim() : '';
  inMemoryApiToken = cleaned || null;
  if (typeof window !== 'undefined') {
    writeStorage(window.sessionStorage, TOKEN_STORAGE_KEY, cleaned || null);
    if (!cleaned) {
      writeStorage(window.localStorage, TOKEN_STORAGE_KEY, null);
    } else if (options?.persist) {
      writeStorage(window.localStorage, TOKEN_STORAGE_KEY, cleaned);
    }
  }
}

export function getCouncilApiToken(explicitToken?: string | null): string {
  const override = typeof explicitToken === 'string' ? explicitToken.trim() : '';
  if (override) return override;
  if (inMemoryApiToken) return inMemoryApiToken;

  if (typeof window !== 'undefined') {
    if (!locationBootstrapped) {
      locationBootstrapped = true;
      const fromLoc = bootstrapApiTokenFromLocation();
      if (fromLoc) return fromLoc;
    }
    const fromSession = readStorage(window.sessionStorage, TOKEN_STORAGE_KEY);
    if (fromSession) return fromSession;
    const fromLocal = readStorage(window.localStorage, TOKEN_STORAGE_KEY);
    if (fromLocal) return fromLocal;
  }

  try {
    const viteToken = (
      import.meta as unknown as { env?: Record<string, string | undefined> }
    )?.env?.VITE_COUNCIL_API_TOKEN?.trim();
    if (viteToken) return viteToken;
  } catch {
    // Ignore when import.meta.env is unavailable.
  }

  return '';
}

export function buildAuthHeaders(
  existing?: HeadersInit,
  explicitToken?: string | null,
): Record<string, string> {
  const merged: Record<string, string> = {};
  if (existing instanceof Headers) {
    existing.forEach((value, key) => {
      merged[key] = value;
    });
  } else if (Array.isArray(existing)) {
    for (const [key, value] of existing) {
      merged[key] = value;
    }
  } else if (existing && typeof existing === 'object') {
    for (const [key, value] of Object.entries(existing)) {
      if (value !== undefined) merged[key] = String(value);
    }
  }

  const token = getCouncilApiToken(explicitToken);
  if (!token) return merged;

  const hasAuthHeader = Object.keys(merged).some((k) => {
    const lower = k.toLowerCase();
    return lower === 'authorization' || lower === 'x-council-token';
  });
  if (!hasAuthHeader) {
    merged.Authorization = `Bearer ${token}`;
  }
  return merged;
}

export function withAuthFetchInit(
  init?: RequestInit,
  explicitToken?: string | null,
): RequestInit {
  const token = getCouncilApiToken(explicitToken);
  if (!token) return init ?? {};
  return {
    ...(init ?? {}),
    headers: buildAuthHeaders(init?.headers, token),
  };
}

export function appendAuthTokenToUrl(
  url: string,
  explicitToken?: string | null,
): string {
  const token = getCouncilApiToken(explicitToken);
  if (!token) return url;

  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      const parsed = new URL(url, window.location.origin);
      const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
      const isWs = parsed.protocol === 'ws:' || parsed.protocol === 'wss:';
      if (!isHttp && !isWs) return url;
      if (parsed.host !== window.location.host) return url;
    } catch {
      return url;
    }
  } else if (!url.startsWith('/') || url.startsWith('//')) {
    try {
      const parsed = new URL(url);
      const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname.toLowerCase());
      const isAllowedProto =
        parsed.protocol === 'http:' ||
        parsed.protocol === 'https:' ||
        parsed.protocol === 'ws:' ||
        parsed.protocol === 'wss:';
      if (!isLoopback || !isAllowedProto) return url;
    } catch {
      return url;
    }
  }

  const hashIdx = url.indexOf('#');
  const withoutHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hashPart = hashIdx >= 0 ? url.slice(hashIdx) : '';

  const qIdx = withoutHash.indexOf('?');
  const existingQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';
  if (/(?:^|&)token=/.test(existingQuery)) {
    return url;
  }

  const separator = qIdx >= 0 ? (existingQuery.length > 0 ? '&' : '') : '?';
  return `${withoutHash}${separator}token=${encodeURIComponent(token)}${hashPart}`;
}
