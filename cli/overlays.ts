/**
 * Keyboard-driven overlays: the cards menu, a transaction's detail,
 * confirmations and the add-transaction form. Each renders lines for a width
 * and consumes keys; the app draws it over the dashboard.
 */

import { autofillFromPayee, buildTransactionText, FormContext, initialValues, validateValues, Values } from '../src/form-logic';
import { TxRow } from '../src/finance/model';
import { TransactionCache } from '../src/parser';
import { ISettings } from '../src/settings';
import { emptyTransaction, TxType } from '../src/transaction-utils';
import { CARDS, PRESETS, Visibility } from './cards';
import { money } from './panels';
import { bold, box, C, cut, dim, faint, fg, inverse, pad, shortDate } from './term';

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
  private items: ({ kind: 'preset'; id: string; label: string } | { kind: 'card'; id: typeof CARDS[number]['id']; label: string; key: string })[];

  constructor(private v: Visibility) {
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
    else if (/^[0-9]$/.test(k)) { const id = this.v.byKey(k); if (id) this.v.toggle(id); }
    return;
  }
}

// ------------------------------------------------------------------ confirm

export class Confirm implements Overlay {
  constructor(private title: string, private question: string[]) {}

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

export type DetailAction = 'review' | 'delete' | 'clone';

/** The transaction as written in the file, with its actions. */
export class TxDetail implements Overlay {
  action?: DetailAction;

  constructor(private row: TxRow) {}

  render(width: number): string[] {
    const w = Math.min(width, 96);
    const r = this.row;
    const text = r.tx.block.block.split('\n').map((l) => fg(C.text, l.replace(/\t/g, '    ')));
    const keys = [r.unreviewed ? 'v reviewed' : '', 'c copy as new', 'd delete', 'esc close'].filter(Boolean)
      .map((k) => { const [key, ...rest] = k.split(' '); return `${inverse(` ${key} `)} ${rest.join(' ')}`; }).join('  ');
    const head = `${bold(r.payee)}  ${dim(shortDate(r.date))}  ${money(r.account.startsWith('Income') ? -r.amount : r.amount, true)}${r.unreviewed ? `  ${fg(C.spent, '● unreviewed')}` : ''}`;
    return box('TRANSACTION', [head, dim(`line ${r.tx.block.firstLine + 1}`), '', ...text, '', keys], w);
  }

  key(k: string): KeyResult {
    if (k === ESC || k === 'q' || ENTER.includes(k)) return 'close';
    if (k === 'v' && this.row.unreviewed) this.action = 'review';
    else if (k === 'd') this.action = 'delete';
    else if (k === 'c') this.action = 'clone';
    else return;
    return 'submit';
  }
}

// ------------------------------------------------------------------ add form

type FieldId = 'type' | 'date' | 'payee' | 'amount' | 'account' | 'from' | 'note';
const TYPES: TxType[] = ['expense', 'income', 'transfer'];

const LABELS: Record<TxType, Record<'account' | 'from', string>> = {
  expense: { account: 'Category', from: 'Paid from' },
  income: { account: 'Deposit to', from: 'Income from' },
  transfer: { account: 'To', from: 'From' },
};

export interface AddInit {
  type?: TxType;
  payee?: string;
  amount?: string;
  account?: string;
  from?: string;
}

/**
 * Quick add: type, date, payee, amount, the two accounts and a note. Typing a
 * known payee fills the rest from its last transaction, like the Obsidian
 * form. Enter on the last field (or ctrl-s) shows the transaction as it will
 * be written, then saves.
 */
export class AddForm implements Overlay {
  private at: number;
  private f: Record<Exclude<FieldId, 'type'>, string>;
  private type: TxType;
  private pick = 0;
  private autofilled = '';
  private error = '';
  /** The text that will be written; set once validated. */
  text?: string;
  date = '';
  private reviewing = false;

  private readonly ids: FieldId[] = ['type', 'date', 'payee', 'amount', 'account', 'from', 'note'];

