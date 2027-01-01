import { isAllowedLocalTarget } from '../airGapGuard';
import { getAppSetting, insertPiiAuditEvent } from '../chatsDb';
import { structuredLogger } from '../structuredLogger';

export type PiiMode = 'off' | 'warn' | 'redact' | 'block';

export type PiiCategory =
  | 'api_key'
  | 'private_key'
  | 'email'
  | 'phone'
  | 'ssn'
  | 'credit_card'
  | 'iban'
  | 'custom';

export interface CustomPiiPattern {
  id: string;
  label: string;
  pattern: string;
  category?: PiiCategory;
  enabled?: boolean;
}

export interface PiiFinding {
  category: PiiCategory;
  ruleId: string;
  label: string;
  placeholder: string;
  count: number;
  sampleMasked: string;
}

export interface PiiScanResult {
  mode: PiiMode;
  hasFindings: boolean;
  findingCount: number;
  categories: Partial<Record<PiiCategory, number>>;
  findings: PiiFinding[];
  redactedText: string;
  previewRedacted: string;
}

export interface PiiGuardSummary {
  action: 'warn' | 'redact' | 'block' | null;
  skippedLocal?: boolean;
  findingCount: number;
  categories: Partial<Record<PiiCategory, number>>;
  findings: PiiFinding[];
  previewRedacted: string;
}

export class PiiBlockedError extends Error {
  public readonly code = 'ERR_PII_BLOCKED';
  public readonly statusCode = 422;
  public readonly categories: Partial<Record<PiiCategory, number>>;
  public readonly findingCount: number;
  public readonly previewRedacted: string;
  public readonly fixHint: string;

  constructor(params: {
    provider: string;
    model: string;
    categories: Partial<Record<PiiCategory, number>>;
    findingCount: number;
    previewRedacted: string;
  }) {
    const summary = Object.entries(params.categories)
      .filter(([, count]) => typeof count === 'number' && count > 0)
      .map(([cat, count]) => `${cat}=${count}`)
      .join(', ');
    super(
      `Pre-egress privacy scanner blocked outbound call to ${params.provider} (${params.model}): ${params.findingCount} finding(s) [${summary || 'sensitive data'}].`,
    );
    this.name = 'PiiBlockedError';
    this.categories = params.categories;
    this.findingCount = params.findingCount;
    this.previewRedacted = params.previewRedacted;
    this.fixHint =
      'Remove sensitive values from the prompt, switch PII Scanner mode to "Redact" or "Warn" in Settings > Privacy & Air-Gap, or route this prompt to a strictly local model (e.g. Ollama / LM Studio).';
  }
}

export const MAX_CUSTOM_PII_PATTERNS = 20;
export const MAX_CUSTOM_PATTERN_LENGTH = 200;

export function parsePiiMode(raw: unknown): PiiMode | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (clean === 'off' || clean === 'warn' || clean === 'redact' || clean === 'block') {
    return clean;
  }
  return null;
}

export function getActivePiiMode(): PiiMode {
  const envOverride = parsePiiMode(process.env.COUNCIL_PII_MODE);
  try {
    const persisted = parsePiiMode(getAppSetting<string>('privacy.piiMode'));
    if (persisted) return persisted;
  } catch {
    // DB unavailable during isolated tests; fall through to env/default.
  }
  return envOverride ?? 'warn';
}

export function getActiveCustomPiiPatterns(): CustomPiiPattern[] {
  try {
    const persisted = getAppSetting<CustomPiiPattern[]>('privacy.customPiiPatterns');
    if (!Array.isArray(persisted)) return [];
    return persisted.filter(
      (item): item is CustomPiiPattern =>
        Boolean(item && typeof item.pattern === 'string' && item.enabled !== false),
    );
  } catch {
    return [];
  }
}

/**
 * Static ReDoS safety check: rejects nested quantifiers, backreferences, and
 * empty-string-matching expressions before compiling user regex patterns.
 */
