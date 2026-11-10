/** Dashboard panels: each renders the model as a box `width` columns wide. */

import { FinanceAlert } from '../src/finance/alerts';
import type { Goal } from '../src/finance/goals';
import { FinanceModel, TxRow } from '../src/finance/model';
import { GAIN_PARTS, signedPct, signedUsd, Ticker, usd, vsHolding, WINDOWS } from '../src/finance/investments';
import { Register, txKey } from '../src/finance/register';
import { bar, BLOCKS, bold, box, C, cut, dayMonth, dim, faint, fg, inverse, pad, padStart, PALETTE, RGB, sparkline, vis } from './term';

export interface Ctx {
  m: FinanceModel;
  alerts: FinanceAlert[];
  /** Rows of the transactions card, in display order. */
  rows: TxRow[];
  selected: number;
  /** Set when the transactions card is filtered to one account. */
  register?: Register;
  /** txKey()s of marked transactions. */
  marked: Set<string>;
  /** Set when the register is a budget: its limit for the period. */
  budget?: { account: string; limit: number };
  /** Savings goals from the Alerts note, with what's set aside. */
  goals: Goal[];
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const money = (n: number, cents = false): string =>
  `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 })}`;
export const compact = (n: number): string => {
  const a = Math.abs(n);
  const s = n < 0 ? '−' : '';
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${s}$${(a / 1e3).toFixed(1)}k`;
  return money(n);
};
const pct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}%`;
/** Share/coin quantity: whole numbers bare, fractions up to 4 places. */
const qty = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 });
export const short = (a: string) => a.split(':').slice(-1)[0];
const leaf2 = (a: string) => a.split(':').slice(-2).join(':');

/** Left text and right text on one line of width w. */
const spread = (left: string, right: string, w: number) => `${pad(left, w - vis(right))}${right}`;

/** Months of "usual" spending to compare against: this month counts only the days gone. */
export const usualMonths = (m: FinanceModel): number => {
  if (m.period.id !== 'month') return m.period.months;
  const [y, mo, d] = m.today.split('-').map(Number);
  return d / new Date(Date.UTC(y, mo, 0)).getUTCDate();
};

// ------------------------------------------------------------------ hero

export function heroBox(c: Ctx, w: number): string[] {
  const m = c.m;
  const inner = w - 4;
  const ch = m.netWorthChange;
  const change = ch ? fg(ch.amount >= 0 ? C.income : C.bad, `${ch.amount >= 0 ? '▲' : '▼'} ${money(Math.abs(ch.amount))} ${pct(ch.pct)} since ${dayMonth(ch.since)}`) : '';
  const runway = m.runway ?? 0;
  const rc = runway < 3 ? C.bad : runway < 6 ? C.spent : C.income;
  const lines = [
    spread(`${bold(fg(C.text, money(m.netWorth)))}  ${change}`, m.source === 'ledger' ? '' : fg(C.spent, 'estimate · $ only'), inner),
    sparkline(m.history.map((h) => h.netWorth).slice(-Math.min(inner, 36)), C.income),
    '',
    spread(`${dim('runway')} ${bold(fg(rc, m.runway !== undefined ? `${m.runway.toFixed(1)} mo` : '—'))} ${bar(runway / 6, 12, rc)}`, `${dim('burn')} ${compact(m.burn)}${dim('/mo')}`, inner),
    spread(`${dim('liquid')} ${bold(compact(m.liquid))}   ${dim('invested')} ${bold(compact(m.invested))} ${m.basis ? fg(m.invested >= m.basis ? C.income : C.bad, pct((m.invested - m.basis) / m.basis)) : ''}`,
      m.liabilities ? `${dim('liabilities')} ${compact(m.liabilities)}` : '', inner),
  ];
  return box('BALANCE SHEET', lines, w);
}

// ------------------------------------------------------------------ alerts

const ICON: Record<string, [string, RGB]> = { bad: ['✗', C.bad], warn: ['!', C.spent], info: ['i', C.muted] };

export function alertsBox(c: Ctx, w: number, n: number): string[] {
  const inner = w - 4;
  const lines = c.alerts.length ? c.alerts.slice(0, n).map((a) => {
    const [i, col] = ICON[a.level];
    return spread(`${fg(col, i)} ${a.text}`, faint(a.source), inner);
  }) : [dim('Nothing to flag.')];
  if (c.alerts.length > n) lines[n - 1] = dim(`… ${c.alerts.length - n + 1} more`);
  return box('ALERTS', lines, w, faint(`${c.alerts.length}`));
}

// ------------------------------------------------------------------ flow

export function flowBox(c: Ctx, w: number): string[] {
  const m = c.m;
  const inner = w - 4;
  const col = Math.floor(inner / 3);
  const usual = m.burn ? Math.round((m.expenses / (m.burn * usualMonths(m))) * 100) : undefined;
  const tile = (label: string, value: string, color: RGB, sub: string) => [pad(dim(label), col), pad(bold(fg(color, value)), col), pad(faint(sub), col)];
  const t = [
    tile('income', money(m.income), C.income, m.operatingIncome !== m.income ? `${compact(m.operatingIncome)} operating` : ''),
    tile('spent', money(m.expenses), C.spent, usual !== undefined ? `${usual}% of usual${m.period.id === 'month' ? ' pace' : ''}` : ''),
    tile('saved', money(m.saved), m.saved >= 0 ? C.accent : C.bad, m.savingsRate !== undefined ? `${Math.round(m.savingsRate * 100)}% rate` : ''),
  ];
  return box('FLOW', [0, 1, 2].map((i) => t.map((x) => x[i]).join('')), w, dim(m.period.label.toLowerCase()));
}

