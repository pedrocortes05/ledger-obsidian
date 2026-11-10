/**
 * Finance alerts: built-in checks plus user rules from a ```ledger-alerts```
 * YAML block (Atlas/Finance/Alerts.md by default), read by both the Obsidian
 * dashboard and the `finance` terminal app.
 *
 *   builtin:
 *     budget: { over: 100, pace: 120 }      # % of budget; pace = on track to overshoot
 *     runway: { min: 3 }                    # months
 *     unreviewed: { max: 0 }
 *     unknown: { account: Expenses:Unknown, days: 60 }
 *     burn: { pct: 125 }                    # month pace vs 3-month average
 *     large: { min: 10000, days: 7 }
 *     loans: { min: 1000 }                  # someone owes you at least this
 *     savings: { min: 20 }                  # year-to-date savings rate %
 *     parse-errors: {}
 *   rules:
 *     - when: payee ~ uber and amount > 400
 *       say: "pricey ride: {payee} {amount} on {date}"
 *
 * Rule fields, per posting: date, days-ago, weekday, payee, account,
 * category (Expenses:Food → Food), amount ($ when the posting is in $,
 * else the written quantity), commodity, status (cleared/pending/none),
 * type (expense/income/asset/liability), tags, note, plus metadata keys.
 * Pure.
 */

import { EnhancedTransaction, getPostings } from '../parser';
import { GoalConfig, parseGoals } from './goals';
import { Expr, Fields, Level, message, parseCondition, RuleError, test } from './condition';
import { FinanceModel } from './model';

export type { Level } from './condition';

export interface FinanceAlert {
  level: Level;
  text: string;
  source: string;
}

export interface FinanceRule {
  when: string;
  say: string;
  level: Level;
  days: number;
  count: number;
}

export const BUILTIN_DEFAULTS: Record<string, Record<string, unknown>> = {
  budget: { level: 'warn', over: 100, pace: 120 },
  runway: { level: 'warn', min: 3 },
  unreviewed: { level: 'info', max: 0 },
  pending: { level: 'info', days: 3 },
  unknown: { level: 'warn', account: 'Expenses:Unknown', days: 60 },
  burn: { level: 'warn', pct: 125 },
  large: { level: 'info', min: 10000, days: 7 },
  loans: { level: 'info', min: 1000 },
  savings: { level: 'warn', min: 20 },
  investments: { level: 'warn', stale: 2 },
  'parse-errors': { level: 'bad' },
};

export interface AlertConfig {
  builtin: Record<string, Record<string, unknown> | false>;
  rules: FinanceRule[];
  /** Savings goals (goals.ts), also from this note. */
  goals: GoalConfig[];
  errors: string[];
}

export function parseRule(raw: unknown, i: number): FinanceRule {
  if (!raw || typeof raw !== 'object') throw new RuleError(`rule ${i + 1}: must be a mapping with when/say`);
  const o = raw as Record<string, unknown>;
  const when = String(o['when'] ?? '').trim();
  const say = String(o['say'] ?? '').trim();
  if (!when || !say) throw new RuleError(`rule ${i + 1}: needs both when: and say:`);
  try { parseCondition(when); } catch (e) { throw new RuleError(`rule ${i + 1}: ${(e as Error).message}`); }
  const level = String(o['level'] ?? 'warn') as Level;
  if (!['bad', 'warn', 'info'].includes(level)) throw new RuleError(`rule ${i + 1}: level must be bad, warn or info`);
  return { when, say, level, days: Number(o['days'] ?? 30) || 30, count: Number(o['count'] ?? 1) || 1 };
}

export function parseAlertConfig(raw: unknown): AlertConfig {
  const cfg: AlertConfig = { builtin: {}, rules: [], goals: [], errors: [] };
  if (!raw || typeof raw !== 'object') return cfg;
  const o = raw as Record<string, unknown>;
  for (const [id, v] of Object.entries((o['builtin'] ?? {}) as Record<string, unknown>)) {
    if (!(id in BUILTIN_DEFAULTS)) { cfg.errors.push(`builtin: unknown check "${id}" (known: ${Object.keys(BUILTIN_DEFAULTS).join(', ')})`); continue; }
    if (v === false || v === 'off') cfg.builtin[id] = false;
    else if (v && typeof v === 'object') cfg.builtin[id] = v as Record<string, unknown>;
  }
  const rules = o['rules'];
  if (Array.isArray(rules)) rules.forEach((r, i) => { try { cfg.rules.push(parseRule(r, i)); } catch (e) { cfg.errors.push((e as Error).message); } });
  else if (rules !== undefined && rules !== null) cfg.errors.push('rules: must be a list');
  cfg.goals = parseGoals(o['goals'], cfg.errors);
  return cfg;
}