  constructor(private cache: TransactionCache, private settings: ISettings, today: string, init: AddInit = {}) {
    this.type = init.type ?? 'expense';
    this.f = { date: today, payee: init.payee ?? '', amount: init.amount ?? '', account: init.account ?? '', from: init.from ?? '', note: '' };
    this.at = init.payee ? 3 : 2;
    if (init.payee) this.autofill();
  }

  private get id(): FieldId {
    return this.ids[this.at];
  }

  private ctx(): FormContext {
    return { operation: 'new', settings: this.settings, txCache: this.cache, initialState: emptyTransaction };
  }

  /** Suggestions for the focused text field. */
  private suggestions(): string[] {
    const q = this.id === 'type' ? '' : this.f[this.id as Exclude<FieldId, 'type'>].toLowerCase();
    let pool: string[] = [];
    if (this.id === 'payee') pool = this.cache.payees;
    else if (this.id === 'account' || this.id === 'from') {
      const c = this.cache;
      const prefer = this.type === 'expense'
        ? (this.id === 'account' ? c.expenseAccounts : [...c.assetAccounts, ...c.liabilityAccounts])
        : this.type === 'income'
          ? (this.id === 'account' ? [...c.assetAccounts, ...c.liabilityAccounts] : c.incomeAccounts)
          : [...c.assetAccounts, ...c.liabilityAccounts];
      const set = new Set(prefer);
      const usable = c.accountsByUsage.filter((a) => !c.disallowedAccounts.includes(a));
      pool = [...usable.filter((a) => set.has(a)), ...usable.filter((a) => !set.has(a))];
    } else return [];
    if (!q) return pool.slice(0, 5);
    const words = q.split(/\s+/).filter(Boolean);
    const rank = (p: string) => { const l = p.toLowerCase(); return l === q ? 0 : l.startsWith(q) ? 1 : l.split(/[:\s]/).some((part) => part.startsWith(q)) ? 2 : 3; };
    return pool.filter((p) => { const l = p.toLowerCase(); return words.every((w) => l.includes(w)); })
      .map((p, i) => ({ p, i, r: rank(p) })).sort((a, b) => a.r - b.r || a.i - b.i).slice(0, 5).map((x) => x.p);
  }

  private autofill(): void {
    const payee = this.f.payee.trim();
    if (!payee || payee === this.autofilled) return;
    const base: Values = { ...initialValues(this.ctx()).values, payee };
    const hit = autofillFromPayee(base, payee, this.ctx());
    if (!hit) return;
    this.autofilled = hit.values.payee;
    this.f.payee = hit.values.payee;
    const real = hit.values.lines.filter((l) => l.virtual === '');
    if (!this.f.account && real[0]) this.f.account = real[0].account;
    if (!this.f.from && real.length > 1) this.f.from = real[real.length - 1].account;
    if (!this.f.amount && hit.values.total) this.f.amount = hit.values.total;
    this.type = hit.values.txType;
  }

  private move(d: 1 | -1): void {
    if (this.id === 'payee') this.autofill();
    this.at = (this.at + d + this.ids.length) % this.ids.length;
    this.pick = 0;
  }

  private build(): string | undefined {
    const ctx = this.ctx();
    const { values } = initialValues(ctx, {
      txType: this.type,
      date: this.f.date,
      payee: this.f.payee.trim(),
      amount: this.f.amount.trim() || undefined,
      account: this.f.account.trim(),
      from: this.f.from.trim(),
      comment: this.f.note.trim() || undefined,
    });
    const errors = validateValues(values, ctx);
    const first = Object.values(errors).find(Boolean);
    if (first) { this.error = first; return undefined; }
    if (!this.f.account.trim() || !this.f.from.trim()) { this.error = 'Both accounts are needed.'; return undefined; }
    this.date = values.date;
    return buildTransactionText(values, ctx, []);
  }