// ------------------------------------------------------------------ budgets & categories

export function budgetsBox(c: Ctx, w: number): string[] {
  const m = c.m;
  const budgets = m.periodBudgets;
  if (!budgets.length) return box('BUDGETS', [dim(`No budgets in ${m.period.label.toLowerCase()}.`)], w, dim(m.period.label.toLowerCase()));
  const inner = w - 4;
  const nameW = Math.min(14, Math.max(...budgets.map((b) => short(b.account).length)) + 1);
  const valW = 18;
  const bw = Math.max(6, Math.min(40, inner - nameW - valW - 1));
  const lines = budgets.map((b) => {
    const frac = b.budget ? b.spent / b.budget : 0;
    const color = frac > 1 ? C.bad : b.pace > 1.2 ? C.spent : C.income;
    // The bar with a tick for how far through the period we are, when it ends today.
    const tick = b.elapsed === undefined ? -1 : Math.min(bw - 1, Math.round(b.elapsed * bw));
    const full = Math.round(Math.min(1, frac) * bw);
    let s = '';
    for (let i = 0; i < bw; i++) s += i === tick ? fg(C.text, '┃') : i < full ? fg(color, '━') : faint('━');
    return `${pad(short(b.account), nameW)}${s} ${padStart(`${compact(b.spent)} ${faint(`/ ${compact(b.budget)}`)}`, valW)}`;
  });
  return box('BUDGETS', lines, w, dim(m.period.label.toLowerCase()));
}

export function categoriesBox(c: Ctx, w: number, n: number): string[] {
  const m = c.m;
  if (!m.categories.length) return box('CATEGORIES', [dim('No spending in this period.')], w);
  const inner = w - 4;
  const cats = m.categories.slice(0, n);
  const max = Math.max(...cats.map((x) => Math.max(x.amount, x.budget ?? 0)), 1);
  const nameW = Math.min(16, Math.max(...cats.map((x) => x.name.length)) + 1);
  const bw = Math.max(6, Math.min(40, inner - nameW - 20));
  const usualM = usualMonths(m);
  const lines = cats.map((x) => {
    const usual = x.avg3 * usualM;
    const delta = usual > 0 && usualM >= 0.25 ? x.amount / usual - 1 : undefined;
    const d = delta === undefined ? '' : fg(delta > 0.15 ? C.spent : delta < -0.15 ? C.income : C.muted, pct(delta));
    return `${pad(x.name, nameW)}${bar(Math.max(0, x.amount) / max, bw, C.spent)} ${padStart(compact(x.amount), 10)} ${padStart(d, 8)}`;
  });
  return box('CATEGORIES', lines, w, dim(`${m.period.label.toLowerCase()} · vs 3-mo avg`));
}

// ------------------------------------------------------------------ charts

/** Paired income/spent columns per month, `h` rows tall. */
export function cashflowBox(c: Ctx, w: number, h: number): string[] {
  const data = c.m.cashflow;
  const inner = w - 4;
  const per = Math.max(3, Math.floor(inner / data.length));
  const bw = Math.max(1, Math.floor((per - 1) / 2));
  const max = Math.max(...data.map((d) => Math.max(d.income, d.expenses)), 1);
  const cell = (v: number, row: number, color: RGB) => {
    const level = (Math.max(0, v) / max) * h - row; // rows from the bottom
    if (level >= 1) return fg(color, '█'.repeat(bw));
    if (level <= 0) return ' '.repeat(bw);
    return fg(color, BLOCKS[Math.max(0, Math.round(level * 8) - 1)].repeat(bw));
  };
  const lines: string[] = [];
  for (let r = h - 1; r >= 0; r--) {
    lines.push(data.map((d) => pad(`${cell(d.income, r, C.income)}${cell(d.expenses, r, C.spent)}`, per)).join(''));
  }
  lines.push(data.map((d) => pad(faint(MON[Number(d.month.slice(5, 7)) - 1].slice(0, per - 1)), per)).join(''));
  lines.push(`${fg(C.income, '■')} ${dim('income')}  ${fg(C.spent, '■')} ${dim('spent')}  ${dim(`peak ${compact(max)}`)}`);
  return box('CASH FLOW', lines, w, dim(`${data.length} months`));
}

