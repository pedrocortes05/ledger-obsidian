/**
 * Events: transactions tagged `; event: [[Note]]` with the Obsidian note of
 * the event (a TaskNotes note tagged `event`). Pure — the callers read the
 * notes (the plugin from the metadata cache, the terminal app from disk).
 *
 * An event's dates are its `scheduled` day, through `due` when set, else
 * `scheduled` plus `timeEstimate` (TaskNotes minutes) when that's a day or
 * more — so a 5-day trip can be written either way.
 */

import { EnhancedTransaction, getPostings } from '../parser';
import type { FinanceAlert } from './alerts';
import { hasTag } from '../transaction-utils';
import { Register, RegisterRow, tagRegister } from './register';

export const EVENT_KEY = 'event';

export interface EventNote {
  name: string;
  /** First day, YYYY-MM-DD. */
  from: string;
  /** Day after the last one (exclusive). */
  to: string;
  /** The note's tags, lower case, without `#` (e.g. trip, race). */
  tags: string[];
}

const day = (v: unknown): string | undefined => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
};
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const span = (e: EventNote): number => Math.round((Date.parse(e.to) - Date.parse(e.from)) / 86400000);

/** An event note from its frontmatter, or undefined when it isn't one (no `event` tag or no date). */
export function eventNote(name: string, fm: Record<string, unknown> | undefined): EventNote | undefined {
  if (!fm) return undefined;
  const raw = fm['tags'];
  const tags = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : []).map((t) => String(t).replace(/^#/, '').toLowerCase()).filter(Boolean);
  if (!tags.includes(EVENT_KEY)) return undefined;
  const from = day(fm['scheduled']);
  if (!from) return undefined;
  const due = day(fm['due']);
  const minutes = Number(fm['timeEstimate']);
  const to = due && due >= from ? addDays(due, 1) : minutes >= 1440 ? addDays(from, Math.ceil(minutes / 1440)) : addDays(from, 1);
  return { name, from, to, tags };
}

/** The note a link points to: `[[A|alias]]` and `[[A#heading]]` give `A`. */
export const linkTarget = (value: string): string | undefined => /^\s*\[\[([^\]|#]+)/.exec(value)?.[1].trim();

/** Event notes a transaction is tagged with, on the transaction or any posting. */
export function txEvents(tx: EnhancedTransaction): string[] {
  const values = [tx.value.metadata, ...getPostings(tx).map((p) => p.metadata)]
    .flatMap((md) => Object.entries(md ?? {}).filter(([k]) => k.toLowerCase() === EVENT_KEY).map(([, v]) => v));
  return [...new Set(values.map(linkTarget).filter((x): x is string => !!x))];
}

/** Each event note named in the ledger, with how many transactions name it. */
export function eventUsage(transactions: EnhancedTransaction[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const tx of transactions) for (const e of txEvents(tx)) out.set(e, (out.get(e) ?? 0) + 1);
  return out;
}

/** Events tagged in the ledger whose note doesn't exist (renamed or deleted). */
export function brokenEvents(transactions: EnhancedTransaction[], exists: (name: string) => boolean): { name: string; count: number }[] {
  return [...eventUsage(transactions)].filter(([name]) => !exists(name)).map(([name, count]) => ({ name, count }));
}

/** Events happening on a date: multi-day ones (trips) first, then the shortest. */
export function eventsOn(notes: EventNote[], date: string): EventNote[] {
  const d = date.replace(/\//g, '-').slice(0, 10);
  return notes.filter((e) => e.from <= d && d < e.to).sort((a, b) => (span(b) > 1 ? 1 : 0) - (span(a) > 1 ? 1 : 0) || span(a) - span(b) || a.name.localeCompare(b.name));
}

/** Any event tag, even one that isn't a link (`; event: none` marks spending as not part of an event). */
const hasEventTag = (tx: EnhancedTransaction) =>
  [tx.value.metadata, ...getPostings(tx).map((p) => p.metadata)].some((md) => Object.keys(md ?? {}).some((k) => k.toLowerCase() === EVENT_KEY));

const spends = (tx: EnhancedTransaction) => getPostings(tx).some((p) => /^Expenses(:|$)/.test(p.dealiasedAccount));

/**
 * Spending during a multi-day event that has no event tag: likely forgotten.
 * Single-day events are left out (everyday spending happens on those days
 * too), as are events that started more than `days` ago. `; event: none`
 * (any event tag) marks a transaction as seen.
 */
export function untaggedDuring(transactions: EnhancedTransaction[], notes: EventNote[], today: string, days = 60): { note: EventNote; txs: EnhancedTransaction[] }[] {
  const since = addDays(today, -days);
  return notes
    .filter((e) => span(e) > 1 && e.from >= since && e.from <= today)
    .map((note) => ({ note, txs: transactions.filter((tx) => tx.value.dateISO >= note.from && tx.value.dateISO < note.to && spends(tx) && !hasEventTag(tx)) }))
    .filter((x) => x.txs.length);
}

export interface EventTotal {
  name: string;
  note?: EventNote;
  received: number;
  spent: number;
  count: number;
  /** First and last transaction dates. */
  first: string;
  last: string;
}

/** What each tagged event received and spent (dollars), newest first; only transactions in the period, when given. */
export function eventTotals(transactions: EnhancedTransaction[], notes: EventNote[], reviewTag = 'unreviewed', period = { from: '0000-01-01', to: '9999-12-31' }): EventTotal[] {
  const byName = new Map(notes.map((n) => [n.name, n]));
  const inPeriod = transactions.filter((tx) => tx.value.dateISO >= period.from && tx.value.dateISO < period.to);
  return [...eventUsage(inPeriod).keys()].map((name) => {
    const r = tagRegister(inPeriod, `%${EVENT_KEY}=[[${name}]]`, period, reviewTag)!;
    const usd = r.totals?.['$'] ?? { received: 0, spent: 0 };
    const dates = r.rows.map((x) => x.date).sort();
    return { name, note: byName.get(name), received: usd.received, spent: usd.spent, count: r.rows.length, first: dates[0] ?? '', last: dates[dates.length - 1] ?? '' };
  }).sort((a, b) => (b.note?.from ?? b.first).localeCompare(a.note?.from ?? a.first));
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;

/** Alerts: event tags pointing at a missing note, and recent trips with untagged spending. */
export function eventAlerts(transactions: EnhancedTransaction[], notes: EventNote[], exists: (name: string) => boolean, today: string): FinanceAlert[] {
  const out: FinanceAlert[] = [];
  for (const b of brokenEvents(transactions, exists)) {
    out.push({ level: 'warn', source: 'events', text: `${b.count} transaction${b.count > 1 ? 's' : ''} tagged [[${b.name}]], but that note doesn't exist (renamed?)` });
  }
  for (const u of untaggedDuring(transactions, notes, today)) {
    const last = addDays(u.note.to, -1);
    out.push({ level: 'info', source: 'events', text: `${u.note.name}: ${u.txs.length} untagged transaction${u.txs.length > 1 ? 's' : ''} on ${dm(u.note.from)}–${dm(last)}` });
  }
  return out;
}

/**
 * The transactions untaggedDuring finds, as a register (`!%event` in the
 * terminal app): what each spent, newest first, with the event it fell in.
 */
export function untaggedRegister(transactions: EnhancedTransaction[], notes: EventNote[], today: string, reviewTag = 'unreviewed'): Register {
  const rows: RegisterRow[] = [];
  for (const { note, txs } of untaggedDuring(transactions, notes, today)) {
    for (const tx of txs) {
      const spend = getPostings(tx).filter((p) => /^Expenses(:|$)/.test(p.dealiasedAccount));
      const usd = spend.flatMap((p) => p.amounts).filter((a) => a.commodity === '$');
      const use = usd.length ? usd : spend.flatMap((p) => p.amounts);
      rows.push({
        date: tx.value.dateISO,
        payee: tx.value.payee,
        amount: use.reduce((s, a) => s + a.quantity, 0),
        account: spend.length > 1 ? `${spend[0].dealiasedAccount} +${spend.length - 1}` : spend[0]?.dealiasedAccount ?? '',
        status: tx.value.status ?? '',
        unreviewed: hasTag(tx, reviewTag),
        tx,
        balance: 0,
        commodity: use[0]?.commodity ?? '$',
        event: note.name,
      });
    }
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  let run = 0;
  for (const r of [...rows].reverse()) if (r.commodity === '$') r.balance = run += r.amount;
  return { account: UNTAGGED, sign: 1, rows, total: run, balance: run, untagged: true };
}

/** The filter that shows untaggedRegister. */
export const UNTAGGED = `!%${EVENT_KEY}`;

/**
 * A transaction block with `; event: value` on the transaction: an existing
 * transaction-level event line is replaced, else one goes under the header.
 */
export function setEventTag(block: string, value: string): string {
  const lines = block.split('\n');
  const firstPosting = lines.findIndex((l, i) => i > 0 && /^\s+[^\s;]/.test(l));
  const end = firstPosting < 0 ? lines.length : firstPosting;
  const indent = (firstPosting >= 0 ? /^\s+/.exec(lines[firstPosting])?.[0] : undefined) ?? '    ';
  const at = lines.findIndex((l, i) => i > 0 && i < end && new RegExp(`^\\s*;\\s*${EVENT_KEY}\\s*:`, 'i').test(l));
  const line = `${indent}; ${EVENT_KEY}: ${value}`;
  if (at >= 0) lines[at] = line;
  else lines.splice(1, 0, line);
  return lines.join('\n');
}
