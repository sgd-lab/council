/**
 * CSSOM CSSStyleSheet sanitizer for custom / imported Council themes.
 * Strips `@import`, external `url()`, `image-set()`, `src()`, CSS-escape obfuscation,
 * and registered `@property` initial values that can trigger outbound network fetches.
 * Only `data:` and local `#fragment` references are allowed.
 */

const FETCHES_BY_STRING = /image-set\(|\bsrc\(/i;
const URL_NOT_LOCAL = /url\((?![ \t\n\f\r]*["']?(?:data:|#))/i;
const ESCAPE = String.raw`\\(?:(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{1,5}(?![0-9a-fA-F]))(?:\r\n|[\n\r\f])?|\r\n|[^0-9a-fA-F])`;
const STRING = String.raw`"(?:${ESCAPE}|[^"\\\n\r\f])*"|'(?:${ESCAPE}|[^'\\\n\r\f])*'`;
const URL_OR_STRING = String.raw`url\((?![ \t\n\f\r]*["'])([^)]*)|url\([ \t\n\f\r]*(${STRING})|${STRING}|${ESCAPE}`;
const CSS_TOKENS = new RegExp(String.raw`\/\*[\s\S]*?\*\/|${URL_OR_STRING}`, 'gi');

const WHITESPACE = String.raw`[ \t\n\f\r]`;
const NAME_ESCAPE = String.raw`\\(?:[0-9a-fA-F]{1,6}(?:\r\n|${WHITESPACE})?|[^\n\r\f0-9a-fA-F])`;
const NAME = String.raw`(?:${NAME_ESCAPE}|[-\w\u0080-\uffff])+`;
const BLOCK_TOKENS = new RegExp(
  String.raw`\/\*[\s\S]*?(?:\*\/|$)|${STRING}|(${NAME})(\()?|[()[\]{};]`,
  'g',
);
const UNQUOTED_URL = new RegExp(String.raw`(?!${WHITESPACE}*["'])(?:${NAME_ESCAPE}|[^)])*\)?`, 'y');
const NAME_ESCAPES = new RegExp(
  String.raw`\\(?:([0-9a-fA-F]{1,6})(?:\r\n|${WHITESPACE})?|([^]))`,
  'g',
);
const CLOSERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

function decodeCssIdent(name: string): string {
  return name
    .replace(NAME_ESCAPES, (_, hex?: string, ch?: string) =>
      hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : (ch ?? ''),
    )
    .toLowerCase();
}

const isUrlFunction = (name: string) => decodeCssIdent(name) === 'url';

function withoutStrings(code: string, stylesheet: boolean): string {
  return code.replace(CSS_TOKENS, (token, address?: string, urlString?: string) => {
    const url = stylesheet ? (address ?? urlString) : urlString;
    if (url !== undefined) {
      return /^[ \t\n\f\r]*["']?(?:data:|#)/i.test(url) ? '' : 'url(';
    }
    if (token.startsWith('/*')) {
      if (stylesheet) return '';
      return token.includes('\\') ? token : ' ';
    }
    return /^["']/.test(token) ? '' : token;
  });
}

function fetchesOutsideStrings(code: string): boolean {
  return FETCHES_BY_STRING.test(code) || URL_NOT_LOCAL.test(code);
}

/** True if a single CSS declaration value may load a remote resource or contains suspicious escapes. */
export function themeCssValueFetches(value: string): boolean {
  const code = withoutStrings(value, false);
  return code.includes('\\') || fetchesOutsideStrings(code);
}

/** True if a stylesheet string contains `@import`, non-local `url()`, `image-set()`, or `src()`. */
export function themeCssLoadsRemoteFiles(css: string): boolean {
  const code = withoutStrings(css, true);
  // Decode CSS escapes in at-rule names (e.g. `@\69mport`) and function names (`\75rl(`)
  const decoded = decodeCssIdent(code);
  return (
    /@import\b/i.test(code) ||
    /@import\b/i.test(decoded) ||
    fetchesOutsideStrings(code) ||
    fetchesOutsideStrings(decoded)
  );
}

/** Strips source declarations for which `drop(candidate)` returns true (only checked on suspicious text). */
export function themeCssWithoutDeclarations(
  css: string,
  drop: (candidate: string) => boolean,
): string {
  let kept = '';
  const open: string[] = [];
  let start = 0;

  const cut = (end: number) => {
    const text = css.slice(start, end);
    const decoded = decodeCssIdent(text);
    const candidate =
      text.includes('\\') ||
      /@import\b/i.test(decoded) ||
      fetchesOutsideStrings(text) ||
      fetchesOutsideStrings(decoded);
    kept += (candidate && drop(text) ? '' : text) + css.slice(end, end + 1);
    start = end + 1;
  };

  BLOCK_TOKENS.lastIndex = 0;
  for (let match = BLOCK_TOKENS.exec(css); match; match = BLOCK_TOKENS.exec(css)) {
    const [token, name, paren] = match;
    if (name !== undefined) {
      if (!paren) continue;
      UNQUOTED_URL.lastIndex = BLOCK_TOKENS.lastIndex;
      const isUrl = isUrlFunction(name) && UNQUOTED_URL.test(css);
      if (isUrl) {
        BLOCK_TOKENS.lastIndex = UNQUOTED_URL.lastIndex;
      } else {
        open.push(')');
      }
    } else if (token in CLOSERS && (token !== '{' || open.length > 0)) {
      open.push(CLOSERS[token] ?? '');
    } else if (token === open.at(-1)) {
      open.pop();
    } else if (open.length === 0 && (token === ';' || token === '{' || token === '}')) {
      cut(match.index);
    }
  }
  cut(css.length);
  return kept;
}

/**
 * Pure-text sanitizer used in both non-DOM contexts (unit tests / SSR) and as a pre-pass
 * before `CSSStyleSheet.replaceSync`. Strips `@import` rules (including escaped `@\69mport`)
 * and declarations carrying non-local `url()`, `image-set()`, or `src()`.
 */
export function sanitizeThemeCssText(css: string): { css: string; strippedCount: number } {
  let strippedCount = 0;
  const cleaned = themeCssWithoutDeclarations(css, (candidate) => {
    const trimmed = candidate.trim();
    if (!trimmed) return false;
    const decoded = decodeCssIdent(trimmed);
    const isAtImport = /^@import\b/i.test(trimmed) || /^@import\b/i.test(decoded);
    const isAtCharsetOrNamespaceFetch =
      /^@(?:font-face|namespace)\b/i.test(decoded) &&
      (fetchesOutsideStrings(decoded) || trimmed.includes('\\'));
    const valueFetches =
      fetchesOutsideStrings(withoutStrings(trimmed, true)) ||
      fetchesOutsideStrings(withoutStrings(decoded, true)) ||
      (trimmed.includes('\\') && /(?:url|image-set|src)\(/i.test(decoded));

    if (isAtImport || isAtCharsetOrNamespaceFetch || valueFetches) {
      strippedCount += 1;
      return true;
    }
    return false;
  });
  return { css: cleaned.replace(/;{2,}/g, ';').trim(), strippedCount };
}

/** Stable CSS selector hooks exposed to custom Council themes. */
export const THEME_CSS_HOOKS = [
  { selector: '[data-slot="sidebar"]', styles: 'app sidebar' },
  { selector: '[data-slot="sidebar-inner"]', styles: 'sidebar surface' },
  { selector: '[data-workspace-area="conversation"]', styles: 'chat timeline surface' },
  { selector: '.messages-timeline-scroll', styles: 'virtualized chat scroller' },
  { selector: '[data-timeline-row-kind]', styles: 'timeline row (message, work, divider)' },
  { selector: '[data-message-role="user"]', styles: 'user message row' },
  { selector: '[data-message-role="assistant"]', styles: 'assistant message row' },
  { selector: '.chat-markdown', styles: 'assistant markdown prose' },
  { selector: '[data-chat-composer-form]', styles: 'composer container' },
  { selector: '[data-slot="composer-host"]', styles: 'composer card' },
  { selector: '.composer-tiptap', styles: 'Tiptap composer text' },
  { selector: '[data-slot="right-panel"]', styles: 'research studio right panel' },
  { selector: '[data-slot="right-panel-tabs"]', styles: 'right panel tab strip' },
  { selector: '[data-slot="button"]', styles: 'button primitive' },
  { selector: '[data-slot="dialog-popup"]', styles: 'dialog modal surface' },
  { selector: '[data-slot="popover-popup"]', styles: 'popover surface' },
  { selector: '[data-slot="menu-popup"]', styles: 'menu dropdown surface' },
  { selector: '[data-slot="tooltip-popup"]', styles: 'tooltip surface' },
] as const;

let themeSheet: CSSStyleSheet | null = null;
let appliedCss = '';
const themeCssListeners = new Set<() => void>();

type RuleParent = Pick<CSSStyleSheet, 'cssRules' | 'deleteRule'>;

const isRuleParent = (rule: CSSRule): rule is CSSRule & RuleParent =>
  'cssRules' in rule &&
  'deleteRule' in rule &&
  (typeof CSSKeyframesRule === 'undefined' || !(rule instanceof CSSKeyframesRule));

function pendingLonghands(style: CSSStyleDeclaration): string[] {
  return Array.from({ length: style.length }, (_, index) => style.item(index)).filter(
    (property) => !property.startsWith('--') && style.getPropertyValue(property) === '',
  );
}

function parsedStyles(text: string): CSSStyleDeclaration[] {
  const styles: CSSStyleDeclaration[] = [];
  const collect = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if ('style' in rule && rule.style instanceof CSSStyleDeclaration) styles.push(rule.style);
      if ('cssRules' in rule && rule.cssRules) collect(rule.cssRules as CSSRuleList);
    }
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  collect(sheet.cssRules);
  return styles;
}

function pendingShorthandFetches(style: CSSStyleDeclaration, hiddenFetches: boolean): boolean {
  const pending = pendingLonghands(style);
  if (pending.length === 0) return false;
  const text = style.cssText;
  if (themeCssValueFetches(text)) return true;
  if (!hiddenFetches) return false;
  const shown = new Set(parsedStyles(`x{${text}}`).flatMap(pendingLonghands));
  return pending.some((longhand) => !shown.has(longhand));
}

function withoutFetchingShorthands(css: string): string {
  const preSanitized = sanitizeThemeCssText(css).css;
  return themeCssWithoutDeclarations(preSanitized, (candidate) =>
    [...parsedStyles(candidate), ...parsedStyles(`x{${candidate}}`)].some((style) =>
      pendingShorthandFetches(style, true),
    ),
  );
}

function stripDeclarations(rule: CSSRule): boolean {
  if (!('style' in rule) || !(rule.style instanceof CSSStyleDeclaration)) return false;
  for (let item = rule.style.length - 1; item >= 0; item -= 1) {
    const property = rule.style.item(item);
    if (themeCssValueFetches(rule.style.getPropertyValue(property))) {
      rule.style.removeProperty(property);
    }
  }
  if (pendingShorthandFetches(rule.style, false)) {
    for (const longhand of pendingLonghands(rule.style)) rule.style.removeProperty(longhand);
  }
  return true;
}

function stripFetches(parent: RuleParent): void {
  for (let index = parent.cssRules.length - 1; index >= 0; index -= 1) {
    const rule = parent.cssRules[index];
    if (!rule) continue;
    const hasStyle = stripDeclarations(rule);
    if (typeof CSSKeyframesRule !== 'undefined' && rule instanceof CSSKeyframesRule) {
      for (const frame of Array.from(rule.cssRules)) stripDeclarations(frame);
    } else if (isRuleParent(rule)) {
      stripFetches(rule);
    } else if (typeof CSSPropertyRule !== 'undefined' && rule instanceof CSSPropertyRule) {
      if (themeCssValueFetches(rule.initialValue ?? '')) parent.deleteRule(index);
    } else if (
      !hasStyle &&
      (typeof CSSLayerStatementRule === 'undefined' || !(rule instanceof CSSLayerStatementRule)) &&
      (typeof CSSNamespaceRule === 'undefined' || !(rule instanceof CSSNamespaceRule))
    ) {
      parent.deleteRule(index);
    }
  }
}

export function readAppliedThemeCss(): string {
  return themeSheet ? Array.from(themeSheet.cssRules, (rule) => rule.cssText).join('\n') : '';
}

export function subscribeThemeCss(listener: () => void): () => void {
  themeCssListeners.add(listener);
  return () => {
    themeCssListeners.delete(listener);
  };
}

/**
 * Parses custom theme CSS inside an adopted `CSSStyleSheet` and removes any rule or declaration
 * capable of fetching external resources (`@import`, `url()`, `image-set()`, `src()`, `@property`).
 */
export function applyThemeCss(css: string | undefined): void {
  if (typeof document === 'undefined' || typeof CSSStyleSheet === 'undefined') return;
  const next = css ?? '';
  if (next === appliedCss) return;
  if (!themeSheet) {
    themeSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, themeSheet];
  }
  try {
    themeSheet.replaceSync(withoutFetchingShorthands(next));
    stripFetches(themeSheet);
  } catch (error) {
    themeSheet.replaceSync('');
    appliedCss = '';
    for (const listener of themeCssListeners) listener();
    throw error;
  }
  appliedCss = next;
  for (const listener of themeCssListeners) listener();
}

export function resetAppliedThemeCss(): void {
  appliedCss = '';
  if (themeSheet) {
    themeSheet.replaceSync('');
    for (const listener of themeCssListeners) listener();
  }
}