/** Net worth as an area chart, `h` rows tall, with the invested value marked. */
export function networthBox(c: Ctx, w: number, h: number): string[] {
  const hist = c.m.history;
  if (hist.length < 2) return box('NET WORTH', [dim('Needs ledger-cli for history.')], w);
  const inner = w - 4;
  const labelW = 8;
  const cols = Math.max(2, inner - labelW);
  // Resample to one point per column (nearest month).
  const pts = Array.from({ length: cols }, (_, i) => hist[Math.round((i / Math.max(1, cols - 1)) * (hist.length - 1))]);
  const lo = Math.min(...pts.map((p) => Math.min(p.netWorth, p.invested))) * 0.95;
  const hi = Math.max(...pts.map((p) => p.netWorth));
  const span = hi - lo || 1;
  const lines: string[] = [];
  for (let r = h - 1; r >= 0; r--) {
    let s = '';
    for (const p of pts) {
      const level = ((p.netWorth - lo) / span) * h - r;
      const inv = Math.floor(((p.invested - lo) / span) * h) === r;
      const ch = level >= 1 ? '█' : level <= 0 ? ' ' : BLOCKS[Math.max(0, Math.round(level * 8) - 1)];
      s += inv && level >= 1 ? fg(C.accent, '▬') : fg(C.income, ch);
    }
    const label = r === h - 1 ? compact(hi) : r === 0 ? compact(lo) : '';
    lines.push(`${padStart(faint(label), labelW - 1)} ${s}`);
  }
  const first = hist[0].date;
  const last = hist[hist.length - 1].date;
  const axisW = cols;
  lines.push(`${' '.repeat(labelW)}${spread(faint(`${MON[Number(first.slice(5, 7)) - 1]} ${first.slice(2, 4)}`), faint(`${MON[Number(last.slice(5, 7)) - 1]} ${last.slice(2, 4)}`), axisW)}`);
  lines.push(`${fg(C.income, '■')} ${dim('net worth')}  ${fg(C.accent, '▬')} ${dim('invested')}`);
  return box('NET WORTH', lines, w, dim(`${hist.length} months`));
}

// ------------------------------------------------------------------ lists

/** Brokers and, unless `tickers` is false (the Investments tab lists them itself), each ticker. */
export function investmentsBox(c: Ctx, w: number, tickers = true): string[] {
  const hs = c.m.holdings;
  if (!hs.length) return [];
  const inner = w - 4;
  const total = hs.reduce((a, h) => a + h.market, 0) || 1;
  let alloc = '';
  let used = 0;
  hs.forEach((h, i) => {
    const n = i === hs.length - 1 ? inner - used : Math.max(1, Math.round((h.market / total) * inner));
    alloc += fg(PALETTE[i % PALETTE.length], '█'.repeat(Math.max(0, n)));
    used += n;
  });
  const lines = [alloc, ...hs.map((h, i) => {
    const gain = h.market - h.basis;
    const g = h.basis ? fg(gain >= 0 ? C.income : C.bad, `${pct(gain / h.basis)} ${compact(gain)}`) : '';
    return spread(`${fg(PALETTE[i % PALETTE.length], '●')} ${pad(h.group, 8)} ${padStart(bold(compact(h.market)), 9)} ${faint(`${Math.round((h.market / total) * 100)}%`)}`, g, inner);
  })];
  // Per ticker, across brokers (held at two, it is still one row), with its
  // distance from the 52-week high and its target when investments.json has them.
  const ps = tickers ? c.m.positions : [];
  const A = c.m.analytics;
  if (ps.length) lines.push(faint('─'.repeat(inner)));
  for (const p of ps) {
    const gain = p.market - p.basis;
    const g = p.basis ? fg(gain >= 0 ? C.income : C.bad, `${pct(gain / p.basis)} ${compact(gain)}`) : '';
    const a = A?.positions.find((x) => x.sym === p.commodity);
    const off = a?.target != null ? a.weight - a.target : undefined;
    const extra = a ? `${faint(`52w ${signedPct(a.drawdown, 0)}`)}${off !== undefined ? ` ${fg(Math.abs(off) >= A!.config.drift ? C.bad : C.muted, `tgt ${a.target}%`)}` : ''}` : '';
    lines.push(spread(`  ${pad(p.commodity, 8)} ${padStart(compact(p.market), 9)} ${faint(padStart(`${Math.round((p.market / total) * 100)}%`, 4))}  ${pad(faint(qty(p.qty)), 7)} ${extra}`, g, inner));
  }
  if (A) {
    const S = A.summary;
    lines.push(faint('─'.repeat(inner)));
    lines.push(spread(`vs ${A.benchmark} ${fg(S.vsBenchmark >= 0 ? C.income : C.bad, signedUsd(S.vsBenchmark))}  ${faint('same deposits, same days')}`,
      `${signedPct(S.xirr)}/yr ${faint(`${A.benchmark} ${signedPct(S.benchXirr)}`)}`, inner));
  }
  return box('INVESTMENTS', lines, w);
}

