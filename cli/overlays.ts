/**
 * Keyboard-driven overlays: the cards menu, a transaction's detail,
 * confirmations and the transaction editor. Each renders lines for a width
 * and consumes keys; the app draws it over the dashboard.
 */

import { EVENT_KEY, EventNote, eventsOn, linkTarget } from '../src/finance/events';
import { BudgetLine, TxRow } from '../src/finance/model';
import {
  accountSuggestions, autofillFromPayee, balancingAmount, buildTransactionText, FormContext, initialValues,
  lineLabel, linesAreUntouched, makeLine, makeMetaRow, metadataValueSuggestions, validateValues, Values,
} from '../src/form-logic';
import type { Operation } from '../src/modals';
import type { TransactionCache } from '../src/parser';
import { Commentline, EnhancedTransaction } from '../src/parser';
import { ISettings } from '../src/settings';
import { emptyTransaction, TxType } from '../src/transaction-utils';
import { CARDS, PRESETS, Visibility } from './cards';
import { compact, money, short } from './panels';
import { bold, box, C, cut, dim, faint, fg, inverse, pad, shortDate, vis } from './term';

export type KeyResult = 'close' | 'submit' | undefined;

export interface Overlay {
  render(width: number): string[];
  key(k: string): KeyResult;
}

const ENTER = ['\r', '\n'];
const ESC = '\x1b';
const UP = '\x1b[A';
const DOWN = '\x1b[B';
const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';
const TAB = '\t';
const SHIFT_TAB = '\x1b[Z';
const BACKSPACE = ['\x7f', '\b'];

// ------------------------------------------------------------------ cards menu

export class CardsMenu implements Overlay {
  private at = 0;
  private readonly items: ({ kind: 'preset'; id: string; label: string } | { kind: 'card'; id: typeof CARDS[number]['id']; label: string; key: string })[];

  constructor(private readonly v: Visibility) {
    this.items = [
      ...PRESETS.map((p) => ({ kind: 'preset' as const, id: p.id, label: p.label })),
      ...CARDS.map((c) => ({ kind: 'card' as const, id: c.id, label: c.label, key: c.key })),
    ];
  }

  render(width: number): string[] {
    const current = this.v.preset();
    const lines: string[] = [dim('Presets')];
    this.items.forEach((it, i) => {
      if (it.kind === 'card' && this.items[i - 1]?.kind === 'preset') lines.push('', dim('Cards'));
      const cursor = i === this.at ? fg(C.accent, '▸') : ' ';
      if (it.kind === 'preset') {
        lines.push(`${cursor} ${current === it.id ? fg(C.income, '●') : faint('○')} ${i === this.at ? bold(it.label) : it.label}`);
      } else {
        const on = this.v.has(it.id);
        lines.push(`${cursor} ${on ? fg(C.income, '■') : faint('□')} ${pad(i === this.at ? bold(it.label) : on ? it.label : dim(it.label), 22)}${it.key ? faint(`[${it.key}]`) : ''}`);
      }
    });
    lines.push('', faint('↑↓ move · space/↵ toggle or apply · p next preset · esc close'));
    return box('CARDS', lines, Math.min(width, 66));
  }

  key(k: string): KeyResult {
    if (k === ESC || k === 'm' || k === 'q') return 'close';
    if (k === UP || k === 'k') this.at = (this.at - 1 + this.items.length) % this.items.length;
    else if (k === DOWN || k === 'j' || k === TAB) this.at = (this.at + 1) % this.items.length;
    else if (k === ' ' || ENTER.includes(k)) {
      const it = this.items[this.at];
      if (it.kind === 'preset') this.v.apply(it.id); else this.v.toggle(it.id);
    } else if (k === 'p') this.v.cycle();
    else if (/^[0-9]$/.test(k)) this.v.toggleKey(k);
    return;
  }
}

// ------------------------------------------------------------------ confirm

export class Confirm implements Overlay {
  constructor(private readonly title: string, private readonly question: string[]) {}

  render(width: number): string[] {
    return box(this.title, [...this.question, '', faint('y yes · n / esc no')], Math.min(width, 80));
  }

  key(k: string): KeyResult {
    if (k === 'y' || k === 'Y') return 'submit';
    if (k === 'n' || k === 'N' || k === ESC || k === 'q') return 'close';
    return;
  }
}

// ------------------------------------------------------------------ detail

export type DetailAction = 'review' | 'edit' | 'raw' | 'delete' | 'clone';

/** The transaction as written in the file, with its actions. */
export class TxDetail implements Overlay {
  action?: DetailAction;

  constructor(private readonly row: TxRow) {}

