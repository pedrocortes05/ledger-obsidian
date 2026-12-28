/**
 * The finance dashboard (```ledger-dashboard```): net worth and runway, alerts,
 * the period's income and spending, budgets, categories, cash flow, net
 * worth history, investments, accounts, loans and transactions. Pure DOM;
 * every interaction goes through `actions`.
 */

import { FinanceAlert } from '../alerts';
import { CardId, presetOf, PRESETS } from '../cards';
import type { Goal } from '../goals';
import { GAIN_PARTS, signedPct, signedUsd, Ticker, usd, vsHolding, WINDOWS } from '../investments';
import { FinanceModel, PeriodId, PERIODS, TxRow } from '../model';
import { button, el, ring, section, segmented, shape, shortDate, spark, svg } from './dom';

export type FinanceTab = 'dashboard' | 'investments';

export interface FinanceActions {
  period(id: PeriodId): void;
  tab(id: FinanceTab): void;
  /** Opens a ticker's page on the Investments tab, or closes it. */
  ticker(sym?: string): void;
  add(): void;
  edit(row: TxRow): void;
  review(row: TxRow): void;
  openLedger(): void;
  editAlerts(): void;
  cards(): void;
  refresh(): void;
}

export interface FinanceInput {
  model?: FinanceModel;
  loading?: string;
  /** Investments shows holdings, performance and trades from investments.json. */
  tab?: FinanceTab;
  /** The ticker whose page is open on the Investments tab. */
  ticker?: string;
  error?: string;
  alerts: FinanceAlert[];
  visible: Set<CardId>;
  /** Savings goals (from the Alerts note) with what's set aside. */
  goals?: Goal[];
}

// ------------------------------------------------------------------ format