// ------------------------------------------------------------------ fields

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const WEEKDAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export interface PostingFields {
  tx: EnhancedTransaction;
  fields: Fields;
}

/** One row per real posting, with the fields rules can use. */
export function postingFields(transactions: EnhancedTransaction[], today: string, since: string): PostingFields[] {
  const out: PostingFields[] = [];
  for (const tx of transactions) {
    const v = tx.value;
    if (v.dateISO < since || v.dateISO > today) continue;
    const tags = [v.comment ?? '', ...v.expenselines.map((l) => l.comment ?? '')].join(' ').match(/:[\w-]+(?=:)/g)?.map((t) => t.slice(1)) ?? [];
    for (const p of getPostings(tx)) {
      if (p.virtual !== '') continue;
      const usd = p.amounts.filter((a) => a.commodity === '$').reduce((s, a) => s + a.quantity, 0);
      const acc = p.dealiasedAccount;
      const top = acc.split(':')[0].toLowerCase();
      out.push({
        tx,
        fields: {
          ...Object.fromEntries(Object.entries(v.metadata ?? {}).map(([k, val]) => [k.toLowerCase(), val])),
          date: v.dateISO,
          'days-ago': daysBetween(v.dateISO, today),
          weekday: WEEKDAY[new Date(`${v.dateISO}T12:00:00Z`).getUTCDay()],
          payee: v.payee,
          account: acc,
          category: acc.startsWith('Expenses:') ? acc.split(':')[1] : '',
          amount: usd || p.amount,
          commodity: usd ? '$' : p.currency,
          status: v.status === '*' ? 'cleared' : v.status === '!' ? 'pending' : 'none',
          type: top === 'expenses' ? 'expense' : top === 'income' ? 'income' : top === 'assets' ? 'asset' : top === 'liabilities' ? 'liability' : top,
          tags: tags.join(' '),
          note: v.comment ?? '',
        },
      });
    }
  }
  return out;
}

export function evaluateRule(rule: FinanceRule, rows: PostingFields[], today: string): { text: string; count: number } | undefined {
  const expr: Expr = parseCondition(rule.when);
  const matches = rows.filter((r) => Number(r.fields['days-ago']) <= rule.days && test(expr, r.fields));
  if (matches.length < rule.count) return undefined;
  const latest = matches.reduce((a, b) => (String(b.fields['date']) > String(a.fields['date']) ? b : a));
  const f = { ...latest.fields, amount: typeof latest.fields['amount'] === 'number' ? Math.round((latest.fields['amount'] as number) * 100) / 100 : latest.fields['amount'] };
  void today;
  return { text: message(rule.say, f, matches.length), count: matches.length };
}

// ------------------------------------------------------------------ checks

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

