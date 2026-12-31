/**
 * Safe Single-Chapter & Cross-Chapter Find & Replace Engine.
 * Shared between browser Studio UI and Express Project routes.
 * Includes ReDoS protection (pattern length cap, nested quantifier guard, match cap).
 */

export interface FindReplaceOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
}

export interface FindMatchItem {
  index: number;
  start: number;
  end: number;
  lineNumber: number;
  column: number;
  matchedText: string;
  previewBefore: string;
  previewAfter: string;
}

export interface FindMatchesResult {
  matches: FindMatchItem[];
  truncated: boolean;
  error?: string;
}

export interface ChapterFindSummary {
  sessionId: string;
  chapterId?: string;
  title: string;
  matchCount: number;
  matches: FindMatchItem[];
}

export interface ReplaceTextResult {
  nextText: string;
  replacedCount: number;
  error?: string;
}

const MAX_QUERY_LENGTH = 240;
const MAX_MATCHES_PER_DOC = 500;

/**
 * Static linear-time ReDoS safety check for user-supplied find/replace regular expressions.
 * Rejects nested quantifiers (including `{m,n}`, lazy modifiers, nested groups, inner `?`,
 * and quantified alternations), backreferences, and adjacent quantifiers.
 */
function checkFindRegexSafety(pattern: string): string | null {
  if (/\\[1-9]|\\k<[^>]+>/.test(pattern)) {
    return 'Backreferences are blocked in regular expression search for safety.';
  }

  let parenDepth = 0;
  const groupHasQuantifier: boolean[] = [];
  let inCharClass = false;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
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
        return null; // Let RegExp constructor surface syntax error cleanly
      }
      const innerQuant = Boolean(groupHasQuantifier[parenDepth]);
      parenDepth -= 1;
      const next = pattern[i + 1];
      const hasOuterQuant = next === '+' || next === '*' || next === '?' || next === '{';
      if (innerQuant && hasOuterQuant && next !== '?') {
        return 'Nested quantified regular expressions are blocked to keep search instantaneous.';
      }
      if (parenDepth > 0 && (innerQuant || hasOuterQuant)) {
        groupHasQuantifier[parenDepth] = true;
      }
      continue;
    }

    if (parenDepth > 0 && (ch === '+' || ch === '*' || ch === '{')) {
      groupHasQuantifier[parenDepth] = true;
    }
    if (parenDepth > 0 && ch === '?' && pattern[i - 1] !== '(') {
      groupHasQuantifier[parenDepth] = true;
    }
    if (parenDepth > 0 && ch === '|') {
      groupHasQuantifier[parenDepth] = true;
    }
  }

  const withoutEscapesAndClasses = pattern.replace(/\\./g, 'x').replace(/\[[^\]]*\]/g, 'x');
  if (/[+*?]\s*[+*{]/.test(withoutEscapesAndClasses)) {
    return 'Adjacent quantifiers are blocked in regular expression search for safety.';
  }

  return null;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compileSafeFindRegex(
  query: string,
  options: FindReplaceOptions = {},
): { regex: RegExp | null; error?: string } {
  if (!query) return { regex: null };
  if (query.length > MAX_QUERY_LENGTH) {
    return {
      regex: null,
      error: `Search pattern must be ${MAX_QUERY_LENGTH} characters or fewer.`,
    };
  }

  let source = options.useRegex ? query : escapeRegExp(query);

  if (options.useRegex) {
    const safetyError = checkFindRegexSafety(query);
    if (safetyError) {
      return {
        regex: null,
        error: safetyError,
      };
    }
  }

  if (options.wholeWord) {
    source = `\\b(?:${source})\\b`;
  }

  const flags = options.caseSensitive ? 'g' : 'gi';
  try {
    const regex = new RegExp(source, flags);
    // Reject zero-length regexes (e.g. `^`, `$`, `.*` matching empty) that spin endlessly
    if (''.match(new RegExp(`^(?:${source})$`, options.caseSensitive ? '' : 'i'))) {
      if (options.useRegex) {
        return {
          regex: null,
          error: 'Regular expression must match at least one character.',
        };
      }
    }
    return { regex };
  } catch (err) {
    return {
      regex: null,
      error: err instanceof Error ? err.message : 'Invalid regular expression.',
    };
  }
}

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineCol(lineStarts: readonly number[], offset: number): { lineNumber: number; column: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIdx = Math.max(0, hi);
  return {
    lineNumber: lineIdx + 1,
    column: offset - lineStarts[lineIdx]! + 1,
  };
}

export function findMatchesInText(
  text: string,
  query: string,
  options: FindReplaceOptions = {},
  maxMatches: number = MAX_MATCHES_PER_DOC,
): FindMatchesResult {
  if (!query || !text) {
    return { matches: [], truncated: false };
  }

  const { regex, error } = compileSafeFindRegex(query, options);
  if (error || !regex) {
    return { matches: [], truncated: false, error };
  }

  const lineStarts = computeLineStarts(text);
  const matches: FindMatchItem[] = [];
  let truncated = false;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const matchedText = match[0] ?? '';
    const start = match.index;
    const end = start + matchedText.length;

    if (matchedText.length === 0) {
      regex.lastIndex += 1;
      continue;
    }

    if (matches.length >= maxMatches) {
      truncated = true;
      break;
    }

    const { lineNumber, column } = offsetToLineCol(lineStarts, start);
    const previewStart = Math.max(0, start - 36);
    const previewEnd = Math.min(text.length, end + 42);
    const previewBefore = text.slice(previewStart, start).replace(/\s+/g, ' ');
    const previewAfter = text.slice(end, previewEnd).replace(/\s+/g, ' ');

    matches.push({
      index: matches.length,
      start,
      end,
      lineNumber,
      column,
      matchedText,
      previewBefore: previewStart > 0 ? `…${previewBefore}` : previewBefore,
      previewAfter: previewEnd < text.length ? `${previewAfter}…` : previewAfter,
    });
  }

  return { matches, truncated };
}

