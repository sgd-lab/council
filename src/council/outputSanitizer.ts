const VISUAL_KINDS_SET = new Set(['echarts', 'reactflow', 'markmap']);
const VISUAL_FENCE_LANGS = new Set([
  'council-visual',
  'council-chart',
  'council-diagram',
  'council-figure',
]);
const CANDIDATE_VISUAL_FENCE_LANGS = new Set([
  '',
  'json',
  'text',
  'txt',
  'plain',
  'echarts',
  'reactflow',
  'markmap',
]);

const PROTOCOL_TAG_NAMES = [
  'tool_call',
  'tool_calls',
  'function_call',
  'function_calls',
  'invoke',
  'tool_response',
  'tool_result',
  'think',
  'thought',
  'reasoning',
  'system-reminder',
];

const PAIRED_XML_PROTOCOL_RE = new RegExp(
  `<(${PROTOCOL_TAG_NAMES.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`,
  'gi',
);

const ANTML_PAIRED_RE = /<(antml:[a-z0-9_-]+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;

const UNCLOSED_XML_PROTOCOL_RE = new RegExp(
  `<(?:${PROTOCOL_TAG_NAMES.join('|')}|antml:[a-z0-9_-]+)(?:\\s[^>]*)?>[\\s\\S]*$`,
  'i',
);

const TOOL_CALL_BRACKET_PAIRED_RE = /\[TOOL_CALLS?\][\s\S]*?\[\/TOOL_CALLS?\]/gi;
const TOOL_CALL_BRACKET_LINE_RE = /^[ \t]*\[TOOL_CALLS?\][^\n]*$/gim;

const DEFAULT_API_CALL_RE = /\bcall:default_api:[a-zA-Z0-9_.-]+/g;

const REACT_TRACE_DETECT_RE =
  /(?:^|\n)[ \t]*(?:Thought|Action|Action Input|Observation)[ \t]*:/m;
const REACT_STRONG_LINE_RE =
  /^[ \t]*(?:Thought|Action Input)[ \t]*:[^\n]*$/gim;
const REACT_ALL_LINE_RE =
  /^[ \t]*(?:Thought|Action|Action Input|Observation)[ \t]*:[^\n]*$/gim;
const REACT_FINAL_ANSWER_PREFIX_RE = /^[ \t]*Final Answer[ \t]*:[ \t]*/gim;

export function scanBalancedJsonObject(input: string, openBraceIndex: number): number {
  if (openBraceIndex < 0 || input[openBraceIndex] !== '{') return -1;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = openBraceIndex; i < input.length; i += 1) {
    const ch = input[i];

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
      continue;
    }

    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

function scanBalancedDelimited(
  input: string,
  startIndex: number,
  openChar: string,
  closeChar: string,
): number {
  if (startIndex < 0 || input[startIndex] !== openChar) return -1;

  let depth = 0;
  let inString = false;
  let stringQuote = '';
  let escaped = false;

  for (let i = startIndex; i < input.length; i += 1) {
    const ch = input[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === stringQuote) {
        inString = false;
        stringQuote = '';
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      stringQuote = ch;
      continue;
    }

    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

function isToolCallJsonObject(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return (
      /"tool"\s*:\s*"[^"]+"[\s\S]*?"(?:arguments|args|parameters|input)"\s*:/i.test(trimmed) ||
      /"name"\s*:\s*"[^"]+"[\s\S]*?"(?:parameters|arguments)"\s*:/i.test(trimmed) ||
      /"type"\s*:\s*"function"[\s\S]*?"function"\s*:/i.test(trimmed)
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const obj = parsed as Record<string, unknown>;

  if (
    typeof obj.tool === 'string' &&
    ('arguments' in obj || 'args' in obj || 'parameters' in obj || 'input' in obj)
  ) {
    return true;
  }

  if (
    typeof obj.name === 'string' &&
    ('parameters' in obj || 'arguments' in obj) &&
    !('kind' in obj)
  ) {
    return true;
  }

  if (
    (obj.type === 'function' || obj.type === 'tool_call' || obj.type === 'tool_use') &&
    ('function' in obj || 'name' in obj || 'arguments' in obj || 'input' in obj)
  ) {
    return true;
  }

  return false;
}

function stripDefaultApiCalls(text: string): string {
  let out = '';
  let cursor = 0;

  DEFAULT_API_CALL_RE.lastIndex = 0;
  while (cursor < text.length) {
    DEFAULT_API_CALL_RE.lastIndex = cursor;
    const match = DEFAULT_API_CALL_RE.exec(text);
    if (!match) {
      out += text.slice(cursor);
      break;
    }

    out += text.slice(cursor, match.index);
    let end = match.index + match[0].length;

    while (end < text.length && (text[end] === ' ' || text[end] === '\t')) {
      end += 1;
    }

    if (text[end] === '(') {
      const closed = scanBalancedDelimited(text, end, '(', ')');
      end = closed !== -1 ? closed + 1 : text.indexOf('\n', end);
      if (end === -1) end = text.length;
    } else if (text[end] === '{') {
      const closed = scanBalancedJsonObject(text, end);
      end = closed !== -1 ? closed + 1 : text.indexOf('\n', end);
      if (end === -1) end = text.length;
    }

    cursor = end;
  }

  return out;
}

function stripRawToolCallJsonBlocks(text: string): string {
  let out = '';
  let cursor = 0;

  while (cursor < text.length) {
    const braceIdx = text.indexOf('{', cursor);
    if (braceIdx === -1) {
      out += text.slice(cursor);
      break;
    }

    const beforeBrace = text.slice(cursor, braceIdx);
    const lineStart = text.lastIndexOf('\n', braceIdx - 1) + 1;
    const prefixOnLine = text.slice(lineStart, braceIdx).trim();
    const isLineStartOrAfterMarker =
      prefixOnLine === '' ||
      /^(?:Action Input|Tool Call|Function Call)\s*:$/i.test(prefixOnLine);

    if (!isLineStartOrAfterMarker) {
      out += beforeBrace + '{';
      cursor = braceIdx + 1;
      continue;
    }

    const endIdx = scanBalancedJsonObject(text, braceIdx);
    if (endIdx === -1) {
      out += beforeBrace + '{';
      cursor = braceIdx + 1;
      continue;
    }

    const candidate = text.slice(braceIdx, endIdx + 1);
    if (isToolCallJsonObject(candidate)) {
      out += beforeBrace;
      cursor = endIdx + 1;
    } else {
      out += beforeBrace + candidate;
      cursor = endIdx + 1;
    }
  }

  return out;
}

function stripReActLeaks(text: string): string {
  if (!REACT_TRACE_DETECT_RE.test(text)) return text;

  const hasStrongSignal =
    /^[ \t]*(?:Thought|Action Input)[ \t]*:/im.test(text) ||
    (/^[ \t]*Action[ \t]*:/im.test(text) && /^[ \t]*Observation[ \t]*:/im.test(text));

  let out = text;
  if (hasStrongSignal) {
    out = out.replace(REACT_ALL_LINE_RE, '');
    out = out.replace(REACT_FINAL_ANSWER_PREFIX_RE, '');
  } else {
    out = out.replace(REACT_STRONG_LINE_RE, '');
  }

  return out;
}

function stripProtocolArtifactsFromProse(prose: string): string {
  let out = prose;
  out = out.replace(ANTML_PAIRED_RE, '');
  out = out.replace(PAIRED_XML_PROTOCOL_RE, '');
  out = out.replace(UNCLOSED_XML_PROTOCOL_RE, '');
  out = out.replace(TOOL_CALL_BRACKET_PAIRED_RE, '');
  out = out.replace(TOOL_CALL_BRACKET_LINE_RE, '');
  out = stripDefaultApiCalls(out);
  out = stripRawToolCallJsonBlocks(out);
  out = stripReActLeaks(out);
  return out;
}

interface FenceSegment {
  type: 'text' | 'fence';
  raw: string;
  lang?: string;
  body?: string;
}

function splitMarkdownFences(input: string): FenceSegment[] {
  const normalized = input.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const segments: FenceSegment[] = [];
  let textBuffer: string[] = [];

  const flushText = () => {
    if (textBuffer.length > 0) {
      segments.push({ type: 'text', raw: textBuffer.join('\n') });
      textBuffer = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```')) {
      flushText();
      const lang = trimmed.slice(3).trim().toLowerCase();
      const fenceLines: string[] = [lines[i]];
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        fenceLines.push(lines[i]);
        bodyLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        fenceLines.push(lines[i]);
        i += 1;
      }
      segments.push({
        type: 'fence',
        raw: fenceLines.join('\n'),
        lang,
        body: bodyLines.join('\n'),
      });
      continue;
    }

    textBuffer.push(lines[i]);
    i += 1;
  }

  flushText();
  return segments;
}

function looksLikeVisualJsonPayload(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const kind = String(parsed.kind ?? parsed.engine ?? '').toLowerCase().trim();
    return VISUAL_KINDS_SET.has(kind);
  } catch {
    return /"(?:kind|engine)"\s*:\s*"(?:echarts|reactflow|markmap)"/i.test(trimmed);
  }
}

function extractVisualJsonFromFenceBody(lang: string, body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;

  const prefixMatch = trimmed.match(/^council-visual\s*:?\s*([\s\S]*)$/i);
  if (prefixMatch) {
    const rest = prefixMatch[1].trim();
    if (rest.startsWith('{')) {
      const endIdx = scanBalancedJsonObject(rest, 0);
      if (endIdx !== -1) {
        return rest.slice(0, endIdx + 1).trim();
      }
      return rest;
    }
  }

  if (CANDIDATE_VISUAL_FENCE_LANGS.has(lang) && looksLikeVisualJsonPayload(trimmed)) {
    return trimmed;
  }

  if (
    (lang === 'echarts' || lang === 'reactflow' || lang === 'markmap') &&
    trimmed.startsWith('{') &&
    trimmed.endsWith('}')
  ) {
    return trimmed;
  }

  return null;
}

function normalizeBareVisualBlocksInProse(prose: string): string {
  const markerRe = /\bcouncil-visual\b/gi;
  let out = '';
  let cursor = 0;

  while (cursor < prose.length) {
    markerRe.lastIndex = cursor;
    const match = markerRe.exec(prose);
    if (!match) {
      out += prose.slice(cursor);
      break;
    }

    const matchEnd = match.index + match[0].length;
    let probe = matchEnd;
    while (probe < prose.length && /[\s:]/.test(prose[probe])) {
      probe += 1;
    }

    if (prose[probe] !== '{') {
      out += prose.slice(cursor, matchEnd);
      cursor = matchEnd;
      continue;
    }

    const closeIdx = scanBalancedJsonObject(prose, probe);
    if (closeIdx === -1) {
      out += prose.slice(cursor, matchEnd);
      cursor = matchEnd;
      continue;
    }

    const jsonBody = prose.slice(probe, closeIdx + 1).trim();
    const before = prose.slice(cursor, match.index).replace(/[ \t]+$/, '');
    out += before;
    if (out.length > 0 && !out.endsWith('\n\n')) {
      out += out.endsWith('\n') ? '\n' : '\n\n';
    }
    out += `\`\`\`council-visual\n${jsonBody}\n\`\`\``;

    let nextCursor = closeIdx + 1;
    while (nextCursor < prose.length && (prose[nextCursor] === ' ' || prose[nextCursor] === '\t')) {
      nextCursor += 1;
    }
    if (nextCursor < prose.length && prose[nextCursor] !== '\n') {
      out += '\n\n';
    }
    cursor = nextCursor;
  }

  return out;
}

export function normalizeLeakedVisualBlocks(markdown: string): string {
  if (!markdown) return '';

  const segments = splitMarkdownFences(markdown);
  const rebuilt = segments.map((seg) => {
    if (seg.type === 'fence') {
      const lang = seg.lang ?? '';
      const body = seg.body ?? '';

      if (lang === 'council-visual') {
        const cleaned = extractVisualJsonFromFenceBody(lang, body);
        if (cleaned) {
          return `\`\`\`council-visual\n${cleaned}\n\`\`\``;
        }
        return seg.raw;
      }

      if (VISUAL_FENCE_LANGS.has(lang)) {
        return seg.raw;
      }

      const extracted = extractVisualJsonFromFenceBody(lang, body);
      if (extracted) {
        return `\`\`\`council-visual\n${extracted}\n\`\`\``;
      }

      return seg.raw;
    }

    return normalizeBareVisualBlocksInProse(seg.raw);
  });

  return rebuilt.join('\n').replace(/\n{3,}/g, '\n\n');
}

export function sanitizeChatOutput(text: string): string {
  if (!text) return '';

  const segments = splitMarkdownFences(text);
  const rebuilt: string[] = [];

  for (const seg of segments) {
    if (seg.type === 'fence') {
      const lang = seg.lang ?? '';
      const body = (seg.body ?? '').trim();
      if (
        lang === 'tool_call' ||
        lang === 'function_call' ||
        ((lang === '' || lang === 'json') && isToolCallJsonObject(body))
      ) {
        continue;
      }
      rebuilt.push(seg.raw);
      continue;
    }

    const cleaned = stripProtocolArtifactsFromProse(seg.raw);
    if (cleaned.trim().length > 0 || rebuilt.length > 0) {
      rebuilt.push(cleaned);
    }
  }

  return rebuilt
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function sanitizeReportMarkdown(markdown: string): string {
  if (!markdown) return '';

  const normalizedVisuals = normalizeLeakedVisualBlocks(markdown);
  const segments = splitMarkdownFences(normalizedVisuals);
  const rebuilt: string[] = [];

  for (const seg of segments) {
    if (seg.type === 'fence') {
      const lang = seg.lang ?? '';
      const body = (seg.body ?? '').trim();
      if (
        lang === 'tool_call' ||
        lang === 'function_call' ||
        ((lang === '' || lang === 'json') && isToolCallJsonObject(body))
      ) {
        continue;
      }
      rebuilt.push(seg.raw);
      continue;
    }

    rebuilt.push(stripProtocolArtifactsFromProse(seg.raw));
  }

  return rebuilt
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
