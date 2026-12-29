/**
 * Pure Part 4 & Part 5 helpers for:
 * - Toast semantic tones & mobile dock clearance
 * - Persistent dismissible system banner tracking
 * - Synchronous on-blur form field validation (with eager-clear support)
 * - Optimistic UI mutation wrapper with guaranteed snapshot rollback
 */

export type StatusTone = 'info' | 'success' | 'warn' | 'error';

export type ToastTone = 'neutral' | 'success' | 'warn' | 'error';

export interface FieldValidationResult {
  valid: boolean;
  error: string | null;
}

/**
 * Classifies a toast message into a subtle semantic tone when callers pass plain text.
 */
export function resolveToastTone(message: string, explicitTone?: ToastTone): ToastTone {
  if (explicitTone) return explicitTone;
  const s = (message || '').trim().toLowerCase();
  if (!s) return 'neutral';
  if (/(failed|unable to|error|invalid|could not|denied|rejected|rolled back)/.test(s)) {
    return 'error';
  }
  if (/(warning|offline|air-gap|rate limit|budget cap reached|skipped|reconnecting)/.test(s)) {
    return 'warn';
  }
  if (/(saved|copied|uploaded|imported|attached|created|exported|verified|pinned|restored|updated|cleared|completed)/.test(s)) {
    return 'success';
  }
  return 'neutral';
}

/**
 * Validates an optional USD hard budget cap input on blur.
 * Empty string means "no cap" (valid). Negative or non-numeric values return an actionable message.
 */
export function validateBudgetCapField(raw: string): FieldValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, error: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return { valid: false, error: 'Enter a valid dollar amount (e.g. 2.50) or leave blank for no cap.' };
  }
  if (parsed < 0) {
    return { valid: false, error: 'Budget cap cannot be negative. Enter $0.00 or higher.' };
  }
  if (parsed > 10000) {
    return { valid: false, error: 'Budget cap exceeds $10,000. Enter a smaller per-session limit.' };
  }
  return { valid: true, error: null };
}

/**
 * Validates required text fields (e.g. skill title, prompt template, pinned memory title/content).
 */
export function validateRequiredTextField(
  raw: string,
  fieldLabel: string,
  options?: { minLength?: number; maxLength?: number },
): FieldValidationResult {
  const trimmed = raw.trim();
  const minLen = options?.minLength ?? 1;
  if (trimmed.length < minLen) {
    return {
      valid: false,
      error:
        minLen <= 1
          ? `${fieldLabel} is required.`
          : `${fieldLabel} must be at least ${minLen} characters.`,
    };
  }
  if (options?.maxLength && trimmed.length > options.maxLength) {
    return {
      valid: false,
      error: `${fieldLabel} must be ${options.maxLength} characters or fewer.`,
    };
  }
  return { valid: true, error: null };
}

/**
 * Validates an optional slash-command slug (lowercase letters, digits, hyphens).
 */
export function validateSkillSlugField(raw: string): FieldValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, error: null };
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(trimmed)) {
    return {
      valid: false,
      error: 'Use lowercase letters, numbers, and hyphens only (e.g. grant-critique).',
    };
  }
  return { valid: true, error: null };
}

/**
 * Validates scholarly identifiers (DOI, arXiv, PMID, or http/https URL) line by line.
 */
export function validateIdentifiersField(raw: string): FieldValidationResult {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return {
      valid: false,
      error: 'Paste at least one DOI (10.xxxx/...), arXiv ID, PMID, or https:// URL.',
    };
  }
  const invalid = lines.filter((line) => {
    const isDoi = /^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)?10\.\d{4,9}\/\S+$/i.test(line);
    const isArxiv =
      /^(arxiv:\s*)?(\d{4}\.\d{4,5}(v\d+)?|[a-z-]+(\.[A-Z]{2})?\/\d{7}(v\d+)?)$/i.test(line) ||
      /^https?:\/\/arxiv\.org\/(abs|pdf)\//i.test(line);
    const isPmid = /^(pmid\s*[:#]?\s*\d{6,9}|\d{7,9})$/i.test(line);
    const isUrl = /^https?:\/\/\S+$/i.test(line);
    return !(isDoi || isArxiv || isPmid || isUrl);
  });
  if (invalid.length > 0) {
    return {
      valid: false,
      error:
        invalid.length === 1
          ? `Unrecognized identifier: “${invalid[0]!.slice(0, 48)}”. Expected DOI, arXiv, PMID, or URL.`
          : `${invalid.length} lines do not look like a DOI, arXiv ID, PMID, or URL.`,
    };
  }
  return { valid: true, error: null };
}

/**
 * Validates Zotero Web API credentials on blur.
 */
export function validateZoteroUserIdField(raw: string): FieldValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: 'Numeric Zotero User ID is required for Web API sync.' };
  }
  if (!/^\d{3,12}$/.test(trimmed)) {
    return { valid: false, error: 'Zotero User ID should contain digits only (found in Zotero Settings → Feeds/API).' };
  }
  return { valid: true, error: null };
}

/**
 * Persistent banner visibility helper: a dismissed banner stays hidden for its issueKey
 * until a different issueKey/revision surfaces.
 */
export function shouldShowPersistentBanner(
  issueKey: string | null,
  dismissedKeys: ReadonlySet<string>,
): boolean {
  if (!issueKey) return false;
  return !dismissedKeys.has(issueKey);
}

export function dismissPersistentBannerKey(
  dismissedKeys: ReadonlySet<string>,
  issueKey: string,
): Set<string> {
  const next = new Set(dismissedKeys);
  if (issueKey) next.add(issueKey);
  return next;
}

export interface OptimisticUpdateOptions<TSnapshot, TResult> {
  /** Capture reversible state before mutating the UI. */
  captureSnapshot: () => TSnapshot;
  /** Apply the instant optimistic mutation in UI state. */
  applyOptimistic: () => void;
  /** Perform the real server/async persistence call. */
  commit: () => Promise<TResult>;
  /** Restore exact pre-mutation state if `commit` rejects. */
  rollback: (snapshot: TSnapshot) => void;
  /** Optional reconciliation with canonical server payload on success. */
  onSuccess?: (result: TResult) => void;
  /** Optional user-facing error notification on rollback. */
  onError?: (error: Error) => void;
}

export interface OptimisticUpdateOutcome<TResult> {
  ok: boolean;
  result?: TResult;
  error?: Error;
  rolledBack: boolean;
}

/**
 * Standardized optimistic UI helper:
 * 1. Snapshots prior state
 * 2. Mutates UI immediately for zero perceived latency
 * 3. Awaits server commit; reconciles on success or automatically rolls back & notifies on failure.
 */
export async function applyOptimisticUpdate<TSnapshot, TResult>(
  options: OptimisticUpdateOptions<TSnapshot, TResult>,
): Promise<OptimisticUpdateOutcome<TResult>> {
  const snapshot = options.captureSnapshot();
  options.applyOptimistic();
  try {
    const result = await options.commit();
    options.onSuccess?.(result);
    return { ok: true, result, rolledBack: false };
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err ?? 'Action failed.'));
    options.rollback(snapshot);
    options.onError?.(error);
    return { ok: false, error, rolledBack: true };
  }
}
