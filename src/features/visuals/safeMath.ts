/**
 * Pure, zero-eval recursive-descent math expression parser and evaluator.
 * Safely evaluates LLM-authored 2D/3D math expressions for Mafs, Function Plot validation,
 * and R3F parametric surfaces without ever calling `eval()` or `new Function()`.
 */

type TokenType = 'number' | 'ident' | 'op' | 'lparen' | 'rparen' | 'comma';

interface Token {
  type: TokenType;
  value: string;
}

type ExprNode =
  | { kind: 'num'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'unary'; op: '+' | '-'; arg: ExprNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: ExprNode; right: ExprNode }
  | { kind: 'call'; fn: string; args: ExprNode[] };

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  asin: (x) => Math.asin(x),
  acos: (x) => Math.acos(x),
  atan: (x) => Math.atan(x),
  atan2: (y, x) => Math.atan2(y, x),
  sinh: (x) => Math.sinh(x),
  cosh: (x) => Math.cosh(x),
  tanh: (x) => Math.tanh(x),
  exp: (x) => Math.exp(x),
  log: (x) => Math.log10(x),
  log10: (x) => Math.log10(x),
  log2: (x) => Math.log2(x),
  ln: (x) => Math.log(x),
  sqrt: (x) => Math.sqrt(x),
  cbrt: (x) => Math.cbrt(x),
  abs: (x) => Math.abs(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  round: (x) => Math.round(x),
  sign: (x) => Math.sign(x),
  pow: (a, b) => Math.pow(a, b),
  min: (...args) => Math.min(...args),
  max: (...args) => Math.max(...args),
};

const ALLOWED_CHARS = /^[0-9a-zA-Z_+\-*/^().,\s]+$/;

export function isSafeMathExpression(expr: string): boolean {
  const trimmed = expr.trim();
  if (!trimmed || trimmed.length > 180) return false;
  if (!ALLOWED_CHARS.test(trimmed)) return false;
  if (/__proto__|constructor|prototype|window|document|global|eval|function/i.test(trimmed)) {
    return false;
  }
  return true;
}