  render(width: number): string[] {
    const w = Math.min(width, 96);
    const r = this.row;
    const text = r.tx.block.block.split('\n').map((l) => fg(C.text, l.replace(/\t/g, '    ')));
    const keys = [r.unreviewed ? 'v reviewed' : '', 'e edit', 'E in $EDITOR', 'c copy as new', 'd delete', 'esc close'].filter(Boolean)
      .map((k) => { const [key, ...rest] = k.split(' '); return `${inverse(` ${key} `)} ${rest.join(' ')}`; }).join('  ');
    const head = `${bold(r.payee)}  ${dim(shortDate(r.date))}  ${money(r.account.startsWith('Income') ? -r.amount : r.amount, true)}${r.unreviewed ? `  ${fg(C.spent, '● unreviewed')}` : ''}`;
    return box('TRANSACTION', [head, dim(`line ${r.tx.block.firstLine + 1}`), '', ...text, '', keys], w);
  }

  key(k: string): KeyResult {
    if (k === ESC || k === 'q' || ENTER.includes(k)) return 'close';
    if (k === 'v' && this.row.unreviewed) this.action = 'review';
    else if (k === 'e') this.action = 'edit';
    else if (k === 'E') this.action = 'raw';
    else if (k === 'd') this.action = 'delete';
    else if (k === 'c') this.action = 'clone';
    else return;
    return 'submit';
  }
}


// ------------------------------------------------------------------ transaction editor

type Field =
  | { kind: 'type' }
  | { kind: 'date' }
  | { kind: 'payee' }
  | { kind: 'account'; i: number }
  | { kind: 'amount'; i: number }
  | { kind: 'note' }
  | { kind: 'meta'; j: number };

const TYPES: TxType[] = ['expense', 'income', 'transfer'];

const same = (a: Field, b: Field): boolean =>
  a.kind === b.kind && (a as { i?: number }).i === (b as { i?: number }).i && (a as { j?: number }).j === (b as { j?: number }).j;

export interface QuickInit {
  type?: TxType;
  payee?: string;
}

/** Ranks matches: exact, prefix, a word or account segment starting with the query, then anything containing it. */
function rankMatches(pool: string[], query: string, n = 5): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return pool.slice(0, n);
  const words = q.split(/\s+/);
  const rank = (p: string) => { const l = p.toLowerCase(); return l === q ? 0 : l.startsWith(q) ? 1 : l.split(/[:\s]/).some((part) => part.startsWith(q)) ? 2 : 3; };
  return pool.filter((p) => { const l = p.toLowerCase(); return words.every((w) => l.includes(w)); })
    .map((p, i) => ({ p, i, r: rank(p) })).sort((a, b) => a.r - b.r || a.i - b.i).slice(0, n).map((x) => x.p);
}

/**
 * Adds, edits or copies a transaction with the plugin's own form logic, so
 * what it writes is what the Obsidian form would write: every posting
 * (splits and budget lines), tags and metadata, and a note on the first
 * posting. Postings, metadata lines and comments it doesn't touch are kept
 * as they were in the file.
 */
export class TxForm implements Overlay {
  private values: Values;
  private readonly leading: Commentline[];
  private at = 0;
  private pick = 0;
  private error = '';
  private autofilled = '';
  private reviewing = false;
  /** Raw text of each metadata row, so "key:" can be typed before its value. */
  private readonly metaText = new Map<number, string>();
  /** The text that will be written; set once validated. */
  text?: string;
  /** Event notes, so ctrl-e can tag the event happening on the transaction's date. */
  events: EventNote[] = [];

  constructor(private readonly cache: TransactionCache, private readonly settings: ISettings, readonly operation: Operation, readonly original?: EnhancedTransaction, init: QuickInit = {}) {
    const { values, leadingComments } = initialValues(this.ctx(), operation === 'new' ? { txType: init.type, payee: init.payee } : undefined);
    this.values = values;
    this.leading = leadingComments;
    for (const row of values.metadata) this.metaText.set(row.id, row.value ? `${row.key}: ${row.value}` : row.key);
    if (operation === 'new' && init.payee) {
      this.autofill();
      this.at = this.fields().findIndex((f) => f.kind === 'amount');
    } else if (operation === 'new') this.at = 2;
    else this.at = 3;
  }

  get date(): string {
    return this.values.date;
  }

  private ctx(): FormContext {
    return { operation: this.operation, settings: this.settings, txCache: this.cache, initialState: this.original ?? emptyTransaction };
  }

  private fields(): Field[] {
    const f: Field[] = [{ kind: 'type' }, { kind: 'date' }, { kind: 'payee' }];
    this.values.lines.forEach((_, i) => f.push({ kind: 'account', i }, { kind: 'amount', i }));
    f.push({ kind: 'note' });
    this.values.metadata.forEach((_, j) => f.push({ kind: 'meta', j }));
    return f;
  }

