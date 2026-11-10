/**
 * An account register: every transaction that posts to an account (or its
 * sub-accounts), with the amount that hit the account and a running
 * balance, like `ledger reg <account>`. Pure.
 *
 * Amounts are shown in the account's natural direction: money earned,
 * owed or contributed is positive for Income, Liabilities and Equity
 * (ledger stores those as negatives), as it is for Assets and Expenses.
 */

import { Metadata } from '../metadata';
import { EnhancedTransaction, getPostings, postingMetadata } from '../parser';
import { hasTag } from '../transaction-utils';
import { TxRow } from './model';

export interface RegisterRow extends TxRow {
  /** In a tag register: money received (the Income postings) and spent (the tagged Expenses postings). */
  received?: number;
  spent?: number;
  /** In a tag register: neither, e.g. a transfer; the tagged amount is shown but not counted. */
  other?: boolean;
  /** In the untagged register (!%event): the event note the transaction fell in. */
  event?: string;
  /** Amount that hit the account, in its natural direction. */
  amount: number;
  /** Running balance after this transaction, natural direction. */
  balance: number;
  commodity: string;
}

export interface Register {
  account: string;
  /** +1, or −1 for Income, Liabilities and Equity (shown flipped). */
  sign: 1 | -1;
  /** Newest first, within the period. */
  rows: RegisterRow[];
  /** Sum of the rows' amounts (the period's total). */
  total: number;
  /** Balance at the end of the period. */
  balance: number;
  /** Set for a tag register (%key=value): the period's received and spent, per commodity. */
  tag?: string;
  totals?: Record<string, { received: number; spent: number }>;
  /** Set for the untagged register (!%event): spending during recent trips with no event tag. */
  untagged?: boolean;
  /** Set for the pending register (!pending): transactions marked !, to clear once posted. */
  pending?: boolean;
}

export const under = (account: string, parent: string): boolean => account === parent || account.startsWith(`${parent}:`);

export const naturalSign = (account: string): 1 | -1 => (/^(Income|Liabilities|Equity)\b/.test(account) ? -1 : 1);

/** Every account and parent account in the list, e.g. Income:A:B gives Income, Income:A and Income:A:B. */
export function withParents(accounts: string[]): string[] {
  const out = new Set<string>();
  for (const a of accounts) {
    const parts = a.split(':');
    for (let i = 1; i <= parts.length; i++) out.add(parts.slice(0, i).join(':'));
  }
  return [...out];
}

export function register(
  transactions: EnhancedTransaction[],
  account: string,
  period: { from: string; to: string },
  reviewTag: string,
): Register {
  const sign = naturalSign(account);
  const matched: { tx: EnhancedTransaction; amount: number; commodity: string; counter: string }[] = [];
  for (const tx of transactions) {
    const posts = getPostings(tx);
    const mine = posts.filter((p) => under(p.dealiasedAccount, account));
    if (!mine.length) continue;
    // Dollars when the account was posted in dollars, else the first commodity.
    const usd = mine.flatMap((p) => p.amounts).filter((a) => a.commodity === '$');
    const amounts = usd.length ? usd : mine.flatMap((p) => p.amounts).filter((a) => a.commodity === (mine[0].amounts[0]?.commodity ?? ''));
    const others = posts.filter((p) => !under(p.dealiasedAccount, account));
    const real = others.filter((p) => p.virtual === '');
    const first = (real[0] ?? others[0])?.dealiasedAccount ?? '';
    matched.push({
      tx,
      amount: amounts.reduce((s, a) => s + a.quantity, 0) * sign,
      commodity: amounts[0]?.commodity ?? '$',
      counter: real.length > 1 ? `${first} +${real.length - 1}` : first,
    });
  }
  // Running balance in date order (file order within a day, like ledger).
  const ordered = matched.map((m, i) => ({ m, i })).sort((a, b) => a.m.tx.value.dateISO.localeCompare(b.m.tx.value.dateISO) || a.i - b.i);
  let running = 0;
  let endBalance = 0;
  const rows: RegisterRow[] = [];
  for (const { m } of ordered) {
    running += m.amount;
    const d = m.tx.value.dateISO;
    if (d < period.to) endBalance = running;
    if (d < period.from || d >= period.to) continue;
    rows.push({
      date: d,
      payee: m.tx.value.payee,
      amount: m.amount,
      account: m.counter,
      status: m.tx.value.status ?? '',
      unreviewed: hasTag(m.tx, reviewTag),
      tx: m.tx,
      balance: running,
      commodity: m.commodity,
    });
  }
  rows.reverse();
  return { account, sign, rows, total: rows.reduce((s, r) => s + r.amount, 0), balance: endBalance };
}

/** Identifies a transaction across reloads of an unchanged file (for marks). */
export const txKey = (tx: EnhancedTransaction): string => `${tx.block.firstLine}:${tx.block.block}`;

/** A tag query as ledger spells it: `%trip` (has the tag) or `%trip=Boston`. */
export interface TagQuery { key: string; value?: string }

export function parseTagQuery(q: string): TagQuery | undefined {
  const m = /^%\s*([^=\s]+)\s*(?:=\s*(.+))?$/.exec(q.trim());
  return m ? { key: m[1], value: m[2]?.trim() } : undefined;
}