/** Portfolio against the benchmark bought with the same money (investments.json, USD). */
export function performanceBox(c: Ctx, w: number, h: number): string[] {
  const A = c.m.analytics;
  if (!A) return box('PERFORMANCE', [dim('Runs with Scripts/ledger/investments.py (the ledger-dashboard timer).')], w);
  const S = A.summary;
  const B = A.benchmark;
  const inner = w - 4;
  const up = (v: number | null | undefined) => (v == null ? C.muted : v >= 0 ? C.income : C.bad);
  const lines: string[] = [
    spread(`${bold(usd(S.value))}  ${fg(up(S.gain), signedUsd(S.gain))} ${faint(`on ${usd(S.invested)} deposited`)}`, faint(`since ${dayMonth(S.since)} ${S.since.slice(2, 4)}`), inner),
    spread(`vs ${B} ${fg(up(S.vsBenchmark), signedUsd(S.vsBenchmark))}`, `${faint('per year')} ${fg(up(S.xirr), signedPct(S.xirr))} ${faint(`${B} ${signedPct(S.benchXirr)}`)}`, inner),
  ];
  // The gain split: what sales locked in, what holdings are up, and the rest.
  if (S.gainParts) {
    lines.push(GAIN_PARTS.map(([k, label]) => `${faint(label)} ${fg(up(S.gainParts![k]), signedUsd(S.gainParts![k]).replace(' USD', ''))}`).join('  '));
  }

  // Portfolio as bars, the benchmark as ▬, deposits as ·.
  const labelW = 8;
  const cols = Math.max(2, inner - labelW);
  const pts = Array.from({ length: cols }, (_, i) => A.series[Math.round((i / Math.max(1, cols - 1)) * (A.series.length - 1))]);
  const lo = Math.max(0, Math.min(...pts.map((p) => Math.min(p.value, p.benchmark, p.invested))));
  const hi = Math.max(...pts.map((p) => Math.max(p.value, p.benchmark)));
  const span = hi - lo || 1;
  const row = (v: number) => Math.floor(((v - lo) / span) * h - 1e-9);
  for (let r = h - 1; r >= 0; r--) {
    let s = '';
    for (const p of pts) {
      const level = ((p.value - lo) / span) * h - r;
      const bar = level >= 1 ? '█' : level <= 0 ? ' ' : BLOCKS[Math.max(0, Math.round(level * 8) - 1)];
      if (row(p.benchmark) === r) s += fg(C.crypto, '▬');
      else if (row(p.invested) === r) s += fg(C.muted, '·');
      else s += fg(C.c1, bar);
    }
    const label = r === h - 1 ? compact(hi).replace('$', '') : r === 0 ? compact(lo).replace('$', '') : '';
    lines.push(`${padStart(faint(label), labelW - 1)} ${s}`);
  }
  const first = A.series[0].date;
  const last = A.series[A.series.length - 1].date;
  lines.push(`${' '.repeat(labelW)}${spread(faint(`${MON[Number(first.slice(5, 7)) - 1]} ${first.slice(2, 4)}`), faint(`${MON[Number(last.slice(5, 7)) - 1]} ${last.slice(2, 4)}`), cols)}`);
  lines.push(`${fg(C.c1, '■')} ${dim('portfolio')}  ${fg(C.crypto, '▬')} ${dim(B)}  ${fg(C.muted, '·')} ${dim('deposited')}  ${faint('USD')}`);

  // Time-weighted: what the picks did, deposits taken out.
  lines.push('');
  lines.push(`${pad(faint('return'), 8)}${A.periods.map((p) => padStart(faint(p.label), 8)).join('')}`);
  lines.push(`${pad('you', 8)}${A.periods.map((p) => padStart(fg(up(p.return), signedPct(p.return)), 8)).join('')}`);
  lines.push(`${pad(B, 8)}${A.periods.map((p) => padStart(fg(up(p.benchmark), signedPct(p.benchmark)), 8)).join('')}`);

  const M = S.mxn;
  lines.push('');
  lines.push(spread(`${faint('in pesos')} ${fg(up(M.gain), compact(M.gain))}`,
    `${faint('investments')} ${fg(up(M.fromInvestments), compact(M.fromInvestments))}  ${faint('dollar')} ${fg(up(M.fromCurrency), compact(M.fromCurrency))}`, inner));

  if (A.years.length) {
    lines.push('');
    lines.push(faint(`${pad('year', 6)}${padStart('return', 8)}${padStart(B, 8)}${padStart('deposits', 10)}${padStart('realized', 10)}${padStart('div', 6)}${padStart('fees', 6)}`));
    for (const y of [...A.years].reverse()) {
      lines.push(`${pad(String(y.year), 6)}${padStart(fg(up(y.return), signedPct(y.return)), 8)}${padStart(fg(up(y.benchmark), signedPct(y.benchmark)), 8)}` +
        `${padStart(Math.round(y.deposits).toLocaleString('en-US'), 10)}${padStart(fg(up(y.realized), signedUsd(y.realized).replace(' USD', '')), 10)}` +
        `${padStart(String(Math.round(y.dividends)), 6)}${padStart(String(Math.round(y.commissions)), 6)}`);
    }
  }
  return box('PERFORMANCE', lines, w, dim(`USD · ${A.generated.slice(11)}`));
}

/** Every sale: held how long, return, and what the shares are worth now. */
export function tradesBox(c: Ctx, w: number, n: number, offset = 0): string[] {
  const A = c.m.analytics;
  if (!A?.trades.length) return [];
  const inner = w - 4;
  const ts = A.trades;
  const realized = ts.reduce((a, t) => a + t.gain, 0);
  const wins = ts.filter((t) => t.gain > 0).length;
  const vs = vsHolding(ts);
  const held = ts.filter((t) => t.days !== null);
  const avgDays = held.length ? Math.round(held.reduce((a, t) => a + (t.days ?? 0), 0) / held.length) : 0;
  const num = (v: number) => signedUsd(v).replace(' USD', '');
  const lines = [
    spread(`${ts.length} sales  ${fg(realized >= 0 ? C.income : C.bad, signedUsd(realized))} ${faint(`realized · ${Math.round((wins / ts.length) * 100)}% wins · ${avgDays} d avg`)}`, '', inner),
    spread(faint('selling vs holding until today'), fg(vs >= 0 ? C.income : C.bad, signedUsd(vs)), inner),
    faint(`${pad('sold', 10)}${pad('', 6)}${padStart('held', 7)}${padStart('gain', 15)}${padStart('vs holding', 13)}`),
  ];
  const shown = Math.max(1, n - 3);
  const from = Math.max(0, Math.min(offset, ts.length - shown));
  for (const t of ts.slice(from, from + shown)) {
    const g = `${padStart(num(t.gain), 7)} ${padStart(signedPct(t.return, 0), 6)}`;
    lines.push(`${pad(faint(`${dayMonth(t.date)} ${t.date.slice(2, 4)}`), 10)}${pad(bold(t.sym), 6)}${padStart(t.days === null ? '—' : `${t.days} d`, 7)}` +
      `${padStart(fg(t.gain >= 0 ? C.income : C.bad, g), 15)}${padStart(t.sinceSold === null ? faint('—') : fg(-t.sinceSold >= 0 ? C.income : C.bad, num(-t.sinceSold)), 13)}`);
  }
  const range = shown < ts.length ? `${from + 1}–${Math.min(ts.length, from + shown)} of ${ts.length} · ` : '';
  return box('TRADES', lines, w, dim(`${range}USD · vs holding: + = selling was the better call`));
}