  private get field(): Field {
    const fs = this.fields();
    this.at = Math.max(0, Math.min(this.at, fs.length - 1));
    return fs[this.at];
  }

  private get(f: Field): string {
    const v = this.values;
    switch (f.kind) {
      case 'type': return v.txType;
      case 'date': return v.date;
      case 'payee': return v.payee;
      case 'account': return v.lines[f.i].account;
      case 'amount': return v.lines[f.i].amount;
      case 'note': return v.lines[0]?.comment ?? '';
      case 'meta': { const row = v.metadata[f.j]; return this.metaText.get(row.id) ?? row.key; }
    }
  }

  private set(f: Field, text: string): void {
    const v = this.values;
    switch (f.kind) {
      case 'type': return;
      case 'date': v.date = text; return;
      case 'payee': v.payee = text; return;
      case 'account': v.lines[f.i] = { ...v.lines[f.i], account: text }; return;
      case 'amount': v.lines[f.i] = { ...v.lines[f.i], amount: text, currency: v.lines[f.i].currency || v.currency }; return;
      case 'note': if (v.lines[0]) v.lines[0] = { ...v.lines[0], comment: text }; return;
      case 'meta': {
        const row = v.metadata[f.j];
        this.metaText.set(row.id, text);
        const c = text.indexOf(':');
        v.metadata[f.j] = { ...row, key: (c < 0 ? text : text.slice(0, c)).trim(), value: c < 0 ? '' : text.slice(c + 1).trim(), needsValue: false };
      }
    }
  }

  private suggestions(f: Field): string[] {
    const text = this.get(f);
    if (f.kind === 'payee') return rankMatches(this.cache.payees, text);
    if (f.kind === 'account') return rankMatches(accountSuggestions(this.values, f.i, this.cache), text);
    if (f.kind === 'meta') {
      const c = text.indexOf(':');
      if (c < 0) return rankMatches([...this.cache.metadataValues.keys()], text);
      const key = text.slice(0, c).trim();
      // Events on the transaction's date come first.
      const on = key.toLowerCase() === EVENT_KEY ? eventsOn(this.events, this.values.date).map((e) => `[[${e.name}]]`) : [];
      const values = [...new Set([...on, ...metadataValueSuggestions(this.cache, key).values])];
      return rankMatches(values, text.slice(c + 1)).map((v) => `${key}: ${v}`);
    }
    return [];
  }

  private autofill(): void {
    if (this.operation !== 'new') return;
    const payee = this.values.payee.trim();
    if (!payee || payee === this.autofilled || !linesAreUntouched(this.values)) return;
    const hit = autofillFromPayee(this.values, payee, this.ctx());
    if (!hit) return;
    this.autofilled = hit.values.payee;
    this.values = hit.values;
    for (const row of this.values.metadata) if (!this.metaText.has(row.id)) this.metaText.set(row.id, row.value ? `${row.key}: ${row.value}` : row.key);
  }

  private move(d: number): void {
    if (this.field.kind === 'payee') this.autofill();
    const n = this.fields().length;
    this.at = (this.at + d + n) % n;
    this.pick = 0;
  }

  /** Index of the posting under the cursor, if any. */
  private lineAt(): number | undefined {
    const f = this.field;
    return f.kind === 'account' || f.kind === 'amount' ? f.i : undefined;
  }

  private addLine(virtual: boolean): void {
    const v = this.values;
    const line = makeLine({ currency: v.currency, virtual: virtual ? '(' : '' });
    // Splits go before the last real posting (the paying account); budget lines at the end.
    const lastReal = v.lines.map((l, i) => (l.virtual === '' ? i : -1)).filter((i) => i >= 0).pop() ?? v.lines.length;
    const at = virtual ? v.lines.length : lastReal;
    v.lines = [...v.lines.slice(0, at), line, ...v.lines.slice(at)];
    this.at = this.fields().findIndex((f) => f.kind === 'account' && f.i === at);
  }

  private addMeta(): void {
    const row = makeMetaRow();
    this.values.metadata = [...this.values.metadata, row];
    this.metaText.set(row.id, '');
    this.at = this.fields().length - 1;
  }

  /** Tag the event on this date (trips first); again cycles to the next one. */
  private tagEvent(): void {
    const on = eventsOn(this.events, this.values.date);
    if (!on.length) { this.error = `No event note on ${this.values.date}.`; return; }
    const v = this.values;
    const at = v.metadata.findIndex((r) => r.key.toLowerCase() === EVENT_KEY);
    const current = at >= 0 ? linkTarget(v.metadata[at].value) : undefined;
    const i = current ? (on.findIndex((e) => e.name === current) + 1) % on.length : 0;
    const text = `${EVENT_KEY}: [[${on[i].name}]]`;
    if (at >= 0) { const row = v.metadata[at]; this.metaText.set(row.id, text); v.metadata[at] = { ...row, key: EVENT_KEY, value: `[[${on[i].name}]]`, needsValue: false }; }
    else { const row = { ...makeMetaRow(), key: EVENT_KEY, value: `[[${on[i].name}]]`, needsValue: false }; v.metadata = [...v.metadata, row]; this.metaText.set(row.id, text); }
  }