function tokenize(input: string): Token[] {
  const raw: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dots = 0;
      while (i < input.length && /[0-9.]/.test(input[i])) {
        if (input[i] === '.') dots += 1;
        if (dots > 1) throw new Error('Invalid number literal');
        numStr += input[i];
        i += 1;
      }
      raw.push({ type: 'number', value: numStr });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < input.length && /[a-zA-Z0-9_]/.test(input[i])) {
        ident += input[i];
        i += 1;
      }
      raw.push({ type: 'ident', value: ident.toLowerCase() });
      continue;
    }
    if ('+-*/^'.includes(ch)) {
      raw.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(') {
      raw.push({ type: 'lparen', value: ch });
      i += 1;
      continue;
    }
    if (ch === ')') {
      raw.push({ type: 'rparen', value: ch });
      i += 1;
      continue;
    }
    if (ch === ',') {
      raw.push({ type: 'comma', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`Unexpected character "${ch}"`);
  }

  // Insert implicit multiplication tokens (e.g. "2x" -> "2 * x", "2(x+1)" -> "2 * (x+1)", ")(" -> ")*(")
  const out: Token[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const cur = raw[idx];
    const prev = out[out.length - 1];
    if (prev) {
      const prevIsValue =
        prev.type === 'number' ||
        prev.type === 'rparen' ||
        (prev.type === 'ident' && !(prev.value in FUNCTIONS));
      const curStartsValue = cur.type === 'ident' || cur.type === 'lparen' || cur.type === 'number';
      if (prevIsValue && curStartsValue) {
        out.push({ type: 'op', value: '*' });
      }
    }
    out.push(cur);
  }
  return out;
}

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    const t = this.tokens[this.pos];
    if (!t) throw new Error('Unexpected end of expression');
    this.pos += 1;
    return t;
  }

  parse(): ExprNode {
    const node = this.parseAddSub();
    if (this.pos < this.tokens.length) {
      throw new Error(`Unexpected token "${this.tokens[this.pos].value}"`);
    }
    return node;
  }

  private parseAddSub(): ExprNode {
    let left = this.parseMulDiv();
    while (this.peek()?.type === 'op' && (this.peek()?.value === '+' || this.peek()?.value === '-')) {
      const op = this.consume().value as '+' | '-';
      const right = this.parseMulDiv();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMulDiv(): ExprNode {
    let left = this.parseUnary();
    while (this.peek()?.type === 'op' && (this.peek()?.value === '*' || this.peek()?.value === '/')) {
      const op = this.consume().value as '*' | '/';
      const right = this.parseUnary();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (this.peek()?.type === 'op' && (this.peek()?.value === '+' || this.peek()?.value === '-')) {
      const op = this.consume().value as '+' | '-';
      return { kind: 'unary', op, arg: this.parseUnary() };
    }
    return this.parsePower();
  }

  private parsePower(): ExprNode {
    const base = this.parsePrimary();
    if (this.peek()?.type === 'op' && this.peek()?.value === '^') {
      this.consume();
      // Right-associative power (e.g. -x^2 handled via unary above or 2^3^2)
      const exp = this.parseUnary();
      return { kind: 'binary', op: '^', left: base, right: exp };
    }
    return base;
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();
    if (!tok) throw new Error('Expected expression');

    if (tok.type === 'number') {
      this.consume();
      const val = Number(tok.value);
      if (!Number.isFinite(val)) throw new Error('Invalid number');
      return { kind: 'num', value: val };
    }

    if (tok.type === 'ident') {
      this.consume();
      if (this.peek()?.type === 'lparen') {
        if (!(tok.value in FUNCTIONS)) {
          throw new Error(`Unsupported function "${tok.value}"`);
        }
        this.consume(); // '('
        const args: ExprNode[] = [];
        if (this.peek()?.type !== 'rparen') {
          args.push(this.parseAddSub());
          while (this.peek()?.type === 'comma') {
            this.consume();
            args.push(this.parseAddSub());
          }
        }
        if (this.peek()?.type !== 'rparen') {
          throw new Error(`Missing closing parenthesis for ${tok.value}()`);
        }
        this.consume(); // ')'
        return { kind: 'call', fn: tok.value, args };
      }
      return { kind: 'var', name: tok.value };
    }

    if (tok.type === 'lparen') {
      this.consume();
      const inner = this.parseAddSub();
      if (this.peek()?.type !== 'rparen') {
        throw new Error('Missing closing parenthesis');
      }
      this.consume();
      return inner;
    }

    throw new Error(`Unexpected token "${tok.value}"`);
  }
}

function evalNode(node: ExprNode, scope: Record<string, number>): number {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'var': {
      if (Object.prototype.hasOwnProperty.call(scope, node.name)) {
        return scope[node.name];
      }
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, node.name)) {
        return CONSTANTS[node.name];
      }
      return Number.NaN;
    }
    case 'unary': {
      const v = evalNode(node.arg, scope);
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const l = evalNode(node.left, scope);
      const r = evalNode(node.right, scope);
      switch (node.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          return r === 0 ? Number.NaN : l / r;
        case '^':
          return Math.pow(l, r);
      }
    }
    case 'call': {
      const fn = FUNCTIONS[node.fn];
      if (!fn) return Number.NaN;
      const evaluatedArgs = node.args.map((a) => evalNode(a, scope));
      return fn(...evaluatedArgs);
    }
  }
}

export type CompiledMathFn = (scope: Record<string, number>) => number;

export function compileMathExpression(expr: string): CompiledMathFn | null {
  if (!isSafeMathExpression(expr)) return null;
  try {
    const tokens = tokenize(expr);
    if (tokens.length === 0) return null;
    const ast = new Parser(tokens).parse();
    return (scope: Record<string, number>) => {
      try {
        const res = evalNode(ast, scope);
        return Number.isFinite(res) ? res : Number.NaN;
      } catch {
        return Number.NaN;
      }
    };
  } catch {
    return null;
  }
}

export function evaluateMathExpression(expr: string, scope: Record<string, number>): number {
  const fn = compileMathExpression(expr);
  return fn ? fn(scope) : Number.NaN;
}
