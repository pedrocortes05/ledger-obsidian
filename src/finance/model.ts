/**
 * Everything the finance dashboards show, from valued balances and flows
 * (valuation.ts), parsed transactions and budgets. Pure — no I/O, no DOM.
 *
 * Definitions follow Scripts/ledger/dashboard.py so the numbers agree:
 *   net worth = Assets + Liabilities (valued)
 *   liquid    = Assets:Banking + Assets:Cash − investment accounts
 *   burn      = expenses over the last 3 full months ÷ 3
 *   runway    = liquid ÷ burn
 */

import { EnhancedTransaction, getPostings } from '../parser';
import { hasTag } from '../transaction-utils';
import { BudgetBlock, budgetOn, budgetsIn, budgetStart } from './budgets';
import type { Analytics } from './investments';
import { FlowPosting, HistoryPoint, Position, Valued } from './valuation';

export interface FinanceConfig {
  /** Investment groups → accounts (market value, cost basis, allocation). */
  investments: Record<string, string[]>;
  /** Category groups → account prefixes; default: Expenses' second level. */
  categories?: Record<string, string[]>;
  liquid: string[];
  loans: string;
  /** Income accounts that are investment returns, not operating income. */
  investmentIncome: string[];
  reviewTag: string;
}

export const DEFAULT_CONFIG: FinanceConfig = {
  investments: {},
  liquid: ['Assets:Banking', 'Assets:Cash'],
  loans: 'Assets:Loans',
  investmentIncome: ['Income:Capital Gains', 'Income:Dividends'],
  reviewTag: 'unreviewed',
};

/** `Name=Account, Name=Account` → accounts by name; an account alone is named after its last part. */
export function parseInvestments(text: string): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const part of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const [, name, account] = /^(?:([^=]*)=)?(.*)$/.exec(part)!.map((x) => x?.trim());
    if (account) (groups[name || account.split(':').pop()!] ??= []).push(account);
  }
  return groups;
}

export const financeConfig = (settings: { investmentAccounts: string }): FinanceConfig =>
  ({ ...DEFAULT_CONFIG, investments: parseInvestments(settings.investmentAccounts) });