  private remove(): void {
    const f = this.field;
    const v = this.values;
    if (f.kind === 'meta') {
      v.metadata = v.metadata.filter((_, j) => j !== f.j);
    } else if (f.kind === 'account' || f.kind === 'amount') {
      if (v.lines.filter((l) => l.virtual === '').length <= 2 && v.lines[f.i].virtual === '') { this.error = 'A transaction needs at least two postings.'; return; }
      v.lines = v.lines.filter((_, i) => i !== f.i);
    }
  }

  private build(): string | undefined {
    const errors = validateValues(this.values, this.ctx());
    const first = Object.values(errors).find(Boolean);
    if (first) { this.error = first; return undefined; }
    return buildTransactionText(this.values, this.ctx(), this.leading);
  }

  render(width: number): string[] {
    const w = Math.min(width, 96);
    const inner = w - 4;
    const title = this.operation === 'modify' ? 'EDIT TRANSACTION' : this.operation === 'clone' ? 'COPY TRANSACTION' : 'ADD TRANSACTION';
    if (this.reviewing && this.text) {
      const lines = [dim(this.operation === 'modify' ? `Replaces the transaction at line ${(this.original?.block.firstLine ?? 0) + 1} with:` : 'This goes into the ledger file:'), ''];
      lines.push(...this.text.split('\n').map((l) => fg(C.text, l)));
      lines.push('', `${inverse(' ↵ ')} save  ${inverse(' esc ')} back to the form`);
      return box(title, lines, w);
    }
    const v = this.values;
    const fs = this.fields();
    const cur = this.field;
    const lw = 18;
    const lines: string[] = [];
    const row = (f: Field, label: string, value: string) => {
      const focus = same(f, cur);
      lines.push(cut(`${pad(focus ? fg(C.accent, `▸ ${label}`) : dim(`  ${label}`), lw)}${value}`, inner));
      if (focus && (f.kind === 'payee' || f.kind === 'account' || f.kind === 'meta')) {
        const s = this.suggestions(f).filter((x) => x !== this.get(f));
        s.slice(0, 4).forEach((x, k) => lines.push(cut(`${' '.repeat(lw)}${k === this.pick % Math.max(1, s.length) ? fg(C.accent, `↳ ${x}`) : faint(`  ${x}`)}`, inner)));
      }
    };
    const shown = (f: Field, placeholder = '—') => {
      const t = this.get(f);
      return same(f, cur) ? `${t}${fg(C.accent, '▏')}` : t || faint(placeholder);
    };
    for (const f of fs) {
      if (f.kind === 'type') row(f, 'Type', TYPES.map((t) => (t === v.txType ? bold(fg(C.text, `[${t}]`)) : faint(` ${t} `))).join(' '));
      else if (f.kind === 'date') row(f, 'Date', shown(f));
      else if (f.kind === 'payee') { row(f, 'Payee', shown(f)); lines.push(faint('─'.repeat(inner))); }
      else if (f.kind === 'account') {
        const l = v.lines[f.i];
        const label = lineLabel(v, f.i);
        row(f, label.length > lw - 3 ? label.slice(0, lw - 3) : label, `${l.virtual ? faint(l.virtual) : ''}${shown(f, 'account')}${l.virtual ? faint(l.virtual === '(' ? ')' : ']') : ''}`);
      } else if (f.kind === 'amount') {
        const l = v.lines[f.i];
        const bal = l.amount === '' ? balancingAmount(v, f.i, this.cache) : undefined;
        const value = l.amount === '' && !same(f, cur) ? faint(bal ? `${bal}  (balances)` : 'empty — balances') : `${shown(f)} ${dim(l.currency || v.currency)}`;
        row(f, '', `${faint('  ')}${value}`);
      } else if (f.kind === 'note') { lines.push(faint('─'.repeat(inner))); row(f, 'Note', shown(f, 'none')); }
      else row(f, f.j === 0 ? 'Tags & meta' : '', shown(f, 'tag, or key: value'));
    }
    if (!v.metadata.length) lines.push(`${' '.repeat(lw)}${faint('ctrl-t adds a tag or key: value')}`);
    const on = eventsOn(this.events, v.date);
    if (on.length && !v.metadata.some((r) => r.key.toLowerCase() === EVENT_KEY)) lines.push(`${' '.repeat(lw)}${fg(C.accent, `ctrl-e tags event: [[${on[0].name}]]${on.length > 1 ? ` (+${on.length - 1} more)` : ''}`)}`);
    lines.push('');
    if (this.error) lines.push(fg(C.bad, this.error));
    lines.push(faint('↑↓ field · tab complete · ←→ type · ctrl-n split · ctrl-b budget line · ctrl-t tag · ctrl-e event'));
    lines.push(faint('ctrl-d remove line/tag · ctrl-s or ↵ on the last field: review · esc cancel'));
    return box(title, lines, w);
  }

