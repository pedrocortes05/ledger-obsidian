/**
 * Savings goals with ledger's balanced virtual postings: money stays where it
 * is, and the part meant for a goal moves into a `…:<Goal>` sub-account of
 * the account that holds it.
 *
 *   2026/10/19 Set aside for the camera
 *       [Assets:Cash:Jar:Camera]    $2,500.00
 *       [Assets:Cash:Jar]           -$2,500.00
 *
 * The pot is every `…:Camera` account; an account's own balance is what's
 * free in it. Totals don't change, so net worth and liquid stay as they are.
 * Targets and dates come from the Alerts note:
 *
 *   goals:
 *     Camera: { target: 30000, by: 2027-06 }
 *
 * Pure: balances are each account's own valued balance (Valued.balances).
 */

import type { FinanceAlert } from './alerts';

export interface GoalConfig {
  name: string;
  target?: number;
  /** YYYY-MM or YYYY-MM-DD. */
  by?: string;
}

export interface Goal extends GoalConfig {
  saved: number;
  /** Where the pot is: the account holding each part, largest first. */
  parts: { account: string; amount: number }[];
  left?: number;
  pct?: number;
  /** To reach the target by the date, from today: months left and $ per month. */
  months?: number;
  perMonth?: number;
}

/** goals: from the Alerts note, as a mapping name → { target, by } (or a list with name:). */
export function parseGoals(raw: unknown, errors: string[] = []): GoalConfig[] {
  if (raw === undefined || raw === null) return [];
  const entries: [string, unknown][] = Array.isArray(raw)
    ? raw.map((g, i) => [String((g as Record<string, unknown>)?.['name'] ?? `goal ${i + 1}`), g])
    : typeof raw === 'object' ? Object.entries(raw as Record<string, unknown>) : [];
  if (!entries.length && typeof raw !== 'object') errors.push('goals: must be a mapping, e.g. Camera: { target: 30000 }');
  return entries.map(([name, v]) => {
    const o = (v && typeof v === 'object' ? v : { target: v }) as Record<string, unknown>;
    const target = o['target'] === undefined || o['target'] === null || o['target'] === '' ? undefined : Number(String(o['target']).replace(/[$,]/g, ''));
    if (target !== undefined && !(target > 0)) errors.push(`goals: ${name}: target must be a positive number`);
    const by = o['by'] instanceof Date ? (o['by'] as Date).toISOString().slice(0, 10) : o['by'] === undefined || o['by'] === null ? undefined : String(o['by']).trim();
    if (by && !/^\d{4}-\d{2}(-\d{2})?$/.test(by)) errors.push(`goals: ${name}: by must be YYYY-MM or YYYY-MM-DD`);
    return { name: name.trim(), target: target && target > 0 ? target : undefined, by: by && /^\d{4}-\d{2}(-\d{2})?$/.test(by) ? by : undefined };
  }).filter((g) => g.name);
}

/** The account a goal's sub-account belongs to: `Assets:Cash:Jar:Camera` → `Assets:Cash:Jar`. */
export const sourceOf = (account: string, goal: string): string | undefined =>
  account.endsWith(`:${goal}`) ? account.slice(0, -goal.length - 1) : undefined;

const monthsBetween = (today: string, by: string): number => {
  const [y1, m1, d1] = today.split('-').map(Number);
  const [y2, m2, d2 = 28] = by.split('-').map(Number);
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) + (d2 - d1) / 30);
};

/** Each configured goal with what's set aside, where, and what's still needed. */
export function goals(balances: Record<string, number>, config: GoalConfig[], today: string): Goal[] {
  return config.map((g) => {
    const parts = Object.entries(balances)
      .map(([account, amount]) => ({ account: sourceOf(account, g.name), amount }))
      .filter((p): p is { account: string; amount: number } => !!p.account && Math.abs(p.amount) > 0.005)
      .sort((a, b) => b.amount - a.amount);
    const saved = parts.reduce((s, p) => s + p.amount, 0);
    const out: Goal = { ...g, saved, parts };
    if (g.target) {
      out.left = Math.max(0, g.target - saved);
      out.pct = saved / g.target;
      if (g.by) {
        out.months = monthsBetween(today, g.by);
        out.perMonth = out.left > 0 ? (out.months >= 1 ? out.left / out.months : out.left) : 0;
      }
    }
    return out;
  });
}

/** What's free in an account: its own balance (the goal parts are its sub-accounts). */
export const freeIn = (balances: Record<string, number>, account: string): number => balances[account] ?? 0;

/** Accounts with money set aside whose free part went below zero: goal money was spent. */
export function overdrawn(balances: Record<string, number>, config: GoalConfig[]): { account: string; free: number; goals: string[] }[] {
  const by = new Map<string, string[]>();
  for (const g of config) for (const account of Object.keys(balances)) {
    const src = sourceOf(account, g.name);
    if (src && (balances[account] ?? 0) > 0.005) by.set(src, [...(by.get(src) ?? []), g.name]);
  }
  return [...by].filter(([account]) => freeIn(balances, account) < -0.005).map(([account, gs]) => ({ account, free: freeIn(balances, account), goals: gs }));
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const short = (a: string) => a.split(':').slice(-2).join(':');

export function goalAlerts(balances: Record<string, number>, config: GoalConfig[]): FinanceAlert[] {
  return overdrawn(balances, config).map((o) => ({
    level: 'warn',
    source: 'goals',
    text: `${short(o.account)} is ${money(-o.free)} short of what's set aside for ${o.goals.join(', ')} — move the earmark or top it up`,
  }));
}

/** A set-aside entry: for each account, a balanced virtual move into its goal sub-account (negative takes it back). */
export function setAsideText(date: string, goal: string, amounts: Record<string, number>, payee = `Set aside for ${goal}`): string {
  const lines = [`${date.replace(/-/g, '/')} ${payee}`];
  for (const [account, amount] of Object.entries(amounts)) {
    if (Math.abs(amount) < 0.005) continue;
    const f = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    lines.push(`    [${account}:${goal}]    ${f(amount)}`, `    [${account}]    ${f(-amount)}`);
  }
  return lines.join('\n');
}