/** A value for comparing: a link by the note it points to ([[A|alias]] and [[A#h]] are [[A]]), lower case. */
const norm = (v: string): string => (/^\s*\[\[([^\]|#]+)/.exec(v)?.[1] ?? v).trim().toLowerCase();

/** Tag names and values compare case-insensitively, links by their note. */
const tagMatches = (md: Metadata, q: TagQuery): boolean =>
  Object.entries(md).some(([k, v]) => k.toLowerCase() === q.key.toLowerCase() && (q.value === undefined || norm(v) === norm(q.value)));

/**
 * The transactions carrying a tag in the period, with both sides: what was
 * received (the transaction's Income postings) and what was spent (its tagged
 * Expenses postings — a tag on the transaction tags all its postings, a tag on
 * one posting only that one, like ledger). A project paid in kind (the client
 * buys you something) is both. Tagged rows with neither, like a transfer, are
 * shown but not counted. Totals are per commodity, so a trip in USD doesn't mix
 * with pesos. The running balance is the net (received − spent). Newest first.
 */
export function tagRegister(
  transactions: EnhancedTransaction[],
  query: string,
  period: { from: string; to: string },
  reviewTag: string,
): Register | undefined {
  const q = parseTagQuery(query);
  if (!q) return undefined;
  // Dollars when there are any, else the first commodity.
  const pick = (posts: ReturnType<typeof getPostings>) => {
    const amounts = posts.flatMap((p) => p.amounts);
    const usd = amounts.filter((a) => a.commodity === '$');
    const use = usd.length ? usd : amounts.filter((a) => a.commodity === (amounts[0]?.commodity ?? '$'));
    return { sum: use.reduce((s, a) => s + a.quantity, 0), commodity: use[0]?.commodity };
  };
  const totals: Record<string, { received: number; spent: number }> = {};
  const net: Record<string, number> = {};
  const rows: RegisterRow[] = [];
  const matched = transactions.map((tx, i) => ({ tx, i }))
    .filter(({ tx }) => tx.value.dateISO >= period.from && tx.value.dateISO < period.to)
    .sort((a, b) => a.tx.value.dateISO.localeCompare(b.tx.value.dateISO) || a.i - b.i);
  for (const { tx } of matched) {
    const posts = getPostings(tx);
    const tagged = posts.filter((p) => tagMatches(postingMetadata(tx, p), q));
    if (!tagged.length) continue;
    const spendPosts = tagged.filter((p) => under(p.dealiasedAccount, 'Expenses'));
    const incomePosts = posts.filter((p) => under(p.dealiasedAccount, 'Income'));
    const s = pick(spendPosts);
    const r = pick(incomePosts);
    const received = -r.sum;
    const spent = s.sum;
    const other = !spendPosts.length && !incomePosts.length;
    const o = other ? pick(tagged) : undefined;
    const commodity = s.commodity ?? r.commodity ?? o?.commodity ?? '$';
    if (!other) {
      const t2 = (totals[commodity] ??= { received: 0, spent: 0 });
      t2.received += received;
      t2.spent += spent;
      net[commodity] = (net[commodity] ?? 0) + received - spent;
    }
    const shown = spendPosts.length ? spendPosts : incomePosts.length ? posts.filter((p) => !under(p.dealiasedAccount, 'Income')) : tagged;
    rows.push({
      date: tx.value.dateISO,
      payee: tx.value.payee,
      amount: other ? o!.sum : received - spent,
      received: other ? undefined : received,
      spent: other ? undefined : spent,
      other,
      account: shown.length > 1 ? `${shown[0].dealiasedAccount} +${shown.length - 1}` : shown[0]?.dealiasedAccount ?? '',
      status: tx.value.status ?? '',
      unreviewed: hasTag(tx, reviewTag),
      tx,
      balance: net[commodity] ?? 0,
      commodity,
    });
  }
  rows.reverse();
  const label = `%${q.key}${q.value !== undefined ? `=${q.value}` : ''}`;
  const usd = totals['$'];
  return { account: label, sign: 1, rows, total: usd ? usd.received - usd.spent : 0, balance: usd ? usd.received - usd.spent : 0, tag: label, totals };
}

/** The filter that shows pendingRegister. */
export const PENDING = '!pending';

/**
 * Every transaction marked ! (pending at the bank), newest first, whatever
 * the period: the ones to check against the bank and clear once posted.
 * The amount is what the transaction moved (its positive $ postings).
 */
export function pendingRegister(transactions: EnhancedTransaction[], reviewTag: string): Register {
  const rows: RegisterRow[] = transactions
    .filter((tx) => tx.value.status === '!')
    .map((tx) => {
      const real = getPostings(tx).filter((p) => p.virtual === '');
      const out = real.filter((p) => p.amounts.some((a) => a.quantity > 0));
      const usd = out.flatMap((p) => p.amounts).filter((a) => a.commodity === '$' && a.quantity > 0);
      const use = usd.length ? usd : out.flatMap((p) => p.amounts).filter((a) => a.quantity > 0);
      return {
        date: tx.value.dateISO,
        payee: tx.value.payee,
        amount: use.reduce((t, a) => t + a.quantity, 0),
        account: out.length > 1 ? `${out[0].dealiasedAccount} +${out.length - 1}` : out[0]?.dealiasedAccount ?? '',
        status: '!',
        unreviewed: hasTag(tx, reviewTag),
        tx,
        balance: 0,
        commodity: use[0]?.commodity ?? '$',
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const total = rows.filter((r) => r.commodity === '$').reduce((t, r) => t + r.amount, 0);
  return { account: PENDING, sign: 1, rows, total, balance: total, pending: true };
}