  key(k: string): KeyResult {
    if (this.reviewing) {
      if (ENTER.includes(k) || k === 'y') return 'submit';
      if (k === ESC || k === 'n') this.reviewing = false;
      return;
    }
    if (k.length === 1 || k === ESC) this.error = '';
    if (k === ESC) return 'close';
    const review = () => {
      if (this.field.kind === 'payee') this.autofill();
      const t = this.build();
      if (t) { this.text = t; this.reviewing = true; }
    };
    if (k === '\x13') { review(); return; } // ctrl-s
    if (k === '\x0e') { this.addLine(false); return; } // ctrl-n
    if (k === '\x02') { this.addLine(true); return; } // ctrl-b
    if (k === '\x14') { this.addMeta(); return; } // ctrl-t
    if (k === '\x05') { this.tagEvent(); return; } // ctrl-e
    if (k === '\x04') { this.remove(); return; } // ctrl-d
    if (k === UP || k === SHIFT_TAB) { this.move(-1); return; }
    if (k === DOWN) { this.move(1); return; }
    if (ENTER.includes(k)) {
      if (this.at === this.fields().length - 1) review(); else this.move(1);
      return;
    }
    const f = this.field;
    if (f.kind === 'type') {
      const i = TYPES.indexOf(this.values.txType);
      if (k === LEFT || k === 'h') this.values.txType = TYPES[(i + 2) % 3];
      else if (k === RIGHT || k === 'l' || k === ' ') this.values.txType = TYPES[(i + 1) % 3];
      else if (k === TAB) this.move(1);
      return;
    }
    const text = this.get(f);
    if (k === TAB) {
      const all = this.suggestions(f);
      const exact = all.find((x) => x.toLowerCase() === text.trim().toLowerCase());
      if (exact && this.pick === 0) { this.set(f, exact); this.move(1); return; }
      const s = all.filter((x) => x !== text);
      if (s.length) { this.set(f, s[this.pick % s.length]); this.pick = 0; if (f.kind === 'payee') this.autofill(); } else this.move(1);
      return;
    }
    if (k === RIGHT) { this.pick++; return; }
    if (k === LEFT) { this.pick = Math.max(0, this.pick - 1); return; }
    if (BACKSPACE.includes(k)) { this.set(f, text.slice(0, -1)); this.pick = 0; return; }
    if (k === '\x15') { this.set(f, ''); return; } // ctrl-u
    if (!k.startsWith(ESC) && [...k].every((ch) => ch >= ' ')) {
      if (f.kind === 'amount' && !/^[-\d.,]*$/.test(k)) return;
      this.set(f, text + k);
      this.pick = 0;
    }
    return;
  }
}

// ------------------------------------------------------------------ account picker

/** Pick an account (with completion), e.g. to filter the register or move postings. Enter on empty input clears. */
export class AccountPrompt implements Overlay {
  value: string;
  private pick = 0;

  /** allowNew: a full account typed with ":" is used as typed, even if it doesn't exist yet. */
  constructor(private readonly title: string, private readonly hint: string, private readonly pool: string[], initial = '', private readonly allowNew = false) {
    this.value = initial;
  }

  private matches(): string[] {
    return rankMatches(this.pool, this.value, 8);
  }

  render(width: number): string[] {
    const s = this.matches();
    const lines = [dim(this.hint), '', `${fg(C.accent, '▸')} ${this.value}${fg(C.accent, '▏')}`];
    s.forEach((x, k) => lines.push(k === this.pick % Math.max(1, s.length) ? fg(C.accent, `  ↳ ${x}`) : faint(`    ${x}`)));
    if (!s.length && this.value) lines.push(faint('    no matching account'));
    lines.push('', faint(this.allowNew ? 'type to search · ↑↓ choose · ↵ select (a full new account with ":" is used as typed) · esc cancel' : 'type to search · tab/↑↓ choose · ↵ select · esc cancel'));
    return box(this.title, lines, Math.min(width, 80));
  }

