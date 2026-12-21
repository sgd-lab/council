export type ActionableErrorCode =
  | 'missing_key'
  | 'ERR_AIR_GAP_VIOLATION'
  | 'ERR_PII_BLOCKED'
  | 'budget_exceeded'
  | 'context_overflow'
  | 'stream_stall'
  | 'circuit_open'
  | 'network'
  | 'unknown';

export type ActionableFixKind =
  | 'open_providers'
  | 'open_privacy'
  | 'switch_ollama'
  | 'raise_cap'
  | 'compact_retry'
  | 'retry';

export interface ActionableErrorDescriptor {
  code: ActionableErrorCode;
  title: string;
  message: string;
  severity: 'error' | 'warn';
  fixLabel?: string;
  fixAction?: ActionableFixKind;
  secondaryFixLabel?: string;
  secondaryFixAction?: ActionableFixKind;
}

function extractRawCodeAndMessage(input: unknown): { rawCode: string; rawMessage: string } {
  if (!input) return { rawCode: '', rawMessage: '' };
  if (typeof input === 'string') return { rawCode: '', rawMessage: input.trim() };
  if (input instanceof Error) {
    const withCode = input as Error & { code?: unknown; errorCode?: unknown };
    const code =
      typeof withCode.code === 'string'
        ? withCode.code
        : typeof withCode.errorCode === 'string'
          ? withCode.errorCode
          : '';
    return { rawCode: code.trim(), rawMessage: input.message.trim() };
  }
  if (typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    const code =
      typeof rec.code === 'string'
        ? rec.code
        : typeof rec.errorCode === 'string'
          ? rec.errorCode
          : '';
    const message =
      typeof rec.message === 'string'
        ? rec.message
        : typeof rec.error === 'string'
          ? rec.error
          : '';
    return { rawCode: code.trim(), rawMessage: message.trim() };
  }
  return { rawCode: '', rawMessage: String(input).trim() };
}

export function mapActionableError(
  input: unknown,
  fallbackMessage = 'An unexpected error occurred.',
): ActionableErrorDescriptor {
  const { rawCode, rawMessage } = extractRawCodeAndMessage(input);
  const msg = rawMessage || fallbackMessage;
  const hay = `${rawCode} ${msg}`.toLowerCase();

  if (
    rawCode === 'ERR_AIR_GAP_VIOLATION' ||
    hay.includes('err_air_gap_violation') ||
    hay.includes('air-gap') ||
    hay.includes('air gap')
  ) {
    return {
      code: 'ERR_AIR_GAP_VIOLATION',
      title: 'Blocked by Air-Gap Mode',
      message: msg,
      severity: 'warn',
      fixLabel: 'Privacy Settings',
      fixAction: 'open_privacy',
      secondaryFixLabel: 'Switch to Ollama',
      secondaryFixAction: 'switch_ollama',
    };
  }

  if (
    rawCode === 'ERR_PII_BLOCKED' ||
    hay.includes('err_pii_blocked') ||
    (hay.includes('pii') && hay.includes('block')) ||
    (hay.includes('secret') && hay.includes('redaction'))
  ) {
    return {
      code: 'ERR_PII_BLOCKED',
      title: 'Sensitive Content Blocked',
      message: msg,
      severity: 'warn',
      fixLabel: 'Privacy Settings',
      fixAction: 'open_privacy',
      secondaryFixLabel: 'Switch to Ollama',
      secondaryFixAction: 'switch_ollama',
    };
  }

  if (
    rawCode === 'missing_key' ||
    hay.includes('missing_key') ||
    hay.includes('no api key') ||
    hay.includes('api key is missing') ||
    hay.includes('api key not configured') ||
    hay.includes('no configured provider') ||
    hay.includes('unauthorized (401)') ||
    hay.includes('invalid api key')
  ) {
    return {
      code: 'missing_key',
      title: 'Provider API Key Required',
      message: msg,
      severity: 'error',
      fixLabel: 'Open Providers',
      fixAction: 'open_providers',
      secondaryFixLabel: 'Switch to Ollama',
      secondaryFixAction: 'switch_ollama',
    };
  }

  if (
    rawCode === 'budget_exceeded' ||
    hay.includes('budget_exceeded') ||
    hay.includes('budget cap') ||
    hay.includes('hard cap') ||
    hay.includes('spend limit')
  ) {
    return {
      code: 'budget_exceeded',
      title: 'Session Budget Cap Reached',
      message: msg,
      severity: 'warn',
      fixLabel: 'Raise Cap',
      fixAction: 'raise_cap',
    };
  }

  if (
    rawCode === 'context_overflow' ||
    hay.includes('context_overflow') ||
    hay.includes('context length') ||
    hay.includes('context window') ||
    hay.includes('maximum context') ||
    hay.includes('token limit exceeded')
  ) {
    return {
      code: 'context_overflow',
      title: 'Context Window Exceeded',
      message: msg,
      severity: 'warn',
      fixLabel: 'Compact & Retry',
      fixAction: 'compact_retry',
    };
  }

  if (
    rawCode === 'stream_stall' ||
    hay.includes('stream_stall') ||
    hay.includes('stream stalled') ||
    hay.includes('stalled before') ||
    hay.includes('idle timeout')
  ) {
    return {
      code: 'stream_stall',
      title: 'Response Stream Stalled',
      message: msg,
      severity: 'warn',
      fixLabel: 'Retry',
      fixAction: 'retry',
      secondaryFixLabel: 'Open Providers',
      secondaryFixAction: 'open_providers',
    };
  }

  if (
    rawCode === 'circuit_open' ||
    hay.includes('circuit_open') ||
    hay.includes('circuit breaker') ||
    hay.includes('circuit is open') ||
    hay.includes('cooldown')
  ) {
    return {
      code: 'circuit_open',
      title: 'Provider Temporarily Paused',
      message: msg,
      severity: 'warn',
      fixLabel: 'Open Providers',
      fixAction: 'open_providers',
      secondaryFixLabel: 'Retry',
      secondaryFixAction: 'retry',
    };
  }

  if (
    rawCode === 'network' ||
    rawCode === 'ECONNREFUSED' ||
    rawCode === 'ENOTFOUND' ||
    rawCode === 'ETIMEDOUT' ||
    hay.includes('failed to fetch') ||
    hay.includes('network error') ||
    hay.includes('econnrefused') ||
    hay.includes('timed out') ||
    hay.includes('unable to connect') ||
    hay.includes('cannot reach')
  ) {
    return {
      code: 'network',
      title: 'Connection Interrupted',
      message: msg,
      severity: 'error',
      fixLabel: 'Retry',
      fixAction: 'retry',
    };
  }

  return {
    code: 'unknown',
    title: 'Action Could Not Complete',
    message: msg,
    severity: 'error',
    fixLabel: 'Retry',
    fixAction: 'retry',
  };
}
