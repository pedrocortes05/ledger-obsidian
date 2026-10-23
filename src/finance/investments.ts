/**
 * Investment analytics written by Scripts/ledger/investments.py next to the
 * price database: performance against a benchmark, the peso/dollar split,
 * positions against targets, closed trades and years. The Python dashboard,
 * Obsidian and the terminal read the same file, so they agree; it is a vault
 * file, so mobile gets it too. Amounts are USD. Pure.
 */

export interface PeriodReturn {
  label: string;
  return: number | null; // %
  benchmark: number | null; // %
}

export interface SeriesPoint {
  date: string;
  value: number;
  invested: number;
  benchmark: number;
  rate: number;
}

export interface AnalyticsPosition {
  sym: string;
  qty: number;
  price: number;
  value: number;
  basis: number;
  weight: number; // % of holdings
  target: number | null;
  high52: number | null;
  drawdown: number | null; // % from the 52-week high, ≤ 0
  change: Record<'1D' | '1W' | '1M' | '1Y', number | null>;
}

export interface Trade {
  date: string;
  sym: string;
  qty: number;
  basis: number;
  proceeds: number;
  gain: number;
  return: number | null;
  days: number | null;
  bought: string | null;
  nowValue: number | null;
  sinceSold: number | null; // + = the shares are worth more now than they sold for
}

export type Window = '1D' | '1W' | '1M' | '3M' | 'YTD' | '1Y' | '3Y';
export const WINDOWS: Window[] = ['1D', '1W', '1M', '3M', 'YTD', '1Y', '3Y'];

export interface TickerEvent {
  date: string;
  type: 'buy' | 'sell' | 'out'; // out: spent or sent away, valued at market
  qty: number;
  price: number | null;
  amount: number;
}

/** A purchase still held: its shares, the price paid, and what they cost and are worth. */
export interface OpenLot {
  date: string;
  qty: number;
  price: number;
  cost: number;
  value: number;
}

/** What is held now and what it cost (open lots; commissions not included). */
export interface Holding {
  qty: number;
  cost: number;
  avg: number | null;
  value: number;
  gain: number;
  gainPct: number | null;
  lots: OpenLot[];
}

/** Your whole history with one ticker, in USD. */
export interface TickerMine {
  firstBuy: string;
  cost: number; // everything paid for it
  proceeds: number; // everything it brought back
  realized: number;
  unrealized: number;
  total: number; // proceeds + value now − cost
  totalPct: number | null;
  neverSold: number | null; // had every share bought been kept
  tradingEffect: number | null; // total − neverSold: what the selling (and rebuying) did
  benchGain: number; // the benchmark bought with each lot's money, held as long
  vsBenchmark: number;
  sales: number;
  buys: number;
  /** The shares held now, with their cost basis; null once sold out. */
  held?: Holding | null;
}

/** A ticker held, watched or once owned. Prices are in today's shares (split-adjusted). */
export interface Ticker {
  sym: string;
  status: 'held' | 'watch' | 'past';
  watch: boolean;
  qty: number;
  price: number | null;
  high52: number | null;
  drawdown: number | null;
  change: Record<Window, number | null>;
  series: [string, number][]; // weekly, three years
  events: TickerEvent[];
  mine: TickerMine | null;
}

export interface YearSummary {
  year: number;
  startValue: number;
  endValue: number;
  deposits: number;
  realized: number;
  dividends: number;
  withholding: number;
  commissions: number;
  return: number | null;
  benchmark: number | null;
}

export interface Signal {
  kind: 'drift' | 'dip';
  sym: string;
  level: 'bad' | 'warn' | 'info';
  message: string;
}

export interface Analytics {
  generated: string;
  today: string;
  benchmark: string;
  rate: number; // pesos per dollar
  config: { drift: number };
  summary: {
    value: number;
    valueMxn: number;
    invested: number;
    gain: number;
    gainPct: number | null;
    /** The gain split: realized (sales), unrealized (held vs cost), dividends after tax, fees, other. */
    gainParts?: Record<GainPart, number>;
    xirr: number | null;
    twr: number;
    benchValue: number;
    benchGain: number;
    benchXirr: number | null;
    vsBenchmark: number;
    mxn: { invested: number; gain: number; fromInvestments: number; fromCurrency: number };
    since: string;
  };
  periods: PeriodReturn[];
  series: SeriesPoint[];
  positions: AnalyticsPosition[];
  signals: Signal[];
  trades: Trade[];
  years: YearSummary[];
  tickers?: Ticker[];
  /** The benchmark's change over the same windows as Ticker.change. */
  benchChange?: Record<Window, number | null>;
}

export type GainPart = 'realized' | 'unrealized' | 'dividends' | 'fees' | 'other';
export const GAIN_PARTS: [GainPart, string][] = [['realized', 'realized'], ['unrealized', 'unrealized'], ['dividends', 'dividends'], ['fees', 'fees'], ['other', 'other']];

/** investments.json sits next to the price database. */
export const analyticsPath = (priceDb: string): string => priceDb.replace(/[^/]*$/, 'investments.json');

/** The file's content, or undefined when it is missing or not what investments.py writes. */
export function parseAnalytics(text: string | undefined): Analytics | undefined {
  if (!text) return undefined;
  try {
    const a = JSON.parse(text) as Analytics;
    if (!a?.summary || !Array.isArray(a.series) || !Array.isArray(a.trades)) return undefined;
    a.signals ??= [];
    a.positions ??= [];
    a.years ??= [];
    a.periods ??= [];
    a.tickers ??= [];
    return a;
  } catch {
    return undefined;
  }
}

/** +12.3% / −4.0% / — */
export const signedPct = (v: number | null | undefined, digits = 1): string => {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const n = Math.abs(v).toFixed(digits);
  return Number(n) === 0 ? `${n}%` : `${v >= 0 ? '+' : '−'}${n}%`;
};

/** +1,234 USD / −56 USD / — */
export const signedUsd = (v: number | null | undefined): string =>
  v === null || v === undefined || Number.isNaN(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.round(Math.abs(v)).toLocaleString('en-US')} USD`;

export const usd = (v: number): string => `${Math.round(v).toLocaleString('en-US')} USD`;

/** What selling earned against holding the same shares until today: + = selling was the better call. */
export const vsHolding = (trades: Trade[]): number =>
  trades.reduce((a, t) => a + (t.sinceSold === null ? 0 : -t.sinceSold), 0);