  render(width: number): string[] {
    const w = Math.min(width, 84);
    const inner = w - 4;
    const lines: string[] = [];
    if (this.reviewing && this.text) {
      lines.push(dim('This goes into the ledger file:'), '');
      lines.push(...this.text.split('\n').map((l) => fg(C.text, l)));
      lines.push('', `${inverse(' ↵ ')} save  ${inverse(' esc ')} back to the form`);
      return box('ADD TRANSACTION', lines, w);
    }
    const labels: Record<FieldId, string> = { type: 'Type', date: 'Date', payee: 'Payee', amount: 'Amount', account: LABELS[this.type].account, from: LABELS[this.type].from, note: 'Note' };
    for (let i = 0; i < this.ids.length; i++) {
      const id = this.ids[i];
      const focus = i === this.at;
      const label = pad(focus ? fg(C.accent, `▸ ${labels[id]}`) : dim(`  ${labels[id]}`), 14);
      let value: string;
      if (id === 'type') value = TYPES.map((t) => (t === this.type ? bold(fg(C.text, `[${t}]`)) : faint(` ${t} `))).join(' ');
      else {
        const v = this.f[id];
        value = v ? (focus ? `${v}${fg(C.accent, '▏')}` : v) : focus ? fg(C.accent, '▏') : faint('—');
        if (id === 'amount' && v) value += dim(` ${this.settings.currencySymbol}`);
      }
      lines.push(cut(`${label}${value}`, inner));
      if (focus && id !== 'type' && id !== 'date' && id !== 'amount' && id !== 'note') {
        const s = this.suggestions().filter((x) => x !== this.f[id]);
        s.slice(0, 4).forEach((x, k) => lines.push(cut(`${' '.repeat(14)}${k === this.pick % Math.max(1, s.length) ? fg(C.accent, `↳ ${x}`) : faint(`  ${x}`)}`, inner)));
      }
    }
    lines.push('');
    if (this.error) lines.push(fg(C.bad, this.error));
    lines.push(faint('↑↓ field · tab complete · ←→ type · ↵ next / review · ctrl-s review · esc cancel'));
    return box('ADD TRANSACTION', lines, w);
  }

  key(k: string): KeyResult {
    this.error = this.error && k.length === 1 ? '' : this.error;
    if (this.reviewing) {
      if (ENTER.includes(k) || k === 'y') return 'submit';
      if (k === ESC || k === 'n') this.reviewing = false;
      return;
    }
    if (k === ESC) return 'close';
    const review = () => {
      if (this.id === 'payee') this.autofill();
      const t = this.build();
      if (t) { this.text = t; this.reviewing = true; }
    };
    if (k === '\x13') { review(); return; } // ctrl-s
    if (k === UP || k === SHIFT_TAB) { this.move(-1); return; }
    if (k === DOWN) { this.move(1); return; }
    if (ENTER.includes(k)) {
      if (this.at === this.ids.length - 1) review(); else this.move(1);
      return;
    }
    if (this.id === 'type') {
      const i = TYPES.indexOf(this.type);
      if (k === LEFT || k === 'h') this.type = TYPES[(i + 2) % 3];
      else if (k === RIGHT || k === 'l' || k === ' ') this.type = TYPES[(i + 1) % 3];
      else if (k === TAB) this.move(1);
      return;
    }
    const id = this.id as Exclude<FieldId, 'type'>;
    if (k === TAB) {
      const exact = this.suggestions().find((x) => x.toLowerCase() === this.f[id].trim().toLowerCase());
      if (exact && this.pick === 0) { this.f[id] = exact; this.move(1); return; }
      const s = this.suggestions().filter((x) => x !== this.f[id]);
      if (s.length) { this.f[id] = s[this.pick % s.length]; this.pick = 0; if (id === 'payee') this.autofill(); } else this.move(1);
      return;
    }
    if (k === RIGHT) { this.pick++; return; }
    if (k === LEFT) { this.pick = Math.max(0, this.pick - 1); return; }
    if (BACKSPACE.includes(k)) { this.f[id] = this.f[id].slice(0, -1); this.pick = 0; return; }
    if (k === '\x15') { this.f[id] = ''; return; } // ctrl-u
    // Printable text, including pasted strings.
    if (!k.startsWith(ESC) && [...k].every((ch) => ch >= ' ')) {
      if (id === 'amount' && !/^[-\d.,+*/() ]*$/.test(k)) return;
      this.f[id] += k;
      this.pick = 0;
    }
    return;
  }
}