  key(k: string): KeyResult {
    const s = this.matches();
    if (k === ESC) return 'close';
    if (ENTER.includes(k)) {
      // Enter takes the highlighted match unless the text is already an exact account.
      const typed = this.value.trim();
      const exact = this.pool.find((a) => a.toLowerCase() === typed.toLowerCase());
      if (exact) this.value = exact;
      else if (typed && s.length && !(this.allowNew && typed.includes(':') && this.pick === 0)) this.value = s[this.pick % s.length];
      this.value = this.value.trim();
      return 'submit';
    }
    if (k === TAB || k === DOWN) { this.pick = (this.pick + 1) % Math.max(1, s.length); return; }
    if (k === SHIFT_TAB || k === UP) { this.pick = (this.pick - 1 + Math.max(1, s.length)) % Math.max(1, s.length); return; }
    if (BACKSPACE.includes(k)) { this.value = this.value.slice(0, -1); this.pick = 0; return; }
    if (k === '\x15') { this.value = ''; this.pick = 0; return; }
    if (!k.startsWith(ESC) && [...k].every((ch) => ch >= ' ')) { this.value += k; this.pick = 0; }
    return;
  }
}

// ------------------------------------------------------------------ budget picker

/** Pick one of the period's budgets to show its transactions. */
export class BudgetPicker implements Overlay {
  account = '';
  /** 'edit' when e was pressed: open the budget editor instead. */
  action: 'show' | 'edit' = 'show';
  private at = 0;

  constructor(private readonly budgets: BudgetLine[], private readonly label: string, current?: string) {
    this.at = Math.max(0, budgets.findIndex((b) => b.account === current));
  }

  render(width: number): string[] {
    const w = Math.min(width, 72);
    const nameW = Math.min(24, Math.max(...this.budgets.map((b) => short(b.account).length)) + 2);
    const barW = Math.max(8, w - 4 - nameW - 22);
    const lines = this.budgets.map((b, i) => {
      const frac = b.budget ? b.spent / b.budget : 0;
      const color = frac > 1 ? C.bad : b.pace > 1.2 ? C.spent : C.income;
      const full = Math.round(Math.min(1, frac) * barW);
      const bar = fg(color, '━'.repeat(full)) + faint('━'.repeat(barW - full));
      const name = i === this.at ? bold(short(b.account)) : short(b.account);
      return `${i === this.at ? fg(C.accent, '▸') : ' '} ${pad(name, nameW)}${bar} ${compact(b.spent)} ${faint(`/ ${compact(b.budget)}`)}`;
    });
    if (!this.budgets.length) lines.push(dim(`No budgets in ${this.label}. Add a "~ Monthly from YYYY/MM/DD" block with Expenses lines to the ledger.`));
    lines.push('', faint('↑↓ choose · ↵ show its transactions · e edit or add budgets · esc cancel'));
    return box('BUDGETS', lines, w, faint(this.label));
  }

  key(k: string): KeyResult {
    const n = Math.max(1, this.budgets.length);
    if (k === ESC || k === 'b' || k === 'q') return 'close';
    if (k === UP || k === 'k' || k === SHIFT_TAB) this.at = (this.at - 1 + n) % n;
    else if (k === DOWN || k === 'j' || k === TAB) this.at = (this.at + 1) % n;
    else if (ENTER.includes(k) && this.budgets.length) { this.account = this.budgets[this.at].account; return 'submit'; }
    else if (k === 'e') { this.action = 'edit'; return 'submit'; }
    return;
  }
}

// ------------------------------------------------------------------ budget editor

/**
 * Edit the monthly budgets from a date. Saving the same date as an existing
 * block replaces it; a new date adds a block, so earlier months keep theirs.
 */
export class BudgetEditor implements Overlay {
  from: string;
  private readonly rows: { account: string; amount: string }[];
  /** 0 is the date, then one per budget, then "add a budget". */
  private at = 1;
  private adding?: { q: string; pick: number };
  private error = '';

  constructor(current: Record<string, number>, from: string, private readonly pool: string[], private readonly starts: string[]) {
    this.from = from.replace(/-/g, '/');
    this.rows = Object.entries(current).map(([account, v]) => ({ account, amount: String(v) }));
  }