export function financeAlerts(m: FinanceModel, cfg: AlertConfig, parseErrors = 0): FinanceAlert[] {
  const out: FinanceAlert[] = [];
  const param = (id: string): Record<string, unknown> | false => {
    const v = cfg.builtin[id];
    return v === false ? false : { ...BUILTIN_DEFAULTS[id], ...(v ?? {}) };
  };
  const lvl = (p: Record<string, unknown>): Level => (['bad', 'warn', 'info'].includes(String(p['level'])) ? String(p['level']) as Level : 'warn');
  const n = (p: Record<string, unknown>, k: string) => Number(p[k]);
  const short = (a: string) => a.split(':').slice(-1)[0];

  let p = param('parse-errors');
  if (p && parseErrors) out.push({ level: lvl(p), source: 'parse-errors', text: `${parseErrors} problem${parseErrors > 1 ? 's' : ''} in the ledger file — ledger-cli may reject it` });

  p = param('budget');
  if (p) {
    for (const b of m.budgets) {
      if (b.budget <= 0) continue;
      if (b.spent > b.budget * (n(p, 'over') / 100)) {
        out.push({ level: 'bad', source: 'budget', text: `${short(b.account)} over budget: ${money(b.spent)} of ${money(b.budget)}` });
      } else if (b.pace > n(p, 'pace') / 100 && b.spent > b.budget * 0.25) {
        out.push({ level: lvl(p), source: 'budget', text: `${short(b.account)} on pace to overshoot: ${money(b.spent)} of ${money(b.budget)} (${Math.round(b.pace * 100)}% pace)` });
      }
    }
  }

  p = param('runway');
  if (p && m.runway !== undefined && m.runway < n(p, 'min')) out.push({ level: lvl(p), source: 'runway', text: `runway ${m.runway.toFixed(1)} months — under ${n(p, 'min')}` });

  p = param('unreviewed');
  if (p && m.unreviewed.length > n(p, 'max')) {
    const oldest = m.unreviewed.reduce((a, b) => (b.date < a.date ? b : a));
    out.push({ level: lvl(p), source: 'unreviewed', text: `${m.unreviewed.length} unreviewed transactions (oldest ${oldest.date})` });
  }

  // A ! left on for days: it posted and was never cleared, or it never went through.
  p = param('pending');
  if (p) {
    const old = m.pending.filter((r) => daysBetween(r.date, m.today) >= n(p as Record<string, unknown>, 'days'));
    if (old.length) {
      const oldest = old.reduce((a, b) => (b.date < a.date ? b : a));
      out.push({ level: lvl(p), source: 'pending', text: `${old.length} transaction${old.length > 1 ? 's' : ''} still pending after ${n(p, 'days')}+ days (oldest ${oldest.date}): clear the ! once posted` });
    }
  }

  p = param('unknown');
  if (p) {
    const since = new Date(Date.parse(`${m.today}T12:00:00Z`) - n(p, 'days') * 86400000).toISOString().slice(0, 10);
    const acc = String(p['account']);
    const unk = m.postings.filter((x) => (x.account === acc || x.account.startsWith(`${acc}:`)) && x.date >= since);
    if (unk.length) out.push({ level: lvl(p), source: 'unknown', text: `${unk.length} postings to ${acc} in ${n(p, 'days')} days (${money(unk.reduce((s, x) => s + x.amount, 0))}) — categorise them` });
  }

  p = param('burn');
  if (p && m.period.id === 'month' && m.burn > 0) {
    const day = Number(m.today.slice(8));
    const days = new Date(Date.UTC(Number(m.today.slice(0, 4)), Number(m.today.slice(5, 7)), 0)).getUTCDate();
    const projected = day >= 5 ? (m.expenses / day) * days : 0;
    if (projected > m.burn * (n(p, 'pct') / 100)) {
      out.push({ level: lvl(p), source: 'burn', text: `spending on pace for ${money(projected)} this month — ${Math.round((projected / m.burn - 1) * 100)}% above the 3-month average` });
    }
  }

  p = param('large');
  if (p) {
    const since = new Date(Date.parse(`${m.today}T12:00:00Z`) - n(p, 'days') * 86400000).toISOString().slice(0, 10);
    const minLarge = n(p, 'min');
    const big = m.postings.filter((x) => x.account.startsWith('Expenses') && x.date >= since && x.amount >= minLarge);
    for (const x of big.slice(0, 3)) out.push({ level: lvl(p), source: 'large', text: `large expense: ${x.payee} ${money(x.amount)} (${short(x.account)}, ${x.date})` });
  }

  p = param('loans');
  if (p) {
    for (const l of m.loans.filter((x) => x.amount >= n(p as Record<string, unknown>, 'min')).slice(0, 4)) {
      out.push({ level: lvl(p), source: 'loans', text: `${l.name} owes you ${money(l.amount)}` });
    }
  }

  const sv = param('savings');
  if (sv && m.period.id === 'ytd' && m.savingsRate !== undefined && m.savingsRate * 100 < n(sv, 'min')) {
    out.push({ level: lvl(sv), source: 'savings', text: `savings rate ${Math.round(m.savingsRate * 100)}% this year — under ${n(sv, 'min')}%` });
  }

  // Drift and dips are judged by investments.py against the investments:
  // section of the Alerts note; here they only show, with their own level.
  p = param('investments');
  if (p && m.analytics) {
    for (const s of m.analytics.signals) out.push({ level: s.level, source: `investments ${s.kind}`, text: s.message });
    const age = Math.round((Date.parse(`${m.today}T12:00:00Z`) - Date.parse(`${m.analytics.today}T12:00:00Z`)) / 86400000);
    if (age > n(p, 'stale')) out.push({ level: lvl(p), source: 'investments', text: `investment analytics are ${age} days old — is the ledger-dashboard timer running?` });
  }

  if (cfg.rules.length) {
    const longest = Math.max(...cfg.rules.map((r) => r.days));
    const since = new Date(Date.parse(`${m.today}T12:00:00Z`) - longest * 86400000).toISOString().slice(0, 10);
    const rows = postingFields(m.transactions, m.today, since);
    cfg.rules.forEach((rule, i) => {
      try {
        const hit = evaluateRule(rule, rows, m.today);
        if (hit) out.push({ level: rule.level, source: `rule ${i + 1}`, text: hit.text });
      } catch (e) {
        out.push({ level: 'bad', source: `rule ${i + 1}`, text: `rule ${i + 1} failed: ${(e as Error).message}` });
      }
    });
  }
  for (const e of cfg.errors) out.push({ level: 'bad', source: 'config', text: `Alerts note: ${e}` });
  return out;
}
