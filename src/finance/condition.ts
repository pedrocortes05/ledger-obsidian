/**
 * The alert rule condition language, shared with the training plugin:
 *
 *   payee ~ uber and amount >= 500 and days-ago <= 30
 *
 * Operators: = != < <= > >= ~ (contains), and, or, not, parentheses. Values:
 * numbers, bare words or quoted strings; string compares ignore case; a
 * missing field makes a comparison false. Pure.
 */

export type Level = 'bad' | 'warn' | 'info';

export class RuleError extends Error {}

// ------------------------------------------------------------------ parser

interface Tok { t: 'id' | 'num' | 'str' | 'op' | 'lp' | 'rp' | 'and' | 'or' | 'not'; v: string }

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '(') { out.push({ t: 'lp', v: c }); i++; continue; }
    if (c === ')') { out.push({ t: 'rp', v: c }); i++; continue; }
    const op = src.slice(i).match(/^(<=|>=|!=|=|<|>|~)/);
    if (op) { out.push({ t: 'op', v: op[1] }); i += op[1].length; continue; }
    if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new RuleError(`unclosed quote in "${src}"`);
      out.push({ t: 'str', v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    const num = src.slice(i).match(/^-?\d+(?:\.\d+)?(?![\w-])/);
    if (num) { out.push({ t: 'num', v: num[0] }); i += num[0].length; continue; }
    const word = src.slice(i).match(/^[A-Za-z_][\w-]*/);
    if (word) {
      const w = word[0];
      const lower = w.toLowerCase();
      out.push(lower === 'and' || lower === 'or' || lower === 'not' ? { t: lower, v: w } : { t: 'id', v: w });
      i += w.length;
      continue;
    }
    throw new RuleError(`unexpected "${c}" in "${src}"`);
  }
  return out;
}

export type Expr =
  | { k: 'and' | 'or'; a: Expr; b: Expr }
  | { k: 'not'; a: Expr }
  | { k: 'cmp'; field: string; op: string; value: string | number };

export function parseCondition(src: string): Expr {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const need = (t: Tok['t']) => {
    const tok = toks[p++];
    if (!tok || tok.t !== t) throw new RuleError(`expected ${t} near "${tok?.v ?? 'end'}" in "${src}"`);
    return tok;
  };
  const or = (): Expr => {
    let e = and();
    while (peek()?.t === 'or') { p++; e = { k: 'or', a: e, b: and() }; }
    return e;
  };
  const and = (): Expr => {
    let e = unary();
    while (peek()?.t === 'and') { p++; e = { k: 'and', a: e, b: unary() }; }
    return e;
  };
  const unary = (): Expr => {
    if (peek()?.t === 'not') { p++; return { k: 'not', a: unary() }; }
    if (peek()?.t === 'lp') { p++; const e = or(); need('rp'); return e; }
    const field = need('id').v.toLowerCase();
    const op = need('op').v;
    const tok = toks[p++];
    if (!tok || !['num', 'str', 'id'].includes(tok.t)) throw new RuleError(`expected a value after "${field} ${op}" in "${src}"`);
    return { k: 'cmp', field, op, value: tok.t === 'num' ? Number(tok.v) : tok.v };
  };
  const e = or();
  if (p < toks.length) throw new RuleError(`unexpected "${toks[p].v}" in "${src}"`);
  return e;
}

export type Fields = Record<string, unknown>;

export function test(e: Expr, f: Fields): boolean {
  switch (e.k) {
    case 'and': return test(e.a, f) && test(e.b, f);
    case 'or': return test(e.a, f) || test(e.b, f);
    case 'not': return !test(e.a, f);
    case 'cmp': {
      const raw = f[e.field];
      if (raw === undefined || raw === null || raw === '') return e.op === '!=';
      const n = typeof raw === 'number' ? raw : Number(raw);
      const isNum = typeof e.value === 'number' && Number.isFinite(n);
      if (e.op === '~') return String(raw).toLowerCase().includes(String(e.value).toLowerCase());
      if (isNum) {
        const v = e.value as number;
        return e.op === '=' ? n === v : e.op === '!=' ? n !== v : e.op === '<' ? n < v : e.op === '<=' ? n <= v : e.op === '>' ? n > v : n >= v;
      }
      const a = String(raw).toLowerCase();
      const b = String(e.value).toLowerCase();
      return e.op === '=' ? a === b : e.op === '!=' ? a !== b : e.op === '<' ? a < b : e.op === '<=' ? a <= b : e.op === '>' ? a > b : a >= b;
    }
  }
}

/** Fill {field} placeholders; {count} is the number of matches. */
export function message(tpl: string, f: Fields, count: number): string {
  return tpl.replace(/\{([\w-]+)\}/g, (_, key: string) => {
    if (key === 'count') return String(count);
    const v = f[key.toLowerCase()];
    if (v === undefined || v === null) return '?';
    return typeof v === 'number' ? String(Math.round(v * 10) / 10) : String(v);
  });
}