  /** The budgets to save, once valid: the start date (ISO) and account → monthly $. */
  result(): { from: string; lines: Record<string, number> } | string {
    const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(this.from.trim());
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31) return 'the date must be YYYY/MM/DD';
    const lines: Record<string, number> = {};
    for (const r of this.rows) {
      const v = Number(r.amount.replace(/,/g, ''));
      if (r.amount.trim() && (!Number.isFinite(v) || v < 0)) return `${short(r.account)}: not an amount`;
      if (v > 0) lines[r.account] = (lines[r.account] ?? 0) + v;
    }
    if (!Object.keys(lines).length) return 'add at least one budget';
    return { from: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, lines };
  }

  private replaces(): boolean {
    const r = this.result();
    return typeof r !== 'string' && this.starts.includes(r.from);
  }

  render(width: number): string[] {
    const w = Math.min(width, 76);
    const cur = (i: number) => (i === this.at && !this.adding ? fg(C.accent, '▸') : ' ');
    const caret = (i: number) => (i === this.at && !this.adding ? fg(C.accent, '▏') : '');
    const nameW = Math.min(40, Math.max(14, ...this.rows.map((r) => r.account.length)) + 2);
    const lines = [
      `${cur(0)} ${dim('from')} ${this.from}${caret(0)}`,
      faint(this.replaces() ? `    replaces the budgets that start ${this.from}` : `    a new set from ${this.from}; earlier months keep their budgets`),
      '',
      ...this.rows.map((r, k) => `${cur(k + 1)} ${pad(k + 1 === this.at ? bold(r.account) : r.account, nameW)}$${r.amount}${caret(k + 1)}${Number(r.amount) ? '' : faint('  (removed)')}`),
      `${cur(this.rows.length + 1)} ${fg(C.accent, '+ add a budget')}`,
    ];
    if (this.adding) {
      const s = rankMatches(this.pool, this.adding.q, 6);
      lines.push('', `  ${fg(C.accent, '▸')} ${this.adding.q}${fg(C.accent, '▏')}`);
      s.forEach((x, k) => lines.push(k === this.adding!.pick % Math.max(1, s.length) ? fg(C.accent, `    ↳ ${x}`) : faint(`      ${x}`)));
    }
    if (this.error) lines.push('', fg(C.bad, this.error));
    lines.push('', faint(this.adding
      ? 'type an account · ↑↓ choose · ↵ add · esc back'
      : '↑↓ move · type date or amount · x remove · ctrl-n add · ↵ save · esc'));
    lines.push(faint('A set replaces the earlier one from its date: list every budget.'));
    return box('EDIT BUDGETS', lines, w);
  }

  key(k: string): KeyResult {
    this.error = '';
    if (this.adding) return this.keyAdding(k);
    const last = this.rows.length + 1;
    if (k === ESC) return 'close';
    if (k === UP || k === SHIFT_TAB) { this.at = (this.at - 1 + last + 1) % (last + 1); return; }
    if (k === DOWN || k === TAB) { this.at = (this.at + 1) % (last + 1); return; }
    if (k === '\x0e' || (this.at === last && (ENTER.includes(k) || /^[\w:]$/.test(k)))) {
      this.adding = { q: /^[\w:]$/.test(k) ? k : '', pick: 0 };
      return;
    }
    if (ENTER.includes(k)) {
      const r = this.result();
      if (typeof r === 'string') { this.error = r; return; }
      return 'submit';
    }
    const edit = (s: string, allowed: RegExp): string => (BACKSPACE.includes(k) ? s.slice(0, -1) : k === '\x15' ? '' : allowed.test(k) ? s + k : s);
    if (this.at === 0) this.from = edit(this.from, /^[\d/-]$/).replace(/-/g, '/');
    else if (k === 'x') this.rows[this.at - 1].amount = '0';
    else this.rows[this.at - 1].amount = edit(this.rows[this.at - 1].amount, /^[\d.,]$/);
    return;
  }

  private keyAdding(k: string): KeyResult {
    const a = this.adding!;
    const s = rankMatches(this.pool, a.q, 6);
    if (k === ESC) { this.adding = undefined; return; }
    if (k === TAB || k === DOWN) { a.pick = (a.pick + 1) % Math.max(1, s.length); return; }
    if (k === SHIFT_TAB || k === UP) { a.pick = (a.pick - 1 + Math.max(1, s.length)) % Math.max(1, s.length); return; }
    if (ENTER.includes(k)) {
      const typed = a.q.trim();
      const exact = this.pool.find((x) => x.toLowerCase() === typed.toLowerCase());
      // As in AccountPrompt: the highlighted match, unless a full new account was typed and nothing chosen.
      const account = exact ?? (s.length && !(typed.includes(':') && a.pick === 0) ? s[a.pick % s.length] : typed);
      if (!account) return;
      if (!account.startsWith('Expenses')) { this.error = 'budgets are for Expenses accounts'; return; }
      const existing = this.rows.findIndex((r) => r.account === account);
      if (existing >= 0) this.at = existing + 1;
      else { this.rows.push({ account, amount: '' }); this.at = this.rows.length; }
      this.adding = undefined;
      return;
    }
    if (BACKSPACE.includes(k)) { a.q = a.q.slice(0, -1); a.pick = 0; return; }
    if (k === '\x15') { a.q = ''; a.pick = 0; return; }
    if (!k.startsWith(ESC) && [...k].every((ch) => ch >= ' ')) { a.q += k; a.pick = 0; }
    return;
  }
}

// ------------------------------------------------------------------ set aside

