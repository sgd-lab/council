import type { z } from 'zod';

export interface StructuredOutputIssue {
  path: string;
  message: string;
  code?: string;
}

export class StructuredOutputError extends Error {
  readonly code = 'STRUCTURED_OUTPUT_INVALID';
  readonly attempts: number;
  readonly validationIssues: StructuredOutputIssue[];
  readonly rawText: string;
  readonly repairedCandidate?: string;
  readonly repairsApplied: string[];

  constructor(params: {
    message?: string;
    attempts: number;
    validationIssues: StructuredOutputIssue[];
    rawText: string;
    repairedCandidate?: string;
    repairsApplied?: string[];
  }) {
    const issueSummary =
      params.validationIssues.length > 0
        ? params.validationIssues
            .slice(0, 5)
            .map((i) => (i.path ? `${i.path}: ${i.message}` : i.message))
            .join('; ')
        : 'Invalid JSON syntax';
    super(
      params.message ??
        `Structured output validation failed after ${params.attempts} attempt(s): ${issueSummary}`,
    );
    this.name = 'StructuredOutputError';
    this.attempts = params.attempts;
    this.validationIssues = params.validationIssues;
    this.rawText = params.rawText;
    this.repairedCandidate = params.repairedCandidate;
    this.repairsApplied = params.repairsApplied ?? [];
  }
}

export interface JsonRepairResult {
  text: string;
  repairsApplied: string[];
}

function stripThinkAndFences(raw: string): { text: string; repairs: string[] } {
  const repairs: string[] = [];
  let text = raw.trim();
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (withoutThink !== text) {
    text = withoutThink;
    repairs.push('strip_think_tags');
  }
  const fenceMatch = text.match(/```(?:json|JSON)?\s*\r?\n([\s\S]*?)(?:```|$)/);
  if (fenceMatch?.[1]) {
    text = fenceMatch[1].trim();
    repairs.push('strip_markdown_fence');
  } else {
    const inlineFence = text.replace(/^```(?:json|JSON)?\s*/i, '').replace(/\s*```$/i, '').trim();
    if (inlineFence !== text) {
      text = inlineFence;
      repairs.push('strip_markdown_fence');
    }
  }
  return { text, repairs };
}

/**
 * Extracts the first balanced JSON object/array slice (ignoring braces inside quoted strings),
 * or returns from the first `{`/`[` to end-of-string when truncated.
 */
function extractJsonSlice(text: string): { slice: string; extracted: boolean; truncated: boolean } {
  const objIdx = text.indexOf('{');
  const arrIdx = text.indexOf('[');
  let start = -1;
  if (objIdx >= 0 && arrIdx >= 0) start = Math.min(objIdx, arrIdx);
  else start = objIdx >= 0 ? objIdx : arrIdx;

  if (start < 0) {
    return { slice: text, extracted: false, truncated: false };
  }

  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        if (stack.length === 0) {
          const slice = text.slice(start, i + 1);
          return { slice, extracted: start > 0 || i + 1 < text.length, truncated: false };
        }
      }
    }
  }

  return {
    slice: text.slice(start),
    extracted: start > 0,
    truncated: stack.length > 0 || inString,
  };
}

/**
 * Escapes raw unescaped newlines, carriage returns, tabs, and control characters inside JSON string literals.
 */
function escapeUnescapedStringControls(input: string): { text: string; changed: boolean } {
  let out = '';
  let inString = false;
  let escaped = false;
  let changed = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const code = input.charCodeAt(i);
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        changed = true;
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        changed = true;
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        changed = true;
        continue;
      }
      if (code >= 0 && code < 0x20) {
        out += `\\u${code.toString(16).padStart(4, '0')}`;
        changed = true;
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }

  return { text: out, changed };
}

/**
 * Strips trailing commas directly before `}` or `]` outside of string literals.
 */
function stripTrailingCommasOutsideStrings(input: string): { text: string; changed: boolean } {
  let out = '';
  let inString = false;
  let escaped = false;
  let changed = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j += 1;
      if (j < input.length && (input[j] === '}' || input[j] === ']')) {
        changed = true;
        continue;
      }
    }
    out += ch;
  }

  return { text: out, changed };
}

/**
 * Closes truncated JSON strings, removes dangling commas/partial keys, and appends missing `]`/`}`.
 */
