/**
 * An account register: every transaction that posts to an account (or its
 * sub-accounts), with the amount that hit the account and a running
 * balance, like `ledger reg <account>`. Pure.
 *
 * Amounts are shown in the account's natural direction: money earned,
 * owed or contributed is positive for Income, Liabilities and Equity
 * (ledger stores those as negatives), as it is for Assets and Expenses.
 */

import { EnhancedTransaction, getPostings } from '../parser';
import { hasTag } from '../transaction-utils';
import { TxRow } from './model';

export interface RegisterRow extends TxRow {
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