export interface SetAsideRow {
  account: string;
  /** The account's own balance: what's free in it. */
  free: number;
  /** Already set aside from it, per goal. */
  aside: Record<string, number>;
}

/**
 * Set money aside for a goal (or take it back with a negative amount): one
 * amount per account, never more than what's free in it, never taking back
 * more than is set aside from it.
 */
export class SetAsideOverlay implements Overlay {
  goal: string;
  private at = 0;
  private readonly amounts = new Map<string, string>();
  error = '';

  constructor(private readonly goals: string[], private readonly rows: SetAsideRow[]) {
    this.goal = goals[0] ?? '';
  }

  /** The amounts to write (non-zero), or an error. */
  result(): Record<string, number> | string {
    if (!this.goal) return 'No goals yet: add goals: to the Alerts note';
    const out: Record<string, number> = {};
    for (const r of this.rows) {
      const raw = (this.amounts.get(r.account) ?? '').replace(/,/g, '');
      if (!raw || raw === '-') continue;
      const v = Number(raw);
      if (!Number.isFinite(v)) return `${r.account}: not an amount`;
      if (v > r.free + 0.005) return `${r.account}: only ${money(r.free, true)} is free`;
      if (-v > (r.aside[this.goal] ?? 0) + 0.005) return `${r.account}: only ${money(r.aside[this.goal] ?? 0, true)} is set aside for ${this.goal}`;
      if (Math.abs(v) >= 0.005) out[r.account] = v;
    }
    if (!Object.keys(out).length) return 'Type an amount for at least one account';
    return out;
  }

  render(width: number): string[] {
    // The whole account (without Assets:), so accounts with the same last part are told apart.
    const name = (a: string) => a.replace(/^Assets:/, '');
    const nameW = Math.min(48, Math.max(20, ...this.rows.map((r) => name(r.account).length)) + 2);
    const w = Math.min(width, nameW + 52);
    const inner = w - 4;
    const lines = [
      `${this.at === 0 ? fg(C.accent, '▸') : ' '} ${dim('Goal')}  ${this.goals.length ? this.goals.map((g) => (g === this.goal ? inverse(` ${g} `) : dim(` ${g} `))).join('') : fg(C.bad, 'none — add goals: to the Alerts note')}`,
      '',
      faint(`  ${pad('Account', nameW)}${'free'.padStart(14)}${'set aside'.padStart(14)}${'amount'.padStart(16)}`),
    ];
    this.rows.forEach((r, i) => {
      const sel = this.at === i + 1;
      const amt = this.amounts.get(r.account) ?? '';
      const shown = sel ? `${amt}${fg(C.accent, '▏')}` : amt || faint('—');
      lines.push(`${sel ? fg(C.accent, '▸') : ' '} ${pad(sel ? bold(name(r.account)) : name(r.account), nameW)}${money(r.free, true).padStart(14)}${faint(money(r.aside[this.goal] ?? 0, true).padStart(14))}${' '.repeat(Math.max(1, 16 - vis(shown)))}${shown}`);
    });
    const res = this.result();
    if (typeof res !== 'string') {
      const total = Object.values(res).reduce((s, v) => s + v, 0);
      lines.push('', `  ${total >= 0 ? 'set aside' : 'take back'} ${bold(money(Math.abs(total), true))} ${dim(`for ${this.goal}`)}`);
    }
    if (this.error) lines.push('', fg(C.bad, this.error));
    lines.push('', faint('↑↓ move · ←→ goal · type an amount (- takes it back) · ↵ review · esc cancel'));
    return box('SET ASIDE', lines.map((l) => cut(l, inner)), w);
  }

  key(k: string): KeyResult {
    this.error = '';
    const n = this.rows.length + 1;
    if (k === ESC) return 'close';
    if (k === UP || k === SHIFT_TAB) { this.at = (this.at - 1 + n) % n; return; }
    if (k === DOWN || k === TAB) { this.at = (this.at + 1) % n; return; }
    if (k === LEFT || k === RIGHT) {
      const i = this.goals.indexOf(this.goal);
      if (this.goals.length) this.goal = this.goals[(i + (k === LEFT ? -1 : 1) + this.goals.length) % this.goals.length];
      return;
    }
    if (ENTER.includes(k)) {
      const r = this.result();
      if (typeof r === 'string') { this.error = r; return; }
      return 'submit';
    }
    if (this.at === 0) return;
    const acc = this.rows[this.at - 1].account;
    const cur = this.amounts.get(acc) ?? '';
    if (BACKSPACE.includes(k)) this.amounts.set(acc, cur.slice(0, -1));
    else if (k === '\x15') this.amounts.set(acc, '');
    else if (/^[\d.,-]+$/.test(k)) this.amounts.set(acc, (cur + k).replace(/(?!^)-/g, ''));
    return;
  }
}