/**
 * Replaces a single specific occurrence (by 0-based match index) cleanly.
 */
export function replaceSingleMatchInText(
  text: string,
  query: string,
  replacement: string,
  matchIndex: number,
  options: FindReplaceOptions = {},
): ReplaceTextResult {
  const found = findMatchesInText(text, query, options);
  if (found.error) {
    return { nextText: text, replacedCount: 0, error: found.error };
  }
  const target = found.matches[matchIndex];
  if (!target) {
    return { nextText: text, replacedCount: 0 };
  }
  const nextText = `${text.slice(0, target.start)}${replacement}${text.slice(target.end)}`;
  return { nextText, replacedCount: 1 };
}

/**
 * Replaces all matches cleanly (literal replacement text when regex is off,
 * avoiding accidental `$1`/`$&` substitution surprises unless regex mode is on).
 */
export function replaceAllMatchesInText(
  text: string,
  query: string,
  replacement: string,
  options: FindReplaceOptions = {},
): ReplaceTextResult {
  if (!query || !text) {
    return { nextText: text, replacedCount: 0 };
  }
  const { regex, error } = compileSafeFindRegex(query, options);
  if (error || !regex) {
    return { nextText: text, replacedCount: 0, error };
  }

  let replacedCount = 0;
  const nextText = text.replace(regex, (...args) => {
    replacedCount += 1;
    if (options.useRegex) {
      // Expand $1..$9 capture groups safely
      const groups = args.slice(1, -2) as Array<string | undefined>;
      return replacement.replace(/\$(\$|&|\d+)/g, (_m, token: string) => {
        if (token === '$') return '$';
        if (token === '&') return String(args[0] ?? '');
        const groupIdx = Number.parseInt(token, 10) - 1;
        return groups[groupIdx] ?? '';
      });
    }
    return replacement;
  });

  return { nextText, replacedCount };
}