export function validateCustomPiiPattern(
  pattern: string,
): { ok: true; regex: RegExp } | { ok: false; reason: string } {
  if (typeof pattern !== 'string') {
    return { ok: false, reason: 'Pattern must be a string.' };
  }
  const trimmed = pattern.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Pattern cannot be empty.' };
  }
  if (trimmed.length > MAX_CUSTOM_PATTERN_LENGTH) {
    return { ok: false, reason: `Pattern exceeds max length (${MAX_CUSTOM_PATTERN_LENGTH} chars).` };
  }
  // Reject numeric and named backreferences which can trigger exponential backtracking.
  if (/\\[1-9]|\\k<[^>]+>/.test(trimmed.replace(/\\\\/g, ''))) {
    return { ok: false, reason: 'Backreferences (\\1..\\9, \\k<...>) are disallowed for ReDoS safety.' };
  }
  // Reject nested quantifiers such as (a+)+, (\w*)+, (a|aa)+, ([^x]+){2,}.
  let parenDepth = 0;
  const groupHasQuantifier: boolean[] = [];
  let inCharClass = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === ']') {
      inCharClass = false;
      continue;
    }
    if (inCharClass) continue;
    if (ch === '(') {
      parenDepth += 1;
      groupHasQuantifier[parenDepth] = false;
      continue;
    }
    if (ch === ')') {
      if (parenDepth === 0) {
        return { ok: false, reason: 'Unbalanced closing parenthesis.' };
      }
      const innerQuant = Boolean(groupHasQuantifier[parenDepth]);
      parenDepth -= 1;
      const next = trimmed[i + 1];
      const hasOuterQuant = next === '+' || next === '*' || next === '?' || next === '{';
      if (innerQuant && hasOuterQuant && next !== '?') {
        return { ok: false, reason: 'Nested quantifiers are disallowed to prevent ReDoS.' };
      }
      if (parenDepth > 0 && (innerQuant || hasOuterQuant)) {
        groupHasQuantifier[parenDepth] = true;
      }
      continue;
    }
    if (parenDepth > 0 && (ch === '+' || ch === '*' || ch === '{')) {
      groupHasQuantifier[parenDepth] = true;
    }
    // Inner `?` quantifiers (e.g. `(a?a)+`, `(a?a?)+`) also enable exponential backtracking;
    // ignore `?` immediately after `(` which introduces group syntax (`(?:`, `(?=`, `(?!`, `(?<`).
    if (parenDepth > 0 && ch === '?' && trimmed[i - 1] !== '(') {
      groupHasQuantifier[parenDepth] = true;
    }
    // Reject overlapping alternation inside quantified group heuristic (e.g. (a|a)+)
    if (parenDepth > 0 && ch === '|') {
      groupHasQuantifier[parenDepth] = true;
    }
  }
  if (inCharClass) {
    return { ok: false, reason: 'Unclosed character class.' };
  }
  if (parenDepth !== 0) {
    return { ok: false, reason: 'Unbalanced opening parenthesis.' };
  }
  // Reject adjacent quantifiers like a++ or a** or .*{2,} (outside character classes).
  const withoutEscapesAndClasses = trimmed.replace(/\\./g, 'x').replace(/\[[^\]]*\]/g, 'x');
  if (/[+*?]\s*[+*{]/.test(withoutEscapesAndClasses)) {
    return { ok: false, reason: 'Adjacent quantifiers are disallowed for ReDoS safety.' };
  }
  let compiled: RegExp;
  try {
    compiled = new RegExp(trimmed, 'g');
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Invalid regular expression.',
    };
  }
  if (compiled.test('')) {
    return { ok: false, reason: 'Pattern must not match empty strings.' };
  }
  compiled.lastIndex = 0;
  return { ok: true, regex: compiled };
}