export type PeriodId = 'month' | 'last-month' | '3m' | 'ytd' | '12m' | 'all';
export const PERIODS: { id: PeriodId; label: string }[] = [
  { id: 'month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
  { id: '3m', label: '3 months' },
  { id: 'ytd', label: 'Year to date' },
  { id: '12m', label: '12 months' },
  { id: 'all', label: 'All time' },
];

export interface Period {
  id: PeriodId;
  label: string;
  from: string; // inclusive
  to: string; // exclusive
  months: number; // for budget scaling and averages
}

export interface Category {
  name: string;
  prefixes: string[];
  amount: number;
  budget?: number;
  avg3: number;
  share: number; // of period expenses
}

export interface BudgetLine {
  account: string;
  budget: number;
  spent: number;
  pace: number; // spent ÷ (budget × elapsed fraction of the month, or period)
  /** How far through its budgeted months the period is, when the period ends today; else unset. */
  elapsed?: number;
}

export interface MonthFlow {
  month: string; // YYYY-MM
  income: number;
  expenses: number;
}

export interface Holding {
  group: string;
  market: number;
  basis: number;
}

export interface Loan {
  name: string;
  account: string;
  amount: number; // + owed to you, − you owe
}

export interface TxRow {
  date: string;
  payee: string;
  amount: number; // largest absolute $ posting
  account: string; // the "other side" — expense/income account when there is one
  status: string;
  unreviewed: boolean;
  tx: EnhancedTransaction;
}

export interface FinanceModel {
  today: string;
  source: Valued['source'];
  netWorth: number;
  netWorthChange?: { since: string; amount: number; pct: number };
  liquid: number;
  invested: number;
  basis: number;
  liabilities: number;
  burn: number;
  runway?: number;
  period: Period;
  income: number;
  operatingIncome: number;
  expenses: number;
  saved: number;
  savingsRate?: number;
  categories: Category[];
  /** This month's budgets, whatever the period (alerts use these). */
  budgets: BudgetLine[];
  /** The budgets over the selected period: the budget in force each month, summed. */
  periodBudgets: BudgetLine[];
  cashflow: MonthFlow[];
  history: HistoryPoint[];
  holdings: Holding[];
  /** Per-commodity holdings across every investment group, largest first. */
  positions: Position[];
  /** Performance, trades and years from investments.json; undefined without it. */
  analytics?: Analytics;
  loans: Loan[];
  accounts: { account: string; amount: number }[];
  recent: TxRow[];
  unreviewed: TxRow[];
  /** Transactions marked ! (pending at the bank), newest first, any date. */
  pending: TxRow[];
  topExpenses: FlowPosting[];
  postings: FlowPosting[];
  transactions: EnhancedTransaction[];
}

// ------------------------------------------------------------------ dates

const pad = (n: number) => String(n).padStart(2, '0');
const ym = (y: number, m: number) => { const d = new Date(Date.UTC(y, m, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
const first = (y: number, m: number) => `${ym(y, m)}-01`;

export function periodOf(id: PeriodId, today: string): Period {
  const [y, m] = today.split('-').map(Number);
  const mi = m - 1;
  const label = PERIODS.find((p) => p.id === id)!.label;
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  switch (id) {
    case 'month': return { id, label, from: first(y, mi), to: tomorrow, months: 1 };
    case 'last-month': return { id, label, from: first(y, mi - 1), to: first(y, mi), months: 1 };
    case '3m': return { id, label, from: first(y, mi - 3), to: first(y, mi), months: 3 };
    case 'ytd': return { id, label, from: `${y}-01-01`, to: tomorrow, months: Math.max(1, mi + Number(today.slice(8)) / 30) };
    case '12m': return { id, label, from: first(y, mi - 12), to: first(y, mi), months: 12 };
    default: return { id, label, from: '0000-01-01', to: tomorrow, months: 12 };
  }
}

const inRange = (d: string, p: { from: string; to: string }) => d >= p.from && d < p.to;
/** An account under a prefix; a prefix starting with "=" matches that account exactly. */
const under = (account: string, prefix: string) =>
  prefix.startsWith('=') ? account === prefix.slice(1) : account === prefix || account.startsWith(`${prefix}:`);
const underAny = (account: string, prefixes: string[]) => prefixes.some((p) => under(account, p));

// ------------------------------------------------------------------ model

export function buildModel(
  valued: Valued,
  transactions: EnhancedTransaction[],
  budgets: BudgetBlock[],
  config: FinanceConfig,
  today: string,
  periodId: PeriodId = 'month',
): FinanceModel {
  const period = periodOf(periodId, today);
  const bal = valued.balances;
  const accounts = Object.entries(bal).map(([account, amount]) => ({ account, amount })).sort((a, b) => b.amount - a.amount);

  const netWorth = accounts.reduce((a, x) => a + x.amount, 0);
  const investAccounts = Object.values(config.investments).flat();
  const sumUnder = (rec: Record<string, number>, prefixes: string[]) => Object.entries(rec).filter(([a]) => underAny(a, prefixes)).reduce((s, [, v]) => s + v, 0);
  const invested = sumUnder(valued.market, investAccounts);
  const basis = Object.values(valued.basis).reduce((a, b) => a + b, 0);
  const liquid = accounts.filter((a) => underAny(a.account, config.liquid)).reduce((s, a) => s + a.amount, 0) - invested;
  const liabilities = accounts.filter((a) => under(a.account, 'Liabilities')).reduce((s, a) => s + a.amount, 0);

  const holdings: Holding[] = Object.entries(config.investments).map(([group, accs]) => ({
    group,
    market: sumUnder(valued.market, accs),
    basis: valued.basis[group] ?? 0,
  })).filter((h) => h.market || h.basis);

  const loans: Loan[] = accounts
    .filter((a) => a.account.startsWith(`${config.loans}:`) && Math.abs(a.amount) >= 0.5)
    .map((a) => ({ name: a.account.slice(config.loans.length + 1), account: a.account, amount: a.amount }))
    .sort((a, b) => b.amount - a.amount);

  // Flows: totals come from per-month balances (match `ledger bal -X $`);
  // individual postings are only for lists and rules.
  const posts = valued.postings;
  const [y, m] = today.split('-').map(Number);
  const monthsIn = (p: { from: string; to: string }) => valued.months.filter((x) => `${x.month}-01` >= p.from.slice(0, 8) + '01' && `${x.month}-01` < p.to);
  const totalsIn = (p: { from: string; to: string; id?: PeriodId }): { account: string; amount: number }[] =>
    p.id === 'all' ? Object.entries(valued.allTime).map(([account, amount]) => ({ account, amount })) : monthsIn(p);
  const sumIn = (rows: { account: string; amount: number }[], prefixes: string[]) => rows.filter((x) => underAny(x.account, prefixes)).reduce((s, x) => s + x.amount, 0);
  const last3 = { from: first(y, m - 1 - 3), to: first(y, m - 1) };
  const burn = sumIn(totalsIn(last3), ['Expenses']) / 3;

  const pRows = totalsIn(period);
  const income = -sumIn(pRows, ['Income']);
  const investmentIncome = -sumIn(pRows, config.investmentIncome);
  const expenses = sumIn(pRows, ['Expenses']);
  const pPosts = posts.filter((x) => inRange(x.date, period));
  const expensePosts = pPosts.filter((x) => under(x.account, 'Expenses'));

  // Categories: configured groups, else Expenses' second level.
  const allExpenseAccounts = [...new Set(valued.months.map((x) => x.account).filter((a) => under(a, 'Expenses')))];
  const groups: Record<string, string[]> = config.categories && Object.keys(config.categories).length
    ? config.categories
    : Object.fromEntries([...new Set(allExpenseAccounts.map((a) => a.split(':').slice(0, 2).join(':')))]
      // Postings straight to "Expenses" are their own bucket, not a prefix of everything.
      .map((a) => (a === 'Expenses' ? ['Uncategorized', ['=Expenses']] : [a.split(':')[1], [a]])));
  const monthBudget = budgetOn(budgets, today);
  const last3Rows = totalsIn(last3);
  const categories: Category[] = Object.entries(groups).map(([name, prefixes]) => {
    const amount = sumIn(pRows, prefixes);
    const budget = Object.entries(monthBudget).filter(([a]) => underAny(a, prefixes)).reduce((s, [, v]) => s + v, 0);
    return { name, prefixes, amount, budget: budget ? budget * period.months : undefined, avg3: sumIn(last3Rows, prefixes) / 3, share: expenses ? amount / expenses : 0 };
  }).filter((c) => Math.abs(c.amount) > 0.5 || c.budget).sort((a, b) => b.amount - a.amount);

  // Budgets this month, with pace against how far through the month we are.
  const month = periodOf('month', today);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const elapsed = Number(today.slice(8)) / daysInMonth;
  const budgetLines: BudgetLine[] = Object.entries(monthBudget).map(([account, budget]) => {
    const spent = sumIn(monthsIn(month), [account]);
    return { account, budget, spent, pace: budget > 0 && elapsed > 0 ? spent / (budget * elapsed) : 0 };
  }).sort((a, b) => b.spent / (b.budget || 1) - a.spent / (a.budget || 1));

  // The same over the selected period. Pace only when the period ends today: the share of
  // its budgeted months (from the first budget, to the end of this month) that has passed.
  const endsToday = period.to > today;
  const begin = budgetStart(budgets, period.from);
  const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
  const monthEnd = first(y, m);
  const periodElapsed = endsToday && begin <= today ? (days(begin, today) + 1) / days(begin, monthEnd) : undefined;
  const periodBudgets: BudgetLine[] = Object.entries(budgetsIn(budgets, period.from, period.to)).map(([account, budget]) => {
    const spent = sumIn(pRows, [account]);
    const pace = periodElapsed && budget > 0 ? spent / (budget * periodElapsed) : 0;
    return { account, budget, spent, pace, elapsed: periodElapsed };
  }).sort((a, b) => b.spent / (b.budget || 1) - a.spent / (a.budget || 1));

  // Cash flow, last 12 full months plus this one.
  const cashflow: MonthFlow[] = [];
  for (let i = 12; i >= 0; i--) {
    const key = ym(y, m - 1 - i);
    const rows = valued.months.filter((x) => x.month === key);
    cashflow.push({ month: key, income: -sumIn(rows, ['Income']), expenses: sumIn(rows, ['Expenses']) });
  }

  // Net worth change since the start of the period's first month (from history).
  const history = [...valued.history, { date: today, netWorth, invested }];
  let netWorthChange: FinanceModel['netWorthChange'];
  const ref = [...valued.history].reverse().find((h) => h.date < period.from) ?? valued.history[0];
  if (ref && ref.netWorth) netWorthChange = { since: ref.date, amount: netWorth - ref.netWorth, pct: (netWorth - ref.netWorth) / Math.abs(ref.netWorth) };

  // Transactions.
  const row = (tx: EnhancedTransaction): TxRow => {
    const ps = getPostings(tx).filter((p) => p.virtual === '');
    const flow = ps.find((p) => /^(Expenses|Income)\b/.test(p.dealiasedAccount)) ?? ps[0];
    const amount = flow ? flow.amounts.reduce((s, a) => s + (a.commodity === '$' ? a.quantity : 0), 0) || flow.amount : 0;
    return {
      date: tx.value.dateISO, payee: tx.value.payee, amount, account: flow?.dealiasedAccount ?? '',
      status: tx.value.status, unreviewed: hasTag(tx, config.reviewTag), tx,
    };
  };
  const sorted = [...transactions].sort((a, b) => b.value.dateISO.localeCompare(a.value.dateISO) || b.block.firstLine - a.block.firstLine);
  const recent = sorted.slice(0, 40).map(row);
  const unreviewed = sorted.filter((tx) => hasTag(tx, config.reviewTag)).map(row);
  // Marked ! (pending): still "en proceso" at the bank when written.
  const pending = sorted.filter((tx) => tx.value.status === '!').map(row);
  const topExpenses = [...expensePosts].sort((a, b) => b.amount - a.amount).slice(0, 8);

  return {
    today, source: valued.source,
    netWorth, netWorthChange, liquid, invested, basis, liabilities,
    burn, runway: burn > 0 ? liquid / burn : undefined,
    period, income, operatingIncome: income - investmentIncome, expenses,
    saved: income - expenses, savingsRate: income > 0 ? (income - expenses) / income : undefined,
    categories, budgets: budgetLines, periodBudgets, cashflow, history, holdings, positions: valued.positions ?? [], analytics: valued.analytics, loans, accounts,
    recent, unreviewed, pending, topExpenses, postings: posts, transactions,
  };
}
