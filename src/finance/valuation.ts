/**
 * Dollar valuation through ledger-cli, matching Scripts/ledger/dashboard.py:
 * every query runs `ledger -f <file> --price-db <prices> -X $ …` and only the
 * `$` part of an amount is read (a commodity without a price, e.g. EUR, stays
 * out — exactly what the Python dashboard does).
 *
 * The runner is injected so this file has no Node imports: the terminal
 * passes child_process, Obsidian desktop passes Electron's, and mobile (no
 * ledger binary) uses parserValuation() instead.
 */

import { EnhancedTransaction, getPostings } from '../parser';

/** Runs ledger with the base flags already applied; resolves stdout. */
export type Runner = (args: string[]) => Promise<string>;

export interface FlowPosting {
  date: string;
  payee: string;
  account: string;
  amount: number;
}

export interface HistoryPoint {
  date: string;
  netWorth: number;
  invested: number;
}

export interface MonthTotal {
  month: string; // YYYY-MM
  account: string;
  amount: number;
}

export interface Valued {
  /** Valued balance of every Assets/Liabilities account (each account's own postings). */
  balances: Record<string, number>;
  /** Market value of the non-cash holdings (stocks, crypto) in investment accounts. */
  market: Record<string, number>;
  /** Cost basis of those holdings per investment group (ledger -B). */
  basis: Record<string, number>;
  /** Income/Expenses per account per month, converted like `ledger bal -X $`. */
  months: MonthTotal[];
  /** Income/Expenses per account over all time. */
  allTime: Record<string, number>;
  /** Every Income/Expenses posting in $ (for lists and rules; totals use `months`). */
  postings: FlowPosting[];
  /** Month-end net worth and invested value, oldest first. */
  history: HistoryPoint[];
  /** "ledger" when exact, "parser" when estimated without ledger-cli. */
  source: 'ledger' | 'parser';
}

const RS = '\x1e';

/** "$-1,234.50" / "-$1,234.50" / "$1,234.50\n134.41 EUR" → the dollar part. */
export const dollars = (s: string): number | undefined => {
  const m = /(-?)\$(-?)([\d,]+(?:\.\d+)?)/.exec(s);
  if (!m) return undefined;
  const n = Number(m[3].replace(/,/g, ''));
  return m[1] === '-' || m[2] === '-' ? -n : n;
};

const records = (out: string): string[] =>
  out.split(RS).map((r) => r.replace(/^\n+/, '')).filter((r) => r.trim());

export const baseArgs = (ledgerFile: string, priceDb?: string): string[] =>
  ['-f', ledgerFile, ...(priceDb ? ['--price-db', priceDb] : []), '-X', '$'];

/**
 * Each account's own valued amount. `display_amount` with --flat excludes
 * children, so the rows sum to ledger's total (display_total would count a
 * parent's postings again in every child row).
 */
async function balances(run: Runner, accounts: string[], extra: string[] = [], flat = true): Promise<Record<string, number>> {
  const out = await run(['bal', ...accounts, ...extra, ...(flat ? ['--flat'] : []), '--no-total', '-F',
    `%(account)\t%(scrub(${flat ? 'display_amount' : 'display_total'}))${RS}`]);
  const result: Record<string, number> = {};
  for (const r of records(out)) {
    const tab = r.indexOf('\t');
    if (tab < 0) continue;
    const v = dollars(r.slice(tab + 1));
    if (v !== undefined) result[r.slice(0, tab).trim()] = v;
  }
  return result;
}

const sum = (o: Record<string, number>): number => Object.values(o).reduce((a, b) => a + b, 0);

export function monthEnds(today: string, months: number): string[] {
  const out: string[] = [];
  const [y, m] = today.split('-').map(Number);
  // The 1st of each of the last `months` months up to this one: with -e
  // (exclusive) each gives the end of the month before it.
  for (let i = months - 1; i >= 0; i--) {
    out.push(new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 10));
  }
  return out;
}

/** Holdings only: cash in a brokerage account is liquid, as in dashboard.py. */
export const HOLDINGS_LIMIT = ['--limit', 'commodity != "$" and commodity != "USD" and commodity != "EUR" and commodity != "MXN"'];