export const money = (n: number, cents = false): string => {
  const abs = Math.abs(n);
  const s = abs.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  return `${n < 0 ? '−' : ''}$${s}`;
};
export const compact = (n: number): string => {
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e4) return `${sign}$${(abs / 1e3).toFixed(1)}k`;
  return money(n);
};
const pct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}%`;
const short = (account: string) => account.split(':').slice(-1)[0];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym: string) => MON[Number(ym.slice(5, 7)) - 1];
const dayLabel = (iso: string) => `${Number(iso.slice(8))} ${MON[Number(iso.slice(5, 7)) - 1]}`;
const ICON: Record<string, string> = { bad: '✗', warn: '!', info: 'i' };
/** Months of "usual" spending to compare against: this month counts only the days gone. */
const usualMonths = (m: FinanceModel): number => {
  if (m.period.id !== 'month') return m.period.months;
  const [y, mo, d] = m.today.split('-').map(Number);
  return d / new Date(Date.UTC(y, mo, 0)).getUTCDate();
};

// ------------------------------------------------------------------ cards

function hero(root: HTMLElement, m: FinanceModel) {
  const h = el(root, 'div', 'lg-hero');
  const main = el(h, 'div', 'lg-hero-main');
  el(main, 'div', 'lg-eyebrow', m.source === 'ledger' ? 'Net worth' : 'Net worth · $ accounts only (no ledger-cli)');
  el(main, 'div', 'lg-hero-value', money(m.netWorth));
  if (m.netWorthChange) {
    const c = m.netWorthChange;
    el(main, 'div', `lg-hero-change ${c.amount >= 0 ? 'is-up' : 'is-down'}`, `${c.amount >= 0 ? '▲' : '▼'} ${money(Math.abs(c.amount))} (${pct(c.pct)}) since ${dayLabel(c.since)}`);
  }
  const hist = m.history.map((p) => p.netWorth);
  if (hist.length > 2) spark(main, hist);

  const side = el(h, 'div', 'lg-hero-side');
  const runway = m.runway ?? 0;
  const r = ring(side, Math.min(100, (runway / 6) * 100), 104, 9, `lg-ring ${runway < 3 ? 'is-low' : runway < 6 ? 'is-mid' : 'is-ok'}`);
  const c = el(r, 'div', 'lg-ring-centre');
  el(c, 'div', 'lg-ring-score', m.runway !== undefined ? m.runway.toFixed(1) : '—');
  el(c, 'div', 'lg-ring-label', 'months');
  const stats = el(side, 'div', 'lg-hero-stats');
  const stat = (label: string, value: string, sub = '') => {
    const s = el(stats, 'div', 'lg-stat');
    el(s, 'div', 'lg-stat-value', value);
    el(s, 'div', 'lg-stat-label', label);
    if (sub) el(s, 'div', 'lg-stat-sub', sub);
  };
  stat('Liquid', compact(m.liquid), `burn ${compact(m.burn)}/mo`);
  stat('Invested', compact(m.invested), m.basis ? pct((m.invested - m.basis) / m.basis) : '');
}

function alertsCard(root: HTMLElement, alerts: FinanceAlert[], a: FinanceActions) {
  const s = section(root, 'Alerts', ['Edit rules', a.editAlerts]);
  const card = el(s, 'div', 'lg-card lg-alerts');
  if (!alerts.length) { el(card, 'div', 'lg-muted', 'Nothing to flag.'); return; }
  for (const x of alerts) {
    const row = el(card, 'div', `lg-alert lg-alert-${x.level}`);
    el(row, 'span', 'lg-alert-icon', ICON[x.level]);
    el(row, 'span', 'lg-alert-text', x.text);
    el(row, 'span', 'lg-alert-meta', x.source);
  }
}

function flowCard(root: HTMLElement, m: FinanceModel) {
  const s = section(root, `${m.period.label}`);
  const card = el(s, 'div', 'lg-card lg-flow');
  const tile = (label: string, value: string, cls: string, sub = '') => {
    const t = el(card, 'div', `lg-tile ${cls}`);
    el(t, 'div', 'lg-eyebrow', label);
    el(t, 'div', 'lg-tile-value', value);
    if (sub) el(t, 'div', 'lg-tile-sub', sub);
  };
  tile('Income', money(m.income), 'is-income', m.operatingIncome !== m.income ? `${money(m.operatingIncome)} operating` : '');
  tile('Spent', money(m.expenses), 'is-spent', m.burn ? `${Math.round((m.expenses / (m.burn * usualMonths(m))) * 100)}% of usual${m.period.id === 'month' ? ' pace' : ''}` : '');
  tile('Saved', money(m.saved), m.saved >= 0 ? 'is-saved' : 'is-spent', m.savingsRate !== undefined ? `${Math.round(m.savingsRate * 100)}% rate` : '');
}

function goalsCard(root: HTMLElement, goals: Goal[]) {
  if (!goals.length) return;
  const s = section(root, 'Savings goals');
  const card = el(s, 'div', 'lg-card');
  for (const g of goals) {
    const row = el(card, 'div', 'lg-goal');
    const head = el(row, 'div', 'lg-goal-head');
    el(head, 'span', 'lg-budget-name', g.name);
    el(head, 'span', 'lg-budget-value', g.target ? `${money(g.saved)} / ${money(g.target)} · ${Math.round((g.pct ?? 0) * 100)}%` : `${money(g.saved)} set aside`);
    if (g.target) {
      const track = el(row, 'span', 'lg-track lg-goal-track');
      el(track, 'span', 'lg-fill lg-goal-fill').style.width = `${Math.min(100, (g.pct ?? 0) * 100)}%`;
    }
    const sub = [
      g.parts.map((p) => `${p.account.split(':').slice(-2).join(':')} ${money(p.amount)}`).join(' · '),
      g.target ? (g.by ? `${money(g.perMonth ?? 0)}/month to ${g.by}` : `${money(g.left ?? 0)} to go`) : '',
    ].filter(Boolean).join(' — ');
    if (sub) el(row, 'div', 'lg-muted lg-small', sub);
  }
}

function budgetsCard(root: HTMLElement, m: FinanceModel) {
  if (!m.periodBudgets.length) return;
  const s = section(root, `Budgets · ${m.period.label.toLowerCase()}`);
  const card = el(s, 'div', 'lg-card');
  for (const b of m.periodBudgets) {
    const frac = b.budget ? b.spent / b.budget : 0;
    const cls = frac > 1 ? 'is-over' : b.pace > 1.2 ? 'is-pace' : 'is-ok';
    const row = el(card, 'div', `lg-budget ${cls}`);
    el(row, 'span', 'lg-budget-name', short(b.account));
    const track = el(row, 'span', 'lg-track');
    el(track, 'span', 'lg-fill').style.width = `${Math.min(100, frac * 100)}%`;
    if (b.elapsed !== undefined) el(track, 'span', 'lg-pace-mark').style.left = `${Math.min(100, b.elapsed * 100)}%`;
    el(row, 'span', 'lg-budget-value', `${money(b.spent)} / ${money(b.budget)}`);
  }
  if (m.periodBudgets[0].elapsed !== undefined) el(card, 'div', 'lg-muted lg-small', 'The tick marks how far through the period you are.');
}

function categoriesCard(root: HTMLElement, m: FinanceModel) {
  if (!m.categories.length) return;
  const s = section(root, `Spending · ${m.period.label.toLowerCase()}`);
  const card = el(s, 'div', 'lg-card');
  const max = Math.max(...m.categories.map((c) => Math.max(c.amount, c.budget ?? 0)), 1);
  for (const c of m.categories.slice(0, 10)) {
    const row = el(card, 'div', 'lg-cat');
    el(row, 'span', 'lg-cat-name', c.name);
    const track = el(row, 'span', 'lg-track');
    el(track, 'span', 'lg-fill').style.width = `${(Math.max(0, c.amount) / max) * 100}%`;
    if (c.budget) el(track, 'span', 'lg-budget-mark').style.left = `${(c.budget / max) * 100}%`;
    el(row, 'span', 'lg-cat-value', money(c.amount));
    const usual = c.avg3 * usualMonths(m);
    const early = usualMonths(m) < 0.25; // the first week says nothing yet
    const delta = usual > 0 && !early ? c.amount / usual - 1 : 0;
    el(row, 'span', `lg-cat-delta ${delta > 0.15 ? 'is-up' : delta < -0.15 ? 'is-down' : ''}`, usual > 0 && !early ? pct(delta) : '');
  }
}

function cashflowCard(root: HTMLElement, m: FinanceModel) {
  const s = section(root, 'Cash flow · 13 months');
  const card = el(s, 'div', 'lg-card');
  const W = 600;
  const H = 150;
  const data = m.cashflow;
  const max = Math.max(...data.map((d) => Math.max(d.income, d.expenses)), 1);
  const chart = svg(card, W, H + 18, 'lg-chart');
  const bw = W / data.length;
  data.forEach((d, i) => {
    const x = i * bw;
    const ih = (Math.max(0, d.income) / max) * H;
    const eh = (Math.max(0, d.expenses) / max) * H;
    shape(chart, 'rect', { x: x + bw * 0.12, width: bw * 0.36, y: H - ih, height: ih, rx: 3, class: 'lg-bar-income' });
    shape(chart, 'rect', { x: x + bw * 0.52, width: bw * 0.36, y: H - eh, height: eh, rx: 3, class: 'lg-bar-spent' });
    const t = shape(chart, 'text', { x: x + bw / 2, y: H + 14, 'text-anchor': 'middle', class: 'lg-axis' });
    t.textContent = monthLabel(d.month);
  });
  const legend = el(card, 'div', 'lg-legend');
  el(legend, 'span', 'lg-key is-income', 'Income');
  el(legend, 'span', 'lg-key is-spent', 'Spent');
}

function networthCard(root: HTMLElement, m: FinanceModel) {
  if (m.history.length < 3) return;
  const s = section(root, 'Net worth');
  const card = el(s, 'div', 'lg-card');
  const W = 600;
  const H = 160;
  const pts = m.history;
  const vals = pts.flatMap((p) => [p.netWorth, p.invested]);
  const lo = Math.min(...vals) * 0.95;
  const hi = Math.max(...vals) * 1.03;
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const chart = svg(card, W, H + 18, 'lg-chart');
  const line = (f: (p: (typeof pts)[number]) => number) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(f(p)).toFixed(1)}`).join(' ');
  shape(chart, 'path', { d: `${line((p) => p.netWorth)} L${W},${H} L0,${H} Z`, class: 'lg-area' });
  shape(chart, 'path', { d: line((p) => p.netWorth), class: 'lg-line' });
  shape(chart, 'path', { d: line((p) => p.invested), class: 'lg-line-invested' });
  [0, Math.floor(pts.length / 2), pts.length - 1].forEach((i) => {
    const t = shape(chart, 'text', { x: Math.min(W - 20, Math.max(20, x(i))), y: H + 14, 'text-anchor': 'middle', class: 'lg-axis' });
    t.textContent = `${monthLabel(pts[i].date.slice(0, 7))} ${pts[i].date.slice(2, 4)}`;
  });
  const legend = el(card, 'div', 'lg-legend');
  el(legend, 'span', 'lg-key is-networth', 'Net worth');
  el(legend, 'span', 'lg-key is-invested', 'Invested');
}