const STATUS_LABEL: Record<Ticker['status'], string> = { held: 'Held', watch: 'Watching', past: 'Previously owned' };

/** Held, watched and once-owned tickers, in that order: what the Tickers box lists and ↑↓ selects. */
export const tickerList = (c: Ctx): Ticker[] => {
  const ts = c.m.analytics?.tickers ?? [];
  return (['held', 'watch', 'past'] as const).flatMap((s) => ts.filter((t) => t.status === s));
};

/** Every ticker with its price moves and your result; ↵ opens the selected one. */
export function tickersBox(c: Ctx, w: number, n: number, selected: number, focus: boolean): string[] {
  const ts = tickerList(c);
  if (!ts.length) return [];
  const inner = w - 4;
  const up = (v: number | null | undefined) => (v == null ? C.muted : v >= 0 ? C.income : C.bad);
  const cell = (v: number | null | undefined, width: number) => padStart(fg(up(v), signedPct(v, 0)), width);
  const rows: string[] = [faint(`  ${pad('', 6)}${padStart('price', 10)}${padStart('1M', 7)}${padStart('1Y', 7)}${padStart('52w', 7)}${padStart('your result', 15)}`)];
  const index: number[] = [-1];
  let group = '';
  ts.forEach((t, i) => {
    if (t.status !== group) {
      group = t.status;
      rows.push(dim(STATUS_LABEL[t.status]));
      index.push(-1);
    }
    const sel = i === selected;
    const result = t.mine ? fg(up(t.mine.total), `${signedUsd(t.mine.total).replace(' USD', '')} ${signedPct(t.mine.totalPct, 0)}`) : faint('—');
    const line = `${sel ? fg(C.accent, '▸') : ' '} ${pad(bold(t.sym), 6)}${padStart(t.price == null ? '—' : t.price.toLocaleString('en-US', { maximumFractionDigits: 2 }), 10)}` +
      `${cell(t.change['1M'], 7)}${cell(t.change['1Y'], 7)}${cell(t.drawdown, 7)}${padStart(result, 15)}`;
    rows.push(sel && focus ? inverse(pad(line, inner)) : line);
    index.push(i);
  });
  // Keep the selection in view when the list is taller than the box.
  const room = Math.max(3, n - 2);
  const at = index.indexOf(selected);
  const start = rows.length <= room ? 0 : Math.max(0, Math.min(rows.length - room, at - Math.floor(room / 2)));
  return box('TICKERS', rows.slice(start, start + room), w, dim('↑↓ select · ↵ open · USD'));
}