function closeTruncatedJson(input: string): { text: string; changed: boolean } {
  let text = input.trimEnd();
  let inString = false;
  let escaped = false;
  const stack: string[] = [];

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
      }
    }
  }

  if (!inString && stack.length === 0) {
    return { text, changed: false };
  }

  if (inString) {
    if (escaped) {
      text = text.slice(0, -1);
    }
    text += '"';
  }

  // Strip dangling trailing comma or `"key":` / `"key"` right before auto-closing an object.
  text = text.trimEnd();
  text = text.replace(/,\s*$/, '');
  if (stack.length > 0 && stack[stack.length - 1] === '}') {
    // Handle trailing `"key":` with missing value -> remove incomplete property
    const danglingColon = text.replace(/(?:,\s*)?"(?:\\.|[^"\\])*"\s*:\s*$/, '');
    if (danglingColon !== text && (danglingColon.trimEnd().endsWith('{') || danglingColon.trimEnd().endsWith(','))) {
      text = danglingColon.trimEnd().replace(/,\s*$/, '');
    } else if (danglingColon !== text) {
      text = danglingColon;
    } else {
      // Handle trailing bare `"key"` inside object with no colon
      const bareKeyMatch = text.match(/([,{]\s*)"(?:\\.|[^"\\])*"\s*$/);
      if (bareKeyMatch) {
        text = text.slice(0, text.length - bareKeyMatch[0].length + (bareKeyMatch[1].startsWith('{') ? 1 : 0)).trimEnd();
      }
    }
  }

  // Re-compute missing closing delimiters after trimming
  inString = false;
  escaped = false;
  const finalStack: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') finalStack.push('}');
    else if (ch === '[') finalStack.push(']');
    else if (ch === '}' || ch === ']') {
      if (finalStack.length > 0 && finalStack[finalStack.length - 1] === ch) {
        finalStack.pop();
      }
    }
  }
  if (inString) text += '"';
  text = text.trimEnd().replace(/,\s*$/, '');
  if (finalStack.length > 0) {
    text += finalStack.reverse().join('');
  }
  return { text, changed: true };
}

/**
 * Deterministically repairs common LLM JSON malformations:
 * - `<think>...</think>` blocks and markdown code fences
 * - Leading/trailing commentary around balanced `{...}` or `[...]`
 * - Unescaped newlines/tabs/control characters inside JSON strings
 * - Trailing commas before `}` or `]`
 * - Truncated strings, dangling keys/commas, and missing closing braces/brackets
 */
export function repairJsonText(rawText: string): JsonRepairResult {
  if (!rawText || typeof rawText !== 'string') {
    return { text: '', repairsApplied: [] };
  }

  const repairs: string[] = [];
  const stripped = stripThinkAndFences(rawText);
  repairs.push(...stripped.repairs);
  let text = stripped.text;
  if (!text) return { text: '', repairsApplied: repairs };

  // Fast path: already valid JSON without further repair.
  try {
    JSON.parse(text);
    return { text, repairsApplied: repairs };
  } catch {
    // continue to extraction & repair pipeline
  }

  const sliced = extractJsonSlice(text);
  if (sliced.extracted) {
    repairs.push('extract_balanced_json');
  }
  text = sliced.slice;

  const escapedCtrl = escapeUnescapedStringControls(text);
  if (escapedCtrl.changed) {
    repairs.push('escape_string_controls');
    text = escapedCtrl.text;
  }

  const noTrailing = stripTrailingCommasOutsideStrings(text);
  if (noTrailing.changed) {
    repairs.push('strip_trailing_commas');
    text = noTrailing.text;
  }

  try {
    JSON.parse(text);
    return { text, repairsApplied: repairs };
  } catch {
    // try closing truncated brackets/strings
  }

  const closed = closeTruncatedJson(text);
  if (closed.changed) {
    repairs.push('close_truncated_json');
    text = closed.text;
    const postTrailing = stripTrailingCommasOutsideStrings(text);
    if (postTrailing.changed) {
      text = postTrailing.text;
    }
  }

  return { text, repairsApplied: repairs };
}

export type StructuredJsonValidationResult<T> =
  | {
      ok: true;
      data: T;
      repaired: boolean;
      repairsApplied: string[];
      repairedText: string;
    }
  | {
      ok: false;
      issues: StructuredOutputIssue[];
      repairedText: string;
      repairsApplied: string[];
      parseError?: string;
    };

function zodIssuesToList(error: z.ZodError): StructuredOutputIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