function investmentsCard(root: HTMLElement, m: FinanceModel, tickers = true) {
  if (!m.holdings.length) return;
  const s = section(root, 'Investments');
  const card = el(s, 'div', 'lg-card');
  const total = m.holdings.reduce((a, h) => a + h.market, 0) || 1;
  const bar = el(card, 'div', 'lg-alloc');
  m.holdings.forEach((h, i) => {
    const seg = el(bar, 'span', `lg-alloc-seg lg-c${i % 6}`);
    seg.style.flex = String(h.market / total);
    seg.title = `${h.group} ${money(h.market)}`;
  });
  m.holdings.forEach((h, i) => {
    const row = el(card, 'div', 'lg-holding');
    el(row, 'span', `lg-dot lg-c${i % 6}`);
    el(row, 'span', 'lg-holding-name', h.group);
    el(row, 'span', 'lg-holding-value', money(h.market));
    const g = h.basis ? (h.market - h.basis) / h.basis : 0;
    el(row, 'span', `lg-holding-gain ${g >= 0 ? 'is-up' : 'is-down'}`, h.basis ? `${pct(g)} · ${money(h.market - h.basis)}` : '');
  });
  // Per ticker, across brokers (held at two, it is still one row).
  const positions = tickers ? m.positions : [];
  if (positions.length) el(card, 'div', 'lg-positions-sep');
  const A = m.analytics;
  positions.forEach((p) => {
    const row = el(card, 'div', 'lg-holding lg-position');
    el(row, 'span', 'lg-position-qty', p.qty.toLocaleString('en-US', { maximumFractionDigits: 4 }));
    const name = el(row, 'span', 'lg-holding-name', p.commodity);
    // Distance from the 52-week high and the target, from investments.json.
    const a = A?.positions.find((x) => x.sym === p.commodity);
    if (a) {
      el(name, 'span', 'lg-position-meta', ` 52w ${signedPct(a.drawdown, 0)}`);
      if (a.target != null) el(name, 'span', `lg-position-meta ${Math.abs(a.weight - a.target) >= A!.config.drift ? 'is-off' : ''}`, ` · target ${a.target}%`);
    }
    el(row, 'span', 'lg-holding-value', money(p.market));
    const g = p.basis ? (p.market - p.basis) / p.basis : 0;
    el(row, 'span', `lg-holding-gain ${g >= 0 ? 'is-up' : 'is-down'}`, p.basis ? `${pct(g)} · ${money(p.market - p.basis)}` : '');
  });
  if (A) {
    const S = A.summary;
    const row = el(card, 'div', 'lg-vs');
    el(row, 'span', '', `vs ${A.benchmark} with the same deposits `);
    el(row, 'b', S.vsBenchmark >= 0 ? 'is-up' : 'is-down', signedUsd(S.vsBenchmark));
    el(row, 'span', 'lg-muted', ` · ${signedPct(S.xirr)}/yr vs ${signedPct(S.benchXirr)}`);
  }
}

