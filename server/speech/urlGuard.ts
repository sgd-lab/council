import {
  AirGapViolationError,
  isAirGapEnabled,
  isAllowedLocalTarget,
  isLoopbackHost,
} from '../airGapGuard';
import { assertSafeResolvedUrl, type DnsLookupAllFn } from '../ssrfGuard';
import { CloudSpeechError, type SpeechProviderId } from './types';

export interface OutboundSpeechUrlOptions {
  readonly provider: SpeechProviderId;
  readonly lookupImpl?: DnsLookupAllFn;
  /** Strictly false in production; only tests using a loopback mock server may set true. */
  readonly allowLoopbackForTests?: boolean;
}

/**
 * Validates every outbound cloud STT / post-processing HTTP or WebSocket URL against
 * Council's air-gap mode and DNS-rebinding SSRF guard.
 */
export async function assertSafeSpeechOutboundUrl(
  rawUrl: string,
  options: OutboundSpeechUrlOptions,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new CloudSpeechError({
      provider: options.provider,
      code: 'ssrf_blocked',
      message: `Blocked invalid outbound speech URL for ${options.provider}.`,
      retryable: false,
    });
  }

  const isHttp = parsed.protocol === 'https:' || parsed.protocol === 'http:';
  const isWs = parsed.protocol === 'wss:' || parsed.protocol === 'ws:';
  if (!isHttp && !isWs) {
    throw new CloudSpeechError({
      provider: options.provider,
      code: 'ssrf_blocked',
      message: `Blocked disallowed URL scheme "${parsed.protocol}" for ${options.provider}.`,
      retryable: false,
    });
  }

  if (parsed.username || parsed.password) {
    throw new CloudSpeechError({
      provider: options.provider,
      code: 'ssrf_blocked',
      message: `Blocked credential-bearing URL for ${options.provider}.`,
      retryable: false,
    });
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const httpEquivalent = isWs
    ? `${parsed.protocol === 'wss:' ? 'https:' : 'http:'}//${parsed.host}${parsed.pathname}${parsed.search}`
    : parsed.toString();

  // Enforce air-gap guard FIRST (matches Council privacy contract).
  if (isAirGapEnabled()) {
    const portNum = parsed.port ? Number(parsed.port) : undefined;
    const effectiveProtocol =
      parsed.protocol === 'wss:'
        ? 'https:'
        : parsed.protocol === 'ws:'
          ? 'http:'
          : parsed.protocol;
    const isAllowedLocal =
      (options.allowLoopbackForTests && isLoopbackHost(host)) ||
      isAllowedLocalTarget(host, portNum, effectiveProtocol);
    if (!isAllowedLocal) {
      throw new CloudSpeechError({
        provider: options.provider,
        code: 'air_gap_blocked',
        message: new AirGapViolationError('fetch', host, httpEquivalent).message,
        retryable: false,
      });
    }
  }

  if (options.allowLoopbackForTests && isLoopbackHost(host)) {
    return parsed;
  }

  try {
    await assertSafeResolvedUrl(httpEquivalent, {
      requirePublicDomain: true,
      lookupImpl: options.lookupImpl,
    });
  } catch (err) {
    throw new CloudSpeechError({
      provider: options.provider,
      code: 'ssrf_blocked',
      message: err instanceof Error ? err.message : `Blocked unsafe outbound speech URL for ${options.provider}.`,
      retryable: false,
      cause: err,
    });
  }

  return parsed;
}