export async function valuate(run: Runner, groups: Record<string, string[]>, today: string, historyMonths = 18, flowMonths = 25): Promise<Valued> {
  const investmentAccounts = Object.values(groups).flat();
  const [bal, market, basis, allTime, reg]: [Record<string, number>, Record<string, number>, Record<string, number>, Record<string, number>, string] = await Promise.all([
    balances(run, ['Assets', 'Liabilities'], ['-V']),
    investmentAccounts.length ? balances(run, investmentAccounts, ['-V', ...HOLDINGS_LIMIT]) : Promise.resolve({}),
    Promise.resolve({}), // basis is per group, below
    balances(run, ['Income', 'Expenses']),
    run(['reg', 'Income', 'Expenses', '-F', `%(format_date(date,"%Y-%m-%d"))\t%(payee)\t%(account)\t%(scrub(display_amount))${RS}`]),
  ]);

  const postings: FlowPosting[] = [];
  for (const r of records(reg)) {
    const [date, payee, account, amount] = r.split('\t');
    if (!account || account.startsWith('<')) continue; // <Revalued>, <Adjustment>
    const v = dollars(amount ?? '');
    if (v !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date)) postings.push({ date, payee, account, amount: v });
  }

  // Cost basis per group: -B can't be split per account, so ask for each
  // group's total (depth 1 collapses everything into one row).
  const basisEntries = await Promise.all(Object.entries(groups).map(async ([g, accs]) => {
    const t = await balances(run, accs, ['-B', ...HOLDINGS_LIMIT, '--depth', '1'], false);
    return [g, Object.values(t).reduce((x, y) => x + y, 0)] as const;
  }));
  Object.assign(basis, Object.fromEntries(basisEntries));

  // Income/Expenses per month: one balance query each, so a period's total
  // equals `ledger bal -p <period> -X $` (conversion at today's prices).
  const firsts = monthEnds(today, flowMonths + 1); // first of each month, oldest first, up to this month
  const months: MonthTotal[] = [];
  for (let i = 0; i < firsts.length; i += 8) {
    const part = await Promise.all(firsts.slice(i, i + 8).map(async (f) => {
      const ym = f.slice(0, 7);
      const totals = await balances(run, ['Income', 'Expenses'], ['-p', ym.replace('-', '/')]);
      return Object.entries(totals).map(([account, amount]) => ({ month: ym, account, amount }));
    }));
    part.forEach((p) => months.push(...p));
  }

  // Month-end history; -e is exclusive, so the 1st of a month gives the previous month's end.
  const ends = monthEnds(today, historyMonths);
  const history: HistoryPoint[] = [];
  const chunk = 6;
  for (let i = 0; i < ends.length; i += chunk) {
    const part = await Promise.all(ends.slice(i, i + chunk).map(async (e) => {
      const [nw, inv] = await Promise.all([
        balances(run, ['Assets', 'Liabilities'], ['-V', '-e', e, '--depth', '1'], false),
        investmentAccounts.length ? balances(run, investmentAccounts, ['-V', '-e', e, ...HOLDINGS_LIMIT]) : Promise.resolve({}),
      ]);
      const prev = new Date(Date.parse(`${e}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
      return { date: prev, netWorth: sum(nw), invested: sum(inv) };
    }));
    history.push(...part);
  }
  return { balances: bal, market, basis, months, allTime, postings, history, source: 'ledger' };
}

/**
 * Without ledger-cli (mobile): only `$` amounts count and nothing is
 * revalued, so investment accounts show cost, not market. Clearly an
 * estimate; the UI says so.
 */
export function parserValuation(transactions: EnhancedTransaction[]): Valued {
  const balances: Record<string, number> = {};
  const postings: FlowPosting[] = [];
  const monthMap = new Map<string, number>();
  const allTime: Record<string, number> = {};
  for (const tx of transactions) {
    for (const p of getPostings(tx)) {
      if (p.virtual !== '') continue;
      const usd = p.amounts.filter((a) => a.commodity === '$').reduce((acc, a) => acc + a.quantity, 0);
      if (!usd) continue;
      const acc = p.dealiasedAccount;
      if (/^(Assets|Liabilities)\b/.test(acc)) balances[acc] = (balances[acc] ?? 0) + usd;
      if (/^(Income|Expenses)\b/.test(acc)) {
        postings.push({ date: tx.value.dateISO, payee: tx.value.payee, account: acc, amount: usd });
        const key = `${tx.value.dateISO.slice(0, 7)}\t${acc}`;
        monthMap.set(key, (monthMap.get(key) ?? 0) + usd);
        allTime[acc] = (allTime[acc] ?? 0) + usd;
      }
    }
  }
  const months = [...monthMap.entries()].map(([k, amount]) => { const [month, account] = k.split('\t'); return { month, account, amount }; });
  return { balances, market: {}, basis: {}, months, allTime, postings, history: [], source: 'parser' };
}