/** One ticker: price moves against the benchmark, a chart with your buys and sales, and your whole history. */
export function tickerPage(c: Ctx, w: number, rows: number, t: Ticker): string[] {
  const A = c.m.analytics!;
  const B = A.benchmark;
  const inner = w - 4;
  const up = (v: number | null | undefined) => (v == null ? C.muted : v >= 0 ? C.income : C.bad);
  const lines: string[] = [];
  const price = t.price == null ? '—' : `${t.price.toLocaleString('en-US', { maximumFractionDigits: 2 })} USD`;
  lines.push(spread(`${bold(price)}${t.high52 ? faint(`  52-week high ${t.high52.toLocaleString('en-US', { maximumFractionDigits: 2 })} `) + fg(up(t.drawdown), signedPct(t.drawdown, 0)) : ''}`,
    t.status === 'held' ? faint(`you hold ${qty(t.qty)}`) : faint(STATUS_LABEL[t.status].toLowerCase()), inner));

  lines.push('');
  lines.push(`${pad('', 8)}${WINDOWS.map((k) => padStart(faint(k), 8)).join('')}`);
  lines.push(`${pad(t.sym, 8)}${WINDOWS.map((k) => padStart(fg(up(t.change[k]), signedPct(t.change[k])), 8)).join('')}`);
  if (A.benchChange && t.sym !== B) lines.push(`${pad(B, 8)}${WINDOWS.map((k) => padStart(fg(up(A.benchChange![k]), signedPct(A.benchChange![k])), 8)).join('')}`);

  // Price chart, three years weekly; your buys ▲ and sales ▼ under it.
  const fixedBelow = t.mine ? 10 + Math.min(t.events.length, 12) + (t.mine.held ? 2 + t.mine.held.lots.length : 0) : 2;
  const h = Math.max(5, Math.min(14, rows - lines.length - fixedBelow - 6));
  if (t.series.length > 1) {
    lines.push('');
    const labelW = 8;
    const cols = Math.max(2, inner - labelW);
    const at = (i: number) => t.series[Math.round((i / Math.max(1, cols - 1)) * (t.series.length - 1))];
    const pts = Array.from({ length: cols }, (_, i) => at(i)[1]);
    const lo = Math.min(...pts);
    const hi = Math.max(...pts);
    const span = hi - lo || 1;
    for (let r = h - 1; r >= 0; r--) {
      let s = '';
      for (const p of pts) {
        const level = ((p - lo) / span) * h - r;
        s += fg(C.c1, level >= 1 ? '█' : level <= 0 ? ' ' : BLOCKS[Math.max(0, Math.round(level * 8) - 1)]);
      }
      const label = r === h - 1 ? hi.toFixed(hi < 100 ? 2 : 0) : r === 0 ? lo.toFixed(lo < 100 ? 2 : 0) : '';
      lines.push(`${padStart(faint(label), labelW - 1)} ${s}`);
    }
    const first = t.series[0][0];
    const last = t.series[t.series.length - 1][0];
    const marks = Array.from({ length: cols }, () => ' ');
    const t0 = Date.parse(first);
    const t1 = Date.parse(last);
    for (const e of t.events) {
      const x = Math.round(((Date.parse(e.date) - t0) / Math.max(1, t1 - t0)) * (cols - 1));
      if (x < 0 || x >= cols) continue;
      marks[x] = e.type === 'buy' ? fg(C.income, '▲') : fg(C.bad, '▼');
    }
    lines.push(`${' '.repeat(labelW)}${marks.join('')}`);
    lines.push(`${' '.repeat(labelW)}${spread(faint(`${MON[Number(first.slice(5, 7)) - 1]} ${first.slice(2, 4)}`), faint(`${MON[Number(last.slice(5, 7)) - 1]} ${last.slice(2, 4)}`), cols)}`);
    if (t.events.length) lines.push(`${' '.repeat(labelW)}${fg(C.income, '▲')} ${dim('you bought')}  ${fg(C.bad, '▼')} ${dim('you sold')}  ${faint('price in USD, split-adjusted')}`);
  }

  const M = t.mine;
  const H = M?.held;
  if (H) {
    // What you hold now and what it cost: the open lots (commissions not included).
    lines.push('');
    lines.push(spread(`${faint('holding')} ${bold(qty(H.qty))} ${faint('shares · cost basis')} ${usd(H.cost)} ${faint('· avg')} ${H.avg == null ? '—' : H.avg.toFixed(2)}`,
      `${faint('worth')} ${usd(H.value)} ${fg(up(H.gain), `${signedUsd(H.gain)} ${signedPct(H.gainPct)}`)}`, inner));
    for (const l of H.lots) {
      lines.push(`  ${pad(faint(`${dayMonth(l.date)} ${l.date.slice(2, 4)}`), 11)}${padStart(qty(l.qty), 8)}${faint(' at ')}${pad(l.price.toFixed(2), 9)}` +
        `${padStart(usd(l.cost), 12)} ${faint('→')} ${pad(usd(l.value), 11)}${fg(up(l.value - l.cost), signedPct(l.cost ? (l.value / l.cost - 1) * 100 : null, 0))}`);
    }
  }
  if (M) {
    lines.push('');
    lines.push(spread(`${faint('your result')} ${fg(up(M.total), `${signedUsd(M.total)} ${signedPct(M.totalPct)}`)}`,
      faint(`${M.buys} buys · ${M.sales} sales since ${dayMonth(M.firstBuy)} ${M.firstBuy.slice(2, 4)}`), inner));
    lines.push(`  ${faint('put in')} ${usd(M.cost)}  ${faint('got back')} ${usd(M.proceeds)}${t.qty ? `  ${faint('worth now')} ${usd(M.total - M.proceeds + M.cost)}` : ''}`);
    lines.push(`  ${faint('realized')} ${fg(up(M.realized), signedUsd(M.realized))}  ${faint('unrealized')} ${fg(up(M.unrealized), signedUsd(M.unrealized))}`);
    if (M.neverSold !== null) {
      lines.push(spread(`  ${faint('had you never sold')} ${fg(up(M.neverSold), signedUsd(M.neverSold))}`,
        `${faint('your selling added')} ${fg(up(M.tradingEffect), signedUsd(M.tradingEffect))}`, inner));
    }
    lines.push(spread(`  ${faint(`${B} with the same money, same days`)} ${fg(up(M.benchGain), signedUsd(M.benchGain))}`,
      `${faint(`vs ${B}`)} ${fg(up(M.vsBenchmark), signedUsd(M.vsBenchmark))}`, inner));
    lines.push('');
    lines.push(faint(`${pad('date', 11)}${pad('', 6)}${padStart('shares', 10)}${padStart('price', 11)}${padStart('amount', 12)}`));
    const room = Math.max(1, rows - lines.length - 3);
    const evs = [...t.events].reverse();
    for (const e of evs.slice(0, room)) {
      const kind = e.type === 'buy' ? fg(C.income, 'buy') : e.type === 'sell' ? fg(C.bad, 'sell') : fg(C.muted, 'out');
      lines.push(`${pad(faint(`${dayMonth(e.date)} ${e.date.slice(2, 4)}`), 11)}${pad(kind, 6)}${padStart(qty(e.qty), 10)}` +
        `${padStart(e.price == null ? '—' : e.price.toFixed(2), 11)}${padStart(Math.round(e.amount).toLocaleString('en-US'), 12)}`);
    }
    if (evs.length > room) lines.push(faint(`… ${evs.length - room} older`));
  } else {
    lines.push('');
    lines.push(faint(t.status === 'watch' ? 'On your watchlist: you have no trades in it. Edit watch: in the Alerts note.' : 'No trades.'));
  }
  return box(`TICKER · ${t.sym}`, lines, w, dim('esc back · ↑↓ next ticker'));
}