function passesLuhnCheck(rawDigits: string): boolean {
  if (!/^\d{13,19}$/.test(rawDigits)) return false;
  if (/^(\d)\1+$/.test(rawDigits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = rawDigits.length - 1; i >= 0; i -= 1) {
    let digit = rawDigits.charCodeAt(i) - 48;
    if (doubleNext) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

function passesIbanMod97(raw: string): boolean {
  const clean = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(clean)) return false;
  const rearranged = clean.slice(4) + clean.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const val = code - 55;
      remainder = (remainder * 100 + val) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

function maskSample(category: PiiCategory, raw: string): string {
  const trimmed = raw.trim();
  if (category === 'private_key') return '-----BEGIN *** PRIVATE KEY-----';
  if (category === 'api_key') {
    if (trimmed.length <= 8) return '***';
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-2)}`;
  }
  if (category === 'email') {
    const at = trimmed.indexOf('@');
    if (at <= 0) return '***@***';
    const domain = trimmed.slice(at + 1);
    const dot = domain.lastIndexOf('.');
    const tld = dot >= 0 ? domain.slice(dot) : '';
    return `${trimmed[0]}***@***${tld}`;
  }
  if (category === 'credit_card' || category === 'iban' || category === 'ssn' || category === 'phone') {
    const digits = trimmed.replace(/\D+/g, '');
    return digits.length >= 4 ? `***${digits.slice(-2)}` : '***';
  }
  return `[redacted len=${trimmed.length}]`;
}

// Academic & Council tokens that MUST NEVER be altered by PII/secret scanning.
const PROTECTED_ACADEMIC_PATTERNS: RegExp[] = [
  /\[ev-\d+\]/gi,
  /\[cit-\d+\]/gi,
  /\b10\.\d{4,9}\/[^\s\]\),;"']+/gi,
  /\bp\s*[=<>≤≥]\s*0?\.\d+\b/gi,
  /\b\d{4}-\d{2}-\d{2}\b/g,
];

interface BuiltInRule {
  ruleId: string;
  category: PiiCategory;
  label: string;
  regex: RegExp;
  validate?: (match: string) => boolean;
}

const BUILTIN_RULES: readonly BuiltInRule[] = [
  {
    ruleId: 'pem_private_key',
    category: 'private_key',
    label: 'PEM Private Key',
    regex: /-----BEGIN [A-Z0-9 ]{0,48}PRIVATE KEY-----[\s\S]{1,16384}?-----END [A-Z0-9 ]{0,48}PRIVATE KEY-----/g,
  },
  {
    ruleId: 'anthropic_api_key',
    category: 'api_key',
    label: 'Anthropic API Key',
    regex: /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  },
  {
    ruleId: 'openai_api_key',
    category: 'api_key',
    label: 'API Key (sk-)',
    regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    ruleId: 'google_api_key',
    category: 'api_key',
    label: 'Google AI API Key',
    regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  },
  {
    ruleId: 'github_token',
    category: 'api_key',
    label: 'GitHub Token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  },
  {
    ruleId: 'aws_access_key',
    category: 'api_key',
    label: 'AWS Access Key',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    ruleId: 'bearer_token',
    category: 'api_key',
    label: 'Bearer Token',
    regex: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}/gi,
  },
  {
    ruleId: 'iban',
    category: 'iban',
    label: 'IBAN',
    regex: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g,
    validate: passesIbanMod97,
  },
  {
    ruleId: 'ssn',
    category: 'ssn',
    label: 'SSN',
    regex: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g,
  },
  {
    ruleId: 'credit_card',
    category: 'credit_card',
    label: 'Credit Card (Luhn)',
    regex: /(?<!\d)(?:\d[ -]?){13,18}\d(?!\d)/g,
    validate: (match) => passesLuhnCheck(match.replace(/[ -]+/g, '')),
  },
  {
    ruleId: 'email',
    category: 'email',
    label: 'Email Address',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    ruleId: 'phone',
    category: 'phone',
    label: 'Phone Number',
    regex: /(?<![\w/])(?:\+\d{1,3}[\s.-])?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\w/])/g,
    validate: (match) => {
      const digits = match.replace(/\D+/g, '');
      return digits.length >= 10 && digits.length <= 15;
    },
  },
];

interface ScanSessionState {
  placeholderByValue: Map<string, string>;
  counterByCategory: Map<PiiCategory, number>;
  findingsByKey: Map<string, PiiFinding>;
  categories: Partial<Record<PiiCategory, number>>;
  findingCount: number;
}

function createScanSessionState(): ScanSessionState {
  return {
    placeholderByValue: new Map(),
    counterByCategory: new Map(),
    findingsByKey: new Map(),
    categories: {},
    findingCount: 0,
  };
}

function registerMatch(
  state: ScanSessionState,
  category: PiiCategory,
  ruleId: string,
  label: string,
  rawMatch: string,
): string {
  const valueKey = `${category}:${rawMatch}`;
  let placeholder = state.placeholderByValue.get(valueKey);
  if (!placeholder) {
    const nextIdx = (state.counterByCategory.get(category) ?? 0) + 1;
    state.counterByCategory.set(category, nextIdx);
    placeholder = `[REDACTED:${category.toUpperCase()}_${nextIdx}]`;
    state.placeholderByValue.set(valueKey, placeholder);
  }
  state.findingCount += 1;
  state.categories[category] = (state.categories[category] ?? 0) + 1;
  const existing = state.findingsByKey.get(`${ruleId}:${placeholder}`);
  if (existing) {
    existing.count += 1;
  } else {
    state.findingsByKey.set(`${ruleId}:${placeholder}`, {
      category,
      ruleId,
      label,
      placeholder,
      count: 1,
      sampleMasked: maskSample(category, rawMatch),
    });
  }
  return placeholder;
}

function scanSingleString(
  text: string,
  state: ScanSessionState,
  customRules: Array<{ ruleId: string; category: PiiCategory; label: string; regex: RegExp }>,
): string {
  if (!text) return text;
  // Temporarily substitute protected academic tokens so neither built-in nor custom rules mutate them.
  const sentinelPrefix = '\u0000__COUNCIL_PROT_';
  const protectedValues: string[] = [];
  let working = text;
  for (const protRe of PROTECTED_ACADEMIC_PATTERNS) {
    const re = new RegExp(protRe.source, protRe.flags);
    working = working.replace(re, (m) => {
      const idx = protectedValues.length;
      protectedValues.push(m);
      return `${sentinelPrefix}${idx}__\u0000`;
    });
  }

  for (const rule of BUILTIN_RULES) {
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    working = working.replace(re, (match) => {
      if (match.includes(sentinelPrefix)) return match;
      if (rule.validate && !rule.validate(match)) return match;
      return registerMatch(state, rule.category, rule.ruleId, rule.label, match);
    });
  }

  for (const rule of customRules) {
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    working = working.replace(re, (match) => {
      if (!match || match.includes(sentinelPrefix) || match.includes('[REDACTED:')) return match;
      return registerMatch(state, rule.category, rule.ruleId, rule.label, match);
    });
  }

  // Restore protected academic spans verbatim.
  if (protectedValues.length > 0) {
    working = working.replace(/\u0000__COUNCIL_PROT_(\d+)__\u0000/g, (_m, idxStr) => {
      const idx = Number(idxStr);
      return Number.isInteger(idx) && idx >= 0 && idx < protectedValues.length
        ? protectedValues[idx]
        : _m;
    });
  }
  return working;
}

function compileCustomRules(customPatterns: readonly CustomPiiPattern[] | undefined) {
  const compiled: Array<{ ruleId: string; category: PiiCategory; label: string; regex: RegExp }> = [];
  if (!Array.isArray(customPatterns)) return compiled;
  for (const item of customPatterns.slice(0, MAX_CUSTOM_PII_PATTERNS)) {
    if (!item || item.enabled === false || typeof item.pattern !== 'string') continue;
    const check = validateCustomPiiPattern(item.pattern);
    if (!check.ok) continue;
    compiled.push({
      ruleId: item.id || 'custom_pattern',
      category: item.category ?? 'custom',
      label: item.label || item.id || 'Custom Pattern',
      regex: check.regex,
    });
  }
  return compiled;
}

function buildRedactedPreview(redactedTexts: readonly string[]): string {
  for (const text of redactedTexts) {
    const idx = text.indexOf('[REDACTED:');
    if (idx !== -1) {
      const start = Math.max(0, idx - 60);
      const slice = text.slice(start, start + 240).replace(/\s+/g, ' ').trim();
      return start > 0 ? `…${slice}` : slice;
    }
  }
  return '';
}

export function scanTextForPii(
  text: string,
  options?: {
    mode?: PiiMode;
    customPatterns?: readonly CustomPiiPattern[];
  },
): PiiScanResult {
  const mode = options?.mode ?? getActivePiiMode();
  if (mode === 'off') {
    return {
      mode,
      hasFindings: false,
      findingCount: 0,
      categories: {},
      findings: [],
      redactedText: text,
      previewRedacted: '',
    };
  }
  const state = createScanSessionState();
  const customRules = compileCustomRules(options?.customPatterns ?? getActiveCustomPiiPatterns());
  const redactedText = scanSingleString(text, state, customRules);
  const previewRedacted = state.findingCount > 0 ? buildRedactedPreview([redactedText]) : '';
  return {
    mode,
    hasFindings: state.findingCount > 0,
    findingCount: state.findingCount,
    categories: state.categories,
    findings: Array.from(state.findingsByKey.values()),
    redactedText,
    previewRedacted,
  };
}

/**
 * Returns true when an LLM target is strictly local (Ollama/LM Studio on loopback
 * or an explicitly allowlisted local/LAN endpoint). Cloud providers return false.
 */
export function isStrictlyLocalLlmTarget(
  provider: string,
  endpointBaseUrl?: string | null,
): boolean {
  const normalizedProv = provider.trim().toLowerCase();
  if (endpointBaseUrl && endpointBaseUrl.trim()) {
    try {
      const parsed = new URL(endpointBaseUrl.trim());
      const port = parsed.port
        ? Number(parsed.port)
        : parsed.protocol === 'https:'
          ? 443
          : 80;
      if (isAllowedLocalTarget(parsed.hostname, port, parsed.protocol)) {
        return true;
      }
      // If user pointed ollama/lmstudio to an external cloud host, DO scan it!
      return false;
    } catch {
      return false;
    }
  }
  return normalizedProv === 'ollama' || normalizedProv === 'lmstudio';
}

export interface PreEgressPiiPayload<TMsg extends { role: 'user' | 'assistant'; content: string }> {
  provider: string;
  model: string;
  councilId?: string | null;
  endpointBaseUrl?: string | null;
  systemInstruction: string;
  contents: string;
  messages?: TMsg[];
  cachedPrefixContent?: string | null;
  modeOverride?: PiiMode;
  customPatternsOverride?: readonly CustomPiiPattern[];
}

export interface PreEgressPiiOutcome<TMsg extends { role: 'user' | 'assistant'; content: string }> {
  systemInstruction: string;
  contents: string;
  messages?: TMsg[];
  cachedPrefixContent?: string | null;
  summary: PiiGuardSummary;
}

export function applyPreEgressPiiGuard<
  TMsg extends { role: 'user' | 'assistant'; content: string },
>(input: PreEgressPiiPayload<TMsg>): PreEgressPiiOutcome<TMsg> {
  if (isStrictlyLocalLlmTarget(input.provider, input.endpointBaseUrl)) {
    return {
      systemInstruction: input.systemInstruction,
      contents: input.contents,
      messages: input.messages,
      cachedPrefixContent: input.cachedPrefixContent,
      summary: {
        action: null,
        skippedLocal: true,
        findingCount: 0,
        categories: {},
        findings: [],
        previewRedacted: '',
      },
    };
  }

  const mode = input.modeOverride ?? getActivePiiMode();
  if (mode === 'off') {
    return {
      systemInstruction: input.systemInstruction,
      contents: input.contents,
      messages: input.messages,
      cachedPrefixContent: input.cachedPrefixContent,
      summary: {
        action: null,
        findingCount: 0,
        categories: {},
        findings: [],
        previewRedacted: '',
      },
    };
  }

  const state = createScanSessionState();
  const customRules = compileCustomRules(
    input.customPatternsOverride ?? getActiveCustomPiiPatterns(),
  );

  const redactedSystem = scanSingleString(input.systemInstruction || '', state, customRules);
  const redactedPrefix =
    typeof input.cachedPrefixContent === 'string' && input.cachedPrefixContent.length > 0
      ? scanSingleString(input.cachedPrefixContent, state, customRules)
      : input.cachedPrefixContent;
  const redactedContents = scanSingleString(input.contents || '', state, customRules);
  const redactedMessages = Array.isArray(input.messages)
    ? input.messages.map((m) => ({
        ...m,
        content: scanSingleString(m.content || '', state, customRules),
      }))
    : undefined;

  if (state.findingCount === 0) {
    return {
      systemInstruction: input.systemInstruction,
      contents: input.contents,
      messages: input.messages,
      cachedPrefixContent: input.cachedPrefixContent,
      summary: {
        action: null,
        findingCount: 0,
        categories: {},
        findings: [],
        previewRedacted: '',
      },
    };
  }

  const previewRedacted = buildRedactedPreview([
    redactedContents,
    ...(redactedMessages?.map((m) => m.content) ?? []),
    redactedSystem,
    typeof redactedPrefix === 'string' ? redactedPrefix : '',
  ]);
  const findings = Array.from(state.findingsByKey.values());
  const catsForDb: Record<string, number> = {};
  for (const [k, v] of Object.entries(state.categories)) {
    if (typeof v === 'number' && v > 0) catsForDb[k] = v;
  }

  try {
    // Store category counts & metadata only in SQLite; never persist surrounding prompt prose.
    insertPiiAuditEvent({
      councilId: input.councilId ?? null,
      provider: input.provider,
      model: input.model,
      action: mode,
      categories: catsForDb,
      findingCount: state.findingCount,
      previewRedacted: '',
    });
  } catch {
    // Do not break LLM calls or mask PiiBlockedError if DB is closed/uninitialized in unit tests.
  }

  if (mode === 'block') {
    structuredLogger.warn('piiScanner', 'Pre-egress PII scanner blocked outbound LLM call', {
      councilId: input.councilId ?? undefined,
      stage: 'privacy_guard',
      meta: {
        provider: input.provider,
        model: input.model,
        findingCount: state.findingCount,
        categories: catsForDb,
      },
    });
    throw new PiiBlockedError({
      provider: input.provider,
      model: input.model,
      categories: state.categories,
      findingCount: state.findingCount,
      previewRedacted,
    });
  }

  if (mode === 'warn') {
    structuredLogger.warn('piiScanner', 'Pre-egress PII scanner detected sensitive data (warn mode)', {
      councilId: input.councilId ?? undefined,
      stage: 'privacy_guard',
      meta: {
        provider: input.provider,
        model: input.model,
        findingCount: state.findingCount,
        categories: catsForDb,
      },
    });
    return {
      systemInstruction: input.systemInstruction,
      contents: input.contents,
      messages: input.messages,
      cachedPrefixContent: input.cachedPrefixContent,
      summary: {
        action: 'warn',
        findingCount: state.findingCount,
        categories: state.categories,
        findings,
        previewRedacted,
      },
    };
  }

  // 'redact'
  structuredLogger.info('piiScanner', 'Pre-egress PII scanner redacted sensitive data before egress', {
    councilId: input.councilId ?? undefined,
    stage: 'privacy_guard',
    meta: {
      provider: input.provider,
      model: input.model,
      findingCount: state.findingCount,
      categories: catsForDb,
    },
  });
  return {
    systemInstruction: redactedSystem,
    contents: redactedContents,
    messages: redactedMessages,
    cachedPrefixContent: redactedPrefix,
    summary: {
      action: 'redact',
      findingCount: state.findingCount,
      categories: state.categories,
      findings,
      previewRedacted,
    },
  };
}
