import dns from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import {
  isPrivateOrReservedIp,
  isSafeExternalUrl,
  isValidPublicDomain,
} from '../src/council/protocol';

export type DnsLookupAllFn = (
  hostname: string,
  options: { all: true },
) => Promise<LookupAddress[]>;

export interface SafeUrlValidationOptions {
  requirePublicDomain?: boolean;
  lookupImpl?: DnsLookupAllFn;
}

export async function assertSafeResolvedUrl(
  rawUrl: string,
  options?: SafeUrlValidationOptions,
): Promise<URL> {
  if (!isSafeExternalUrl(rawUrl)) {
    throw new Error('Blocked unsafe or non-public URL.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (options?.requirePublicDomain && !isValidPublicDomain(host)) {
    throw new Error(`Blocked non-public domain host: ${host}`);
  }

  // If host is an IP literal, validate directly without DNS lookup.
  if (host.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Blocked private/reserved IP host: ${host}`);
    }
    return parsed;
  }

  const lookup = options?.lookupImpl ?? ((h, opts) => dns.lookup(h, opts));
  let addresses: LookupAddress[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new Error(`DNS resolution failed for host: ${host}`);
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error(`DNS resolution returned no addresses for host: ${host}`);
  }

  for (const addr of addresses) {
    if (!addr?.address || isPrivateOrReservedIp(addr.address)) {
      throw new Error(`Blocked DNS resolution to private/reserved IP (${addr?.address ?? 'unknown'}) for host: ${host}`);
    }
  }

  return parsed;
}

export interface SafeFetchRedirectOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  requirePublicDomain?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupAllFn;
}

export async function safeFetchWithManualRedirects(
  rawUrl: string,
  options?: SafeFetchRedirectOptions,
): Promise<{ response: Response; finalUrl: string; hops: number }> {
  const maxRedirects = Math.max(0, Math.min(5, options?.maxRedirects ?? 3));
  const timeoutMs = options?.timeoutMs ?? 5000;
  const fetchFn = options?.fetchImpl ?? fetch;

  let currentUrl = rawUrl;
  let currentHeaders: Record<string, string> | undefined = options?.headers
    ? { ...options.headers }
    : undefined;
  let hops = 0;

  for (let attempt = 0; attempt <= maxRedirects; attempt += 1) {
    if (options?.signal?.aborted) {
      throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    await assertSafeResolvedUrl(currentUrl, {
      requirePublicDomain: options?.requirePublicDomain,
      lookupImpl: options?.lookupImpl,
    });
    if (options?.signal?.aborted) {
      throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onParentAbort = () => controller.abort();
    options?.signal?.addEventListener('abort', onParentAbort, { once: true });

    let res: Response;
    try {
      res = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: currentHeaders,
      });
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onParentAbort);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) {
        return { response: res, finalUrl: currentUrl, hops };
      }
      void res.body?.cancel().catch(() => {});
      if (attempt >= maxRedirects) {
        throw new Error(`Exceeded maximum redirect hops (${maxRedirects}).`);
      }
      let nextUrl: string;
      let prevParsed: URL;
      let nextParsed: URL;
      try {
        prevParsed = new URL(currentUrl);
        nextParsed = new URL(loc, currentUrl);
        nextUrl = nextParsed.toString();
      } catch {
        throw new Error('Blocked malformed redirect URL.');
      }
      if (!isSafeExternalUrl(nextUrl)) {
        throw new Error('Blocked redirect to unsafe or non-public URL.');
      }
      if (
        currentHeaders &&
        (nextParsed.origin !== prevParsed.origin ||
          (prevParsed.protocol === 'https:' && nextParsed.protocol === 'http:'))
      ) {
        const sensitive = new Set([
          'authorization',
          'cookie',
          'proxy-authorization',
          'x-api-key',
          'x-goog-api-key',
          'zotero-api-key',
          'x-council-token',
          'private-token',
        ]);
        const filtered: Record<string, string> = {};
        for (const [k, v] of Object.entries(currentHeaders)) {
          if (!sensitive.has(k.toLowerCase())) filtered[k] = v;
        }
        currentHeaders = filtered;
      }
      currentUrl = nextUrl;
      hops += 1;
      continue;
    }

    return { response: res, finalUrl: currentUrl, hops };
  }

  throw new Error(`Exceeded maximum redirect hops (${maxRedirects}).`);
}

export function detectImageMagicBytes(
  buf: Buffer,
  options?: { allowIco?: boolean },
): string | null {
  if (!buf || buf.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: GIF87a or GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // AVIF: ....ftypavif or ....ftypavis
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') {
      return 'image/avif';
    }
  }

  // ICO / CUR: 00 00 01 00 or 00 00 02 00
  if (
    options?.allowIco &&
    buf[0] === 0x00 &&
    buf[1] === 0x00 &&
    (buf[2] === 0x01 || buf[2] === 0x02) &&
    buf[3] === 0x00
  ) {
    return 'image/x-icon';
  }

  return null;
}