/** Savings goals: set aside / target, where the money is, and what's still needed. */
export function goalsBox(c: Ctx, w: number): string[] {
  if (!c.goals.length) return [];
  const inner = w - 4;
  const lines: string[] = [];
  for (const g of c.goals) {
    const head = g.target
      ? `${bold(g.name)}  ${compact(g.saved)} ${faint(`/ ${compact(g.target)}`)}  ${fg(C.income, `${Math.round((g.pct ?? 0) * 100)}%`)}`
      : `${bold(g.name)}  ${compact(g.saved)} ${faint('set aside · no target')}`;
    const when = g.target && g.by ? faint(`${compact(g.perMonth ?? 0)}/mo to ${g.by}`) : g.target ? faint(`${compact(g.left ?? 0)} to go`) : '';
    lines.push(spread(head, when, inner));
    if (g.target) {
      const full = Math.round(Math.min(1, g.pct ?? 0) * inner);
      lines.push(fg(C.income, '━'.repeat(full)) + faint('━'.repeat(inner - full)));
    }
    if (g.parts.length) lines.push(faint(`  ${g.parts.map((p) => `${leaf2(p.account.replace(/^Assets:(Banking:)?/, ''))} ${compact(p.amount)}`).join(' · ')}`));
  }
  return box('GOALS', lines, w, faint('s set aside'));
}

export function accountsBox(c: Ctx, w: number, n: number): string[] {
  const inner = w - 4;
  const list = c.m.accounts.filter((a) => Math.abs(a.amount) >= 1 && !a.account.startsWith('Assets:Loans'));
  const lines = list.slice(0, n).map((a) => spread(leaf2(a.account.replace(/^Assets:(Banking:)?/, '')), a.amount < 0 ? fg(C.bad, compact(a.amount)) : compact(a.amount), inner));
  if (list.length > n) lines.push(faint(`… ${list.length - n} more`));
  return box('ACCOUNTS', lines, w);
}

export function loansBox(c: Ctx, w: number, n: number): string[] {
  const loans = c.m.loans;
  if (!loans.length) return [];
  const inner = w - 4;
  const net = loans.reduce((a, l) => a + l.amount, 0);
  const shown = loans.length > n ? [...loans.slice(0, Math.max(1, n - 2)), ...loans.slice(-Math.min(2, n - 1))] : loans;
  const lines = shown.map((l) => spread(l.name, `${faint(l.amount >= 0 ? 'owes you' : 'you owe')} ${fg(l.amount >= 0 ? C.income : C.bad, compact(Math.abs(l.amount)))}`, inner));
  if (shown.length < loans.length) lines.push(faint(`… ${loans.length - shown.length} more`));
  return box('LOANS', lines, w, `${faint('net')} ${fg(net >= 0 ? C.income : C.bad, compact(net))}`);
}

/** Transactions: unreviewed first, then the latest. The selected row is highlighted. */
export function recentBox(c: Ctx, w: number, n: number, focus: boolean): string[] {
  const inner = w - 4;
  const rows = c.rows;
  // Scroll so the selection stays visible.
  const start = Math.max(0, Math.min(c.selected - Math.floor(n / 2), rows.length - n));
  const lines = rows.slice(start, start + n).map((r, k) => {
    const i = start + k;
    const sel = focus && i === c.selected;
    const income = r.account.startsWith('Income');
    const amt = money(income ? -r.amount : r.amount, true);
    const left = `${sel ? fg(C.accent, '▸') : ' '} ${r.unreviewed ? fg(C.spent, pad(dayMonth(r.date), 7)) : faint(pad(dayMonth(r.date), 7))}${sel ? bold(r.payee) : r.payee} ${faint(short(r.account))}`;
    return spread(left, `${r.status === '!' ? fg(C.spent, '! ') : ''}${r.unreviewed ? fg(C.spent, '● ') : ''}${income ? fg(C.income, amt) : amt}`, inner);
  });
  if (!rows.length) lines.push(dim('No transactions.'));
  const unrev = c.m.unreviewed.length;
  return box('TRANSACTIONS', lines, w, unrev ? fg(C.spent, `${unrev} to review`) : faint(`${rows.length}`));
}

/**
 * The transactions card filtered to one account: amount that hit it and running balance, with marks.
 * As a budget it shows spent-so-far in the period instead of the balance, and where it went over.
 */