export function parseAndValidateStructuredJson<T>(
  rawText: string,
  schema: z.ZodType<T>,
): StructuredJsonValidationResult<T> {
  if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
    return {
      ok: false,
      issues: [{ path: '', message: 'Response was empty; expected valid JSON.' }],
      repairedText: '',
      repairsApplied: [],
      parseError: 'Empty response',
    };
  }

  // First try direct parse before applying structural repairs.
  let parsed: unknown;
  let repairedText = rawText.trim();
  let repairsApplied: string[] = [];

  try {
    parsed = JSON.parse(repairedText);
  } catch {
    const repaired = repairJsonText(rawText);
    repairedText = repaired.text;
    repairsApplied = repaired.repairsApplied;
    try {
      parsed = JSON.parse(repairedText);
    } catch (parseErr) {
      const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
      return {
        ok: false,
        issues: [{ path: '', message: `Invalid JSON syntax: ${msg}`, code: 'invalid_json' }],
        repairedText,
        repairsApplied,
        parseError: msg,
      };
    }
  }

  const check = schema.safeParse(parsed);
  if (!check.success) {
    return {
      ok: false,
      issues: zodIssuesToList(check.error),
      repairedText,
      repairsApplied,
    };
  }

  return {
    ok: true,
    data: check.data,
    repaired: repairsApplied.length > 0,
    repairsApplied,
    repairedText,
  };
}

export interface CallStructuredJsonWithRepairParams<T> {
  schema: z.ZodType<T>;
  /** Initial LLM call runner. */
  callInitial: () => Promise<{ text: string; usedModel?: string }>;
  /** Bounded repair prompt runner invoked when deterministic repair + schema validation fail. */
  callRepair?: (repairPrompt: string, attempt: number) => Promise<{ text: string; usedModel?: string }>;
  /** Maximum repair-prompt retries (default 1, clamped 0..2). */
  maxRepairAttempts?: number;
  /** Optional label for error messages. */
  label?: string;
}

export interface CallStructuredJsonWithRepairResult<T> {
  data: T;
  usedModel?: string;
  attempts: number;
  repaired: boolean;
  repairsApplied: string[];
}

export function buildStructuredRepairPrompt(
  badOutput: string,
  issues: StructuredOutputIssue[],
  label?: string,
): string {
  const issueLines = issues
    .slice(0, 12)
    .map((i) => `- ${i.path ? `\`${i.path}\`: ` : ''}${i.message}`)
    .join('\n');
  const snippet = badOutput.length > 6_000 ? `${badOutput.slice(0, 6_000)}\n...[truncated]` : badOutput;
  return [
    `Your previous${label ? ` ${label}` : ''} JSON output failed schema validation.`,
    'Return ONLY a single valid, complete JSON value that fixes every issue below. Do NOT wrap it in markdown fences or include commentary.',
    '',
    'VALIDATION ISSUES:',
    issueLines || '- Invalid JSON syntax',
    '',
    'PREVIOUS INVALID OUTPUT:',
    snippet,
  ].join('\n');
}

/**
 * Executes a structured JSON LLM call, applies deterministic JSON repair, validates via Zod,
 * and runs a bounded repair-prompt retry (default max 1, capped 0..2) before throwing `StructuredOutputError`.
 */
export async function callStructuredJsonWithRepair<T>(
  params: CallStructuredJsonWithRepairParams<T>,
): Promise<CallStructuredJsonWithRepairResult<T>> {
  const maxRepairAttempts = Math.max(
    0,
    Math.min(2, Math.floor(params.maxRepairAttempts ?? 1)),
  );

  let attempt = 1;
  let lastRes = await params.callInitial();
  let lastValidation = parseAndValidateStructuredJson(lastRes.text, params.schema);

  if (lastValidation.ok) {
    return {
      data: lastValidation.data,
      usedModel: lastRes.usedModel,
      attempts: attempt,
      repaired: lastValidation.repaired,
      repairsApplied: lastValidation.repairsApplied,
    };
  }

  for (let repairIdx = 1; repairIdx <= maxRepairAttempts && params.callRepair; repairIdx += 1) {
    attempt += 1;
    const repairPrompt = buildStructuredRepairPrompt(
      lastValidation.repairedText || lastRes.text,
      lastValidation.issues,
      params.label,
    );
    lastRes = await params.callRepair(repairPrompt, repairIdx);
    lastValidation = parseAndValidateStructuredJson(lastRes.text, params.schema);
    if (lastValidation.ok) {
      return {
        data: lastValidation.data,
        usedModel: lastRes.usedModel,
        attempts: attempt,
        repaired: true,
        repairsApplied: [...lastValidation.repairsApplied, `llm_repair_attempt_${repairIdx}`],
      };
    }
  }

  throw new StructuredOutputError({
    message: `${params.label ? `${params.label}: ` : ''}Structured output validation failed after ${attempt} attempt(s): ${lastValidation.issues
      .slice(0, 5)
      .map((i) => (i.path ? `${i.path}: ${i.message}` : i.message))
      .join('; ')}`,
    attempts: attempt,
    validationIssues: lastValidation.issues,
    rawText: lastRes.text,
    repairedCandidate: lastValidation.repairedText || undefined,
    repairsApplied: lastValidation.repairsApplied,
  });
}