/** A table that scrolls sideways inside its card on a narrow screen instead of widening the page. */
const tableIn = (parent: HTMLElement) => el(el(parent, 'div', 'lg-table-wrap'), 'table', 'lg-table');
/** Table cells drop the unit; the header or footer says USD. */
const cellUsd = (v: number | null | undefined) => signedUsd(v).replace(' USD', '');
const cellNum = (v: number) => usd(v).replace(' USD', '');

const upDown = (v: number | null | undefined) => (v == null ? '' : v >= 0 ? 'is-up' : 'is-down');

/** Portfolio against the benchmark bought with the same money (investments.json, USD). */
function performanceCard(root: HTMLElement, m: FinanceModel) {
  const A = m.analytics;
  if (!A) return;
  const S = A.summary;
  const B = A.benchmark;
  const s = section(root, `Performance vs ${B}`);
  const card = el(s, 'div', 'lg-card');
  const stats = el(card, 'div', 'lg-perf-stats');
  const stat = (label: string, value: string, cls: string, sub: string) => {
    const b = el(stats, 'div', 'lg-perf-stat');
    el(b, 'div', 'lg-stat-label', label);
    el(b, 'div', `lg-stat-value ${cls}`, value);
    el(b, 'div', 'lg-stat-sub', sub);
  };
  stat('Value', usd(S.value), '', `since ${shortDate(S.since, false)} ${S.since.slice(0, 4)}`);
  stat('Gain', signedUsd(S.gain), upDown(S.gain), `on ${usd(S.invested)} deposited`);
  stat(`vs ${B}`, signedUsd(S.vsBenchmark), upDown(S.vsBenchmark), `${B} with the same deposits`);
  stat('Per year', signedPct(S.xirr), upDown(S.xirr), `${B} ${signedPct(S.benchXirr)}`);
  // The gain split: what sales locked in, what holdings are up, and the rest.
  if (S.gainParts) {
    const parts = el(card, 'div', 'lg-vs lg-gain-parts');
    el(parts, 'span', 'lg-muted', 'Gain = ');
    GAIN_PARTS.forEach(([k, label], i) => {
      el(parts, 'span', 'lg-muted', `${i ? ' · ' : ''}${label} `);
      el(parts, 'b', upDown(S.gainParts![k]), cellUsd(S.gainParts![k]));
    });
  }

  const pts = A.series;
  if (pts.length > 2) {
    const W = 600;
    const H = 160;
    const vals = pts.flatMap((p) => [p.value, p.benchmark, p.invested]);
    const lo = Math.max(0, Math.min(...vals) * 0.95);
    const hi = Math.max(...vals) * 1.03;
    const x = (i: number) => (i / (pts.length - 1)) * W;
    const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
    const chart = svg(card, W, H + 18, 'lg-chart');
    const line = (f: (p: (typeof pts)[number]) => number) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(f(p)).toFixed(1)}`).join(' ');
    shape(chart, 'path', { d: `${line((p) => p.value)} L${W},${H} L0,${H} Z`, class: 'lg-area lg-area-portfolio' });
    shape(chart, 'path', { d: line((p) => p.value), class: 'lg-line lg-line-portfolio' });
    shape(chart, 'path', { d: line((p) => p.benchmark), class: 'lg-line-benchmark' });
    shape(chart, 'path', { d: line((p) => p.invested), class: 'lg-line-invested' });
    [0, Math.floor(pts.length / 2), pts.length - 1].forEach((i) => {
      const t = shape(chart, 'text', { x: Math.min(W - 20, Math.max(20, x(i))), y: H + 14, 'text-anchor': 'middle', class: 'lg-axis' });
      t.textContent = `${monthLabel(pts[i].date.slice(0, 7))} ${pts[i].date.slice(2, 4)}`;
    });
    const legend = el(card, 'div', 'lg-legend');
    el(legend, 'span', 'lg-key is-portfolio', 'Portfolio');
    el(legend, 'span', 'lg-key is-benchmark', B);
    el(legend, 'span', 'lg-key is-invested', 'Deposited');
    el(legend, 'span', 'lg-muted', 'USD');
  }

  // Time-weighted: what the picks did, deposits taken out.
  const t = tableIn(card);
  const head = el(t, 'tr');
  el(head, 'th', '', 'Return');
  A.periods.forEach((p) => el(head, 'th', 'is-num', p.label));
  for (const [label, key] of [['You', 'return'], [B, 'benchmark']] as const) {
    const tr = el(t, 'tr');
    el(tr, 'td', '', label);
    A.periods.forEach((p) => el(tr, 'td', `is-num ${upDown(p[key])}`, signedPct(p[key])));
  }

  const M = S.mxn;
  const peso = el(card, 'div', 'lg-vs');
  el(peso, 'span', '', 'In pesos ');
  el(peso, 'b', upDown(M.gain), money(M.gain));
  el(peso, 'span', 'lg-muted', ' = investments ');
  el(peso, 'span', upDown(M.fromInvestments), money(M.fromInvestments));
  el(peso, 'span', 'lg-muted', ' + the dollar ');
  el(peso, 'span', upDown(M.fromCurrency), money(M.fromCurrency));

  if (A.years.length) {
    const yt = tableIn(card);
    const yh = el(yt, 'tr');
    ['Year', 'Return', B, 'Deposits USD', 'Realized', 'Div.', 'Fees'].forEach((h, i) => el(yh, 'th', i ? 'is-num' : '', h));
    for (const y of [...A.years].reverse()) {
      const tr = el(yt, 'tr');
      el(tr, 'td', '', String(y.year));
      el(tr, 'td', `is-num ${upDown(y.return)}`, signedPct(y.return));
      el(tr, 'td', `is-num ${upDown(y.benchmark)}`, signedPct(y.benchmark));
      el(tr, 'td', 'is-num', cellNum(y.deposits));
      el(tr, 'td', `is-num ${upDown(y.realized)}`, cellUsd(y.realized));
      el(tr, 'td', 'is-num', y.dividends.toFixed(2));
      el(tr, 'td', 'is-num', y.commissions.toFixed(2));
    }
  }
  el(card, 'div', 'lg-muted lg-small', `USD at ${A.rate.toFixed(2)} MXN · updated ${A.generated.slice(11)}`);
}

/** Every sale: held how long, return, and selling against holding until today. */
function tradesCard(root: HTMLElement, m: FinanceModel) {
  const ts = m.analytics?.trades ?? [];
  if (!ts.length) return;
  const s = section(root, `Closed trades (${ts.length})`);
  const card = el(s, 'div', 'lg-card');
  const realized = ts.reduce((a, t) => a + t.gain, 0);
  const vs = vsHolding(ts);
  const top = el(card, 'div', 'lg-vs');
  el(top, 'span', '', 'Realized ');
  el(top, 'b', upDown(realized), signedUsd(realized));
  el(top, 'span', 'lg-muted', ' · selling vs holding until today ');
  el(top, 'b', upDown(vs), signedUsd(vs));
  const t = tableIn(card);
  const head = el(t, 'tr');
  ['Sold', '', 'Held', 'Gain USD', 'vs holding'].forEach((h, i) => el(head, 'th', i > 1 ? 'is-num' : '', h));
  for (const tr of ts) {
    const row = el(t, 'tr');
    el(row, 'td', 'lg-muted', `${shortDate(tr.date, false)} ${tr.date.slice(2, 4)}`);
    el(row, 'td', 'lg-strong', tr.sym);
    el(row, 'td', 'is-num', tr.days === null ? '—' : `${tr.days} d`);
    el(row, 'td', `is-num ${upDown(tr.gain)}`, `${cellUsd(tr.gain)} · ${signedPct(tr.return, 0)}`);
    const v = tr.sinceSold === null ? null : -tr.sinceSold;
    el(row, 'td', `is-num ${upDown(v)}`, v === null ? '—' : cellUsd(v));
  }
}

function accountsCard(root: HTMLElement, m: FinanceModel) {
  const s = section(root, 'Accounts');
  const card = el(s, 'div', 'lg-card lg-list');
  for (const a of m.accounts.filter((x) => Math.abs(x.amount) >= 1 && !x.account.startsWith('Assets:Loans')).slice(0, 12)) {
    const row = el(card, 'div', 'lg-row');
    el(row, 'span', 'lg-row-main', a.account.replace(/^Assets:/, '').replace(/^Banking:/, ''));
    el(row, 'span', `lg-row-amount ${a.amount < 0 ? 'is-neg' : ''}`, money(a.amount));
  }
}

function loansCard(root: HTMLElement, m: FinanceModel) {
  if (!m.loans.length) return;
  const s = section(root, 'Loans');
  const card = el(s, 'div', 'lg-card lg-list');
  const shown = m.loans.length > 10 ? [...m.loans.slice(0, 7), ...m.loans.slice(-2)] : m.loans;
  for (const l of shown) {
    const row = el(card, 'div', 'lg-row');
    el(row, 'span', 'lg-row-main', l.name);
    el(row, 'span', 'lg-row-sub', l.amount >= 0 ? 'owes you' : 'you owe');
    el(row, 'span', `lg-row-amount ${l.amount < 0 ? 'is-neg' : 'is-pos'}`, money(Math.abs(l.amount)));
  }
  if (shown.length < m.loans.length) {
    const owed = m.loans.reduce((s2, l) => s2 + l.amount, 0);
    el(card, 'div', 'lg-row lg-muted lg-small', `${m.loans.length - shown.length} more · net ${owed >= 0 ? 'owed to you' : 'you owe'} ${money(Math.abs(owed))}`);
  }
}

function recentCard(root: HTMLElement, m: FinanceModel, a: FinanceActions) {
  const s = section(root, m.unreviewed.length ? `Transactions · ${m.unreviewed.length} to review` : 'Transactions');
  const card = el(s, 'div', 'lg-card lg-list');
  const rows = [...m.unreviewed.slice(0, 8), ...m.recent.filter((r) => !r.unreviewed)].slice(0, 14);
  for (const r of rows) {
    const row = el(card, 'div', `lg-row lg-tx${r.unreviewed ? ' is-unreviewed' : ''}`);
    row.addEventListener('click', () => a.edit(r));
    el(row, 'span', 'lg-row-date', dayLabel(r.date));
    const main = el(row, 'span', 'lg-row-main');
    el(main, 'span', 'lg-tx-payee', r.payee);
    el(main, 'span', 'lg-tx-account', short(r.account));
    if (r.unreviewed) button(row, 'Reviewed', () => a.review(r), 'plain').classList.add('lg-btn-xs');
    el(row, 'span', `lg-row-amount ${r.account.startsWith('Income') ? 'is-pos' : ''}`, money(r.account.startsWith('Income') ? -r.amount : r.amount, true));
  }
}

// ------------------------------------------------------------------ main

/** The Investments tab: performance on the left, holdings and every trade on the right. */
export function renderInvestments(root: HTMLElement, m: FinanceModel, ticker?: string, openTicker?: (sym?: string) => void): void {
  const open = openTicker ?? (() => undefined);
  const t = ticker ? m.analytics?.tickers?.find((x) => x.sym === ticker) : undefined;
  if (t) {
    tickerPageCard(root, m, t, open);
    return;
  }
  const cols = el(root, 'div', 'lg-cols');
  performanceCard(el(cols, 'div', 'lg-col'), m);
  const right = el(cols, 'div', 'lg-col');
  investmentsCard(right, m, false);
  tickersCard(right, m, openTicker ? open : undefined);
  tradesCard(right, m);
}

const STATUS_LABEL: Record<Ticker['status'], string> = { held: 'Held', watch: 'Watching', past: 'Previously owned' };
const priceText = (v: number | null) => (v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 2 }));

/** Held, watched and once-owned tickers with their moves and your result; a click opens one. */
function tickersCard(root: HTMLElement, m: FinanceModel, open?: (sym: string) => void) {
  const ts = m.analytics?.tickers ?? [];
  if (!ts.length) return;
  const s = section(root, 'Tickers');
  const card = el(s, 'div', 'lg-card');
  const t = tableIn(card);
  const head = el(t, 'tr');
  ['', 'Price', '1M', '1Y', '52w', 'Your result USD'].forEach((h, i) => el(head, 'th', i ? 'is-num' : '', h));
  for (const status of ['held', 'watch', 'past'] as const) {
    const group = ts.filter((x) => x.status === status);
    if (!group.length) continue;
    el(el(t, 'tr', 'lg-group'), 'td', 'lg-muted lg-small', STATUS_LABEL[status]).setAttribute('colspan', '6');
    for (const x of group) {
      const row = el(t, 'tr', open ? 'is-clickable' : '');
      if (open) row.addEventListener('click', () => open(x.sym));
      el(row, 'td', 'lg-strong', x.sym);
      el(row, 'td', 'is-num', priceText(x.price));
      el(row, 'td', `is-num ${upDown(x.change['1M'])}`, signedPct(x.change['1M'], 0));
      el(row, 'td', `is-num ${upDown(x.change['1Y'])}`, signedPct(x.change['1Y'], 0));
      el(row, 'td', `is-num ${upDown(x.drawdown)}`, signedPct(x.drawdown, 0));
      el(row, 'td', `is-num ${upDown(x.mine?.total)}`, x.mine ? `${cellUsd(x.mine.total)} · ${signedPct(x.mine.totalPct, 0)}` : '—');
    }
  }
  el(card, 'div', 'lg-muted lg-small', `Watchlist: watch: under investments: in the Alerts note.${open ? ' Click a ticker for its page.' : ''}`);
}

/** One ticker: price moves against the benchmark, a chart with your buys and sales, and your history. */
function tickerPageCard(root: HTMLElement, m: FinanceModel, t: Ticker, open: (sym?: string) => void) {
  const A = m.analytics!;
  const B = A.benchmark;
  const bar = el(root, 'div', 'lg-ticker-bar');
  button(bar, '← Investments', () => open(undefined), 'ghost');
  const list = A.tickers ?? [];
  const i = list.findIndex((x) => x.sym === t.sym);
  if (i > 0) button(bar, `‹ ${list[i - 1].sym}`, () => open(list[i - 1].sym), 'plain');
  if (i >= 0 && i < list.length - 1) button(bar, `${list[i + 1].sym} ›`, () => open(list[i + 1].sym), 'plain');

  const s = section(root, `${t.sym} · ${STATUS_LABEL[t.status]}`);
  const card = el(s, 'div', 'lg-card');
  const stats = el(card, 'div', 'lg-perf-stats');
  const stat = (label: string, value: string, cls: string, sub: string) => {
    const b = el(stats, 'div', 'lg-perf-stat');
    el(b, 'div', 'lg-stat-label', label);
    el(b, 'div', `lg-stat-value ${cls}`, value);
    el(b, 'div', 'lg-stat-sub', sub);
  };
  stat('Price', `${priceText(t.price)} USD`, '', t.status === 'held' ? `you hold ${t.qty.toLocaleString('en-US', { maximumFractionDigits: 4 })}` : STATUS_LABEL[t.status].toLowerCase());
  stat('From 52-week high', signedPct(t.drawdown, 0), upDown(t.drawdown), t.high52 ? `high ${priceText(t.high52)} USD` : '');
  stat('1 year', signedPct(t.change['1Y']), upDown(t.change['1Y']), `${B} ${signedPct(A.benchChange?.['1Y'])}`);
  if (t.mine) stat('Your result', signedUsd(t.mine.total), upDown(t.mine.total), `${signedPct(t.mine.totalPct)} on ${usd(t.mine.cost)} put in`);

  // Price, three years weekly, with your buys and sales.
  const pts = t.series;
  if (pts.length > 2) {
    const W = 600;
    const H = 170;
    const vals = pts.map((p) => p[1]);
    const lo = Math.min(...vals) * 0.97;
    const hi = Math.max(...vals) * 1.03;
    const t0 = Date.parse(pts[0][0]);
    const t1 = Date.parse(pts[pts.length - 1][0]);
    const x = (d: string) => ((Date.parse(d) - t0) / Math.max(1, t1 - t0)) * W;
    const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
    const chart = svg(card, W, H + 18, 'lg-chart');
    const line = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
    shape(chart, 'path', { d: `${line} L${W},${H} L0,${H} Z`, class: 'lg-area lg-area-portfolio' });
    shape(chart, 'path', { d: line, class: 'lg-line lg-line-portfolio' });
    for (const e of t.events) {
      const ex = x(e.date);
      if (ex < 0 || ex > W || e.price == null) continue;
      const ey = Math.min(H, Math.max(0, y(e.price)));
      const dot = shape(chart, 'circle', { cx: ex.toFixed(1), cy: ey.toFixed(1), r: 4, class: `lg-trade-dot is-${e.type}` });
      const tip = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      tip.textContent = `${e.date} ${e.type} ${e.qty} at ${e.price.toFixed(2)} USD`;
      dot.appendChild(tip);
    }
    [pts[0][0], pts[Math.floor(pts.length / 2)][0], pts[pts.length - 1][0]].forEach((d) => {
      const label = shape(chart, 'text', { x: Math.min(W - 20, Math.max(20, x(d))), y: H + 14, 'text-anchor': 'middle', class: 'lg-axis' });
      label.textContent = `${monthLabel(d.slice(0, 7))} ${d.slice(2, 4)}`;
    });
    const legend = el(card, 'div', 'lg-legend');
    el(legend, 'span', 'lg-key is-portfolio', 'Price (USD, split-adjusted)');
    if (t.events.length) {
      el(legend, 'span', 'lg-key is-buy', 'You bought');
      el(legend, 'span', 'lg-key is-sell', 'You sold');
    }
  }

  const ct = tableIn(card);
  const ch = el(ct, 'tr');
  el(ch, 'th', '', 'Change');
  WINDOWS.forEach((k) => el(ch, 'th', 'is-num', k));
  const rows: [string, Record<string, number | null> | undefined][] = [[t.sym, t.change]];
  if (t.sym !== B) rows.push([B, A.benchChange]);
  for (const [label, ch2] of rows) {
    const tr = el(ct, 'tr');
    el(tr, 'td', '', label);
    WINDOWS.forEach((k) => el(tr, 'td', `is-num ${upDown(ch2?.[k])}`, signedPct(ch2?.[k])));
  }

  const M = t.mine;
  if (!M) {
    el(card, 'div', 'lg-muted lg-small', t.status === 'watch' ? 'On your watchlist; no trades in it.' : 'No trades.');
    return;
  }
  // What you hold now and what it cost: the open lots (commissions not included).
  const H = M.held;
  if (H) {
    const ws = section(root, 'What you hold');
    const wc = el(ws, 'div', 'lg-card');
    const st = el(wc, 'div', 'lg-perf-stats');
    const hstat = (label: string, value: string, cls: string, sub: string) => {
      const b = el(st, 'div', 'lg-perf-stat');
      el(b, 'div', 'lg-stat-label', label);
      el(b, 'div', `lg-stat-value ${cls}`, value);
      el(b, 'div', 'lg-stat-sub', sub);
    };
    hstat('Shares', H.qty.toLocaleString('en-US', { maximumFractionDigits: 4 }), '', `${H.lots.length} lot${H.lots.length === 1 ? '' : 's'}`);
    hstat('Cost basis', usd(H.cost), '', H.avg == null ? '' : `avg ${H.avg.toFixed(2)} USD a share`);
    hstat('Worth now', usd(H.value), '', `at ${priceText(t.price)} USD`);
    hstat('Unrealized', signedUsd(H.gain), upDown(H.gain), signedPct(H.gainPct));
    const lt = tableIn(wc);
    const lh = el(lt, 'tr');
    ['Bought', 'Shares', 'Price paid', 'Cost USD', 'Worth now', ''].forEach((h, k) => el(lh, 'th', k ? 'is-num' : '', h));
    for (const l of H.lots) {
      const tr = el(lt, 'tr');
      const g = l.cost ? (l.value / l.cost - 1) * 100 : null;
      el(tr, 'td', 'lg-muted', `${shortDate(l.date, false)} ${l.date.slice(2, 4)}`);
      el(tr, 'td', 'is-num', l.qty.toLocaleString('en-US', { maximumFractionDigits: 4 }));
      el(tr, 'td', 'is-num', l.price.toFixed(2));
      el(tr, 'td', 'is-num', cellNum(l.cost));
      el(tr, 'td', 'is-num', cellNum(l.value));
      el(tr, 'td', `is-num ${upDown(g)}`, signedPct(g, 0));
    }
    el(wc, 'div', 'lg-muted lg-small', 'Cost basis is what the shares still held cost, without commissions.');
  }

  const hs = section(root, 'Your history');
  const hc = el(hs, 'div', 'lg-card');
  const line = (parts: [string, string, string?][]) => {
    const row = el(hc, 'div', 'lg-vs');
    parts.forEach(([label, value, cls]) => {
      el(row, 'span', 'lg-muted', `${label} `);
      el(row, 'b', cls ?? '', `${value}   `);
    });
  };
  line([['Put in', usd(M.cost)], ['got back', usd(M.proceeds)], ...(t.qty ? [['worth now', usd(M.total - M.proceeds + M.cost)] as [string, string]] : [])]);
  line([['Realized', signedUsd(M.realized), upDown(M.realized)], ['unrealized', signedUsd(M.unrealized), upDown(M.unrealized)], ['total', `${signedUsd(M.total)} (${signedPct(M.totalPct)})`, upDown(M.total)]]);
  if (M.neverSold !== null) line([['Had you never sold', signedUsd(M.neverSold), upDown(M.neverSold)], ['your selling added', signedUsd(M.tradingEffect), upDown(M.tradingEffect)]]);
  line([[`${B} with the same money on the same days`, signedUsd(M.benchGain), upDown(M.benchGain)], [`vs ${B}`, signedUsd(M.vsBenchmark), upDown(M.vsBenchmark)]]);
  const et = tableIn(hc);
  const eh = el(et, 'tr');
  ['Date', '', 'Shares', 'Price', 'Amount USD'].forEach((h, k) => el(eh, 'th', k > 1 ? 'is-num' : '', h));
  for (const e of [...t.events].reverse()) {
    const tr = el(et, 'tr');
    el(tr, 'td', 'lg-muted', `${shortDate(e.date, false)} ${e.date.slice(2, 4)}`);
    el(tr, 'td', e.type === 'buy' ? 'is-up' : e.type === 'sell' ? 'is-down' : 'lg-muted', e.type);
    el(tr, 'td', 'is-num', e.qty.toLocaleString('en-US', { maximumFractionDigits: 4 }));
    el(tr, 'td', 'is-num', e.price == null ? '—' : e.price.toFixed(2));
    el(tr, 'td', 'is-num', cellNum(e.amount));
  }
  el(hc, 'div', 'lg-muted lg-small', `${M.buys} buys and ${M.sales} sales since ${shortDate(M.firstBuy, false)} ${M.firstBuy.slice(0, 4)}. "Had you never sold" keeps every share you bought until today.`);
}

export function renderFinance(root: HTMLElement, input: FinanceInput, a: FinanceActions): void {
  root.replaceChildren();
  root.className = 'lg-dash';
  const on = (id: CardId) => input.visible.has(id);

  const bar = el(root, 'div', 'lg-bar');
  el(bar, 'div', 'lg-title', 'Finances');
  const tools = el(bar, 'div', 'lg-tools');
  const preset = presetOf(input.visible);
  button(tools, '+ Transaction', a.add, 'primary');
  button(tools, `Cards${preset ? ` · ${PRESETS.find((p) => p.id === preset)!.label}` : ''}`, a.cards, 'ghost');
  button(tools, 'Ledger', a.openLedger, 'ghost');
  button(tools, 'Refresh', a.refresh, 'ghost');

  const m = input.model;
  if (!m) {
    el(root, 'div', input.error ? 'lg-card lg-error' : 'lg-card lg-muted', input.error ?? input.loading ?? 'Loading…');
    return;
  }
  if (m.analytics) segmented<FinanceTab>(el(root, 'div', 'lg-tabs'), [['dashboard', 'Dashboard'], ['investments', 'Investments']], input.tab ?? 'dashboard', a.tab);
  if (input.tab === 'investments' && m.analytics) {
    renderInvestments(root, m, input.ticker, a.ticker);
    if (input.loading) el(root, 'div', 'lg-muted lg-small', input.loading);
    return;
  }
  segmented<PeriodId>(el(root, 'div', 'lg-periods'), PERIODS.map((p) => [p.id, p.label]), m.period.id, a.period);

  if (on('hero')) hero(root, m);
  if (on('alerts')) alertsCard(root, input.alerts, a);
  if (on('flow')) flowCard(root, m);
  const cols = el(root, 'div', 'lg-cols');
  const left = el(cols, 'div', 'lg-col');
  const right = el(cols, 'div', 'lg-col');
  if (on('budgets')) budgetsCard(left, m);
  if (on('goals')) goalsCard(left, input.goals ?? []);
  if (on('categories')) categoriesCard(left, m);
  if (on('recent')) recentCard(left, m, a);
  if (on('cashflow')) cashflowCard(right, m);
  if (on('networth')) networthCard(right, m);
  if (on('investments')) investmentsCard(right, m);
  if (on('accounts')) accountsCard(right, m);
  if (on('loans')) loansCard(right, m);
  if (!left.childElementCount) left.remove();
  if (!right.childElementCount) right.remove();
  if (cols.childElementCount < 2) cols.classList.add('is-single');
  if (input.loading) el(root, 'div', 'lg-muted lg-small', input.loading);
}