export function registerBox(c: Ctx, w: number, n: number, focus: boolean): string[] {
  const reg = c.register!;
  const budget = c.budget;
  const inner = w - 4;
  const rows = reg.rows;
  // The summary and its rule take two of the card's n lines.
  n = Math.max(1, n - 2);
  const start = Math.max(0, Math.min(c.selected - Math.floor(n / 2), rows.length - n));
  const amtW = 13;
  const balW = 13;
  const amt = (v: number, cur: string) => (cur === '$' ? money(v, true) : `${v.toFixed(2)} ${cur}`);
  // Rows are newest first, so spent-so-far is summed from the bottom.
  let acc = 0;
  const spentTo = budget ? [...rows].reverse().map((r) => (acc += r.amount)).reverse() : [];
  const isOver = (i: number) => !!budget && spentTo[i] > budget.limit + 0.005;
  const lines = rows.slice(start, start + n).map((r, k) => {
    const i = start + k;
    const sel = focus && i === c.selected;
    const mark = c.marked.has(txKey(r.tx)) ? fg(C.accent, '●') : r.status === '!' ? fg(C.spent, '!') : r.unreviewed ? fg(C.spent, '·') : ' ';
    const crossed = isOver(i) && !isOver(i + 1) ? fg(C.bad, '▲ over budget ') : '';
    const trip = r.event ? fg(C.accent, `${r.event.replace(/^\d{4}-\d{2}-\d{2}(T\d{4})? /, '')} `) : '';
    const left = `${sel ? fg(C.accent, '▸') : ' '}${mark} ${faint(pad(dayMonth(r.date), 7))}${sel ? bold(r.payee) : r.payee} ${crossed}${trip}${faint(r.account)}`;
    const last = budget
      ? (isOver(i) ? fg(C.bad, amt(spentTo[i], r.commodity)) : faint(amt(spentTo[i], r.commodity)))
      : (reg.untagged && r.commodity !== '$') || reg.pending ? '' : faint(amt(r.balance, r.commodity));
    if (reg.tag) {
      // received · spent · running net; a row with neither shows its tagged amount greyed.
      const cell = (v: number | undefined, color: RGB) => (v ? fg(color, amt(v, r.commodity)) : '');
      const right = r.other
        ? `${padStart(faint(amt(r.amount, r.commodity)), amtW)} ${padStart('', amtW)} ${padStart('', balW)}`
        : `${padStart(cell(r.received, C.income), amtW)} ${padStart(cell(r.spent, C.spent), amtW)} ${padStart(faint(amt(r.balance, r.commodity)), balW)}`;
      const rw = 2 * amtW + balW + 2;
      return `${pad(cut(left, inner - rw - 1), inner - rw)}${right}`;
    }
    const shown = r.amount < 0 ? fg(C.bad, amt(r.amount, r.commodity)) : fg(C.income, amt(r.amount, r.commodity));
    const right = `${padStart(shown, amtW)} ${padStart(last, balW)}`;
    return `${pad(cut(left, inner - amtW - balW - 2), inner - amtW - balW - 1)}${right}`;
  });
  if (!rows.length) lines.push(dim(reg.pending ? 'No transaction is marked !.' : `No postings to ${reg.account} in ${c.m.period.label.toLowerCase()}.`));
  const markedRows = rows.filter((r) => c.marked.has(txKey(r.tx)));
  const markedSum = markedRows.reduce((s, r) => s + r.amount, 0);
  const marks = markedRows.length ? `${fg(C.accent, `● ${markedRows.length} marked = ${money(markedSum, true)}`)}  ` : '';
  let summary: string;
  if (budget) {
    const left = budget.limit - reg.total;
    const state = left >= 0 ? `${money(left, true)} ${faint('left')}` : fg(C.bad, `${money(-left, true)} over`);
    summary = `${bold(`Budget · ${short(reg.account)}`)}  ${money(reg.total, true)} ${faint(`of ${money(budget.limit)} in ${c.m.period.label.toLowerCase()} ·`)} ${state}  ${faint(`· ${rows.length} transactions · right: spent so far`)}`;
  } else if (reg.pending) {
    summary = `${bold('!pending')}  ${rows.length ? `${rows.length} still marked ! · ${money(reg.total, true)}` : 'nothing pending'}  ${faint('· c marks the selected one posted')}`;
  } else if (reg.untagged) {
    summary = `${bold('!%event')}  ${rows.length ? `${rows.length} untagged during recent trips · ${money(reg.total, true)}` : 'nothing untagged during recent trips'}  ${faint('· space mark · T tag them')}`;
  } else if (reg.tag) {
    // Per commodity, so a trip in USD stays apart from pesos; received only when there was any.
    const cur = (v: number, k: string) => (k === '$' ? money(v, true) : `${v.toFixed(2)} ${k}`);
    const parts = Object.entries(reg.totals ?? {}).map(([k, v]) => (Math.abs(v.received) > 0.005
      ? `${faint('received')} ${fg(C.income, cur(v.received, k))} ${faint('· spent')} ${fg(C.spent, cur(v.spent, k))} ${faint('· net')} ${cur(v.received - v.spent, k)}`
      : `${faint('spent')} ${fg(C.spent, cur(v.spent, k))}`));
    summary = `${bold(reg.tag)}  ${parts.join(faint('  +  ')) || faint('nothing received or spent')}  ${faint(`· ${rows.length} in ${c.m.period.label.toLowerCase()}`)}`;
  } else {
    summary = `${bold(reg.account)}  ${faint(`${rows.length} in ${c.m.period.label.toLowerCase()} · total`)} ${money(reg.total, true)}  ${faint('· balance')} ${money(reg.balance)}`;
  }
  return box('TRANSACTIONS', [cut(summary, inner), faint('─'.repeat(inner)), ...lines], w, marks.trim() || faint(budget ? 'budget' : reg.tag ? 'tag' : reg.untagged ? 'untagged' : reg.pending ? 'pending' : 'register'));
}
