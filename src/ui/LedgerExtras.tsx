/**
 * The finance dashboard's numbers where you work on the file: an alerts strip
 * that opens what to fix, the monthly budgets and savings goals (same logic
 * as the dashboard), and events with what they received and spent.
 */

import type { FinanceAlert } from '../finance/alerts';
import { BudgetBlock, budgetsIn } from '../finance/budgets';
import { EventNote, eventTotals } from '../finance/events';
import type { Goal } from '../finance/goals';
import type { FinanceModel } from '../finance/model';
import { EnhancedTransaction, getPostings } from '../parser';
import React from 'react';

/** What the ledger view gets from the finance service (desktop, default ledger file). */
export interface LedgerExtras {
  alerts: FinanceAlert[];
  budgets: BudgetBlock[];
  goals: Goal[];
  notes: EventNote[];
  openNote: (name: string) => void;
  /** The finance model, for the Investments tab (its analytics come from investments.json). */
  model?: FinanceModel;
}

const money = (n: number): string => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const under = (account: string, parent: string): boolean => account === parent || account.startsWith(`${parent}:`);
const ICON: Record<string, string> = { bad: '✗', warn: '!', info: 'i' };

const RANK: Record<string, number> = { bad: 0, warn: 1, info: 2 };
const MAX_CHIPS = 6;

/**
 * The alerts as one-line chips, worst first; those with somewhere to go open
 * it. Several from one check (broken event links) become one chip, and past
 * MAX_CHIPS a "+N more" chip shows the rest.
 */
export const AlertsStrip: React.FC<{
  alerts: FinanceAlert[];
  open: (alert: FinanceAlert) => boolean;
}> = ({ alerts, open }): JSX.Element | null => {
  const [all, setAll] = React.useState(false);
  const chips = React.useMemo(() => {
    const bySource = new Map<string, FinanceAlert[]>();
    for (const a of alerts) bySource.set(a.source, [...(bySource.get(a.source) ?? []), a]);
    const out: { alert: FinanceAlert; full: string }[] = [];
    for (const [source, list] of bySource) {
      if (list.length > 2 && !/^(loans|rule)/.test(source)) {
        const level = list.reduce((m, a) => (RANK[a.level] < RANK[m] ? a.level : m), list[0].level);
        out.push({ alert: { level, source, text: `${list.length} ${source} alerts` }, full: list.map((a) => a.text).join('\n') });
      } else for (const a of list) out.push({ alert: a, full: a.text });
    }
    return out.sort((a, b) => RANK[a.alert.level] - RANK[b.alert.level]);
  }, [alerts]);
  if (!chips.length) return null;
  const shown = all ? chips : chips.slice(0, MAX_CHIPS);
  return (
    <div className="ledger-alerts-strip">
      {shown.map(({ alert, full }, i) => (
        <button key={i} className={`ledger-alert-chip is-${alert.level}`} title={full} onClick={() => open(alert)}>
          <span className="ledger-alert-icon">{ICON[alert.level] ?? 'i'}</span>
          <span className="ledger-alert-text">{alert.text}</span>
        </button>
      ))}
      {chips.length > MAX_CHIPS && (
        <button className="ledger-alert-chip is-more" onClick={() => setAll(!all)}>
          {all ? 'fewer' : `+${chips.length - MAX_CHIPS} more`}
        </button>
      )}
    </div>
  );
};

/** Monthly budgets over the range: the budget in force each month, summed, against what was spent. */
export const MonthlyBudgets: React.FC<{
  transactions: EnhancedTransaction[];
  budgets: BudgetBlock[];
  startISO: string;
  endISO: string;
  onSelectAccount: (account: string) => void;
}> = (props): JSX.Element | null => {
  const rows = React.useMemo(() => {
    const limits = budgetsIn(props.budgets, props.startISO, props.endISO);
    return Object.entries(limits).map(([account, limit]) => {
      let spent = 0;
      for (const tx of props.transactions) {
        if (tx.value.dateISO < props.startISO || tx.value.dateISO >= props.endISO) continue;
        for (const p of getPostings(tx)) {
          if (p.virtual === '' && under(p.dealiasedAccount, account)) spent += p.amounts.filter((a) => a.commodity === '$').reduce((s, a) => s + a.quantity, 0);
        }
      }
      return { account, limit, spent };
    }).sort((a, b) => b.spent / (b.limit || 1) - a.spent / (a.limit || 1));
  }, [props.transactions, props.budgets, props.startISO, props.endISO]);
  if (!rows.length) return null;
  return (
    <>
      <h3>Monthly budgets</h3>
      <table>
        <thead>
          <tr>
            <th>Budget</th>
            <th className="ledger-number">Spent</th>
            <th className="ledger-number">Limit</th>
            <th className="ledger-number">Left</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.account} className="ledger-clickable" onClick={() => props.onSelectAccount(r.account)}>
              <td>{r.account.replace(/^Expenses:/, '')}</td>
              <td className="ledger-number">{money(r.spent)}</td>
              <td className="ledger-number">{money(r.limit)}</td>
              <td className={`ledger-number${r.limit - r.spent < 0 ? ' ledger-negative' : ''}`}>{money(r.limit - r.spent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
};

/** Savings goals: set aside, target, and where the money is. */
export const GoalsSection: React.FC<{
  goals: Goal[];
  onSelectAccount: (account: string) => void;
}> = ({ goals, onSelectAccount }): JSX.Element | null => {
  if (!goals.length) return null;
  return (
    <>
      <h3>Savings goals</h3>
      <table>
        <thead>
          <tr>
            <th>Goal · where it is</th>
            <th className="ledger-number">Set aside</th>
            <th className="ledger-number">Target</th>
            <th className="ledger-number">To go</th>
          </tr>
        </thead>
        <tbody>
          {goals.map((g) => (
            <React.Fragment key={g.name}>
              <tr>
                <td><strong>{g.name}</strong>{g.target ? ` · ${Math.round((g.pct ?? 0) * 100)}%` : ''}{g.by ? ` · ${g.perMonth !== undefined ? `${money(g.perMonth)}/month to ${g.by}` : g.by}` : ''}</td>
                <td className="ledger-number">{money(g.saved)}</td>
                <td className="ledger-number">{g.target ? money(g.target) : '—'}</td>
                <td className="ledger-number">{g.left !== undefined ? money(g.left) : '—'}</td>
              </tr>
              {g.parts.map((p) => (
                <tr key={p.account} className="ledger-clickable ledger-subrow" onClick={() => onSelectAccount(`${p.account}:${g.name}`)}>
                  <td className="ledger-muted">{p.account.replace(/^Assets:/, '')}</td>
                  <td className="ledger-number ledger-muted">{money(p.amount)}</td>
                  <td />
                  <td />
                </tr>
              ))}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </>
  );
};

/** Events in the range: what their transactions received and spent; a row filters the transactions to it. */
export const EventsTab: React.FC<{
  transactions: EnhancedTransaction[];
  notes: EventNote[];
  startISO: string;
  endISO: string;
  onSelect: (name: string) => void;
  openNote: (name: string) => void;
}> = (props): JSX.Element => {
  const rows = React.useMemo(
    () => eventTotals(props.transactions, props.notes, 'unreviewed', { from: props.startISO, to: props.endISO }),
    [props.transactions, props.notes, props.startISO, props.endISO],
  );
  if (!rows.length) {
    return <p className="ledger-muted">No transactions tagged <code>; event: [[Note]]</code> in this range.</p>;
  }
  const spent = rows.reduce((s, r) => s + r.spent, 0);
  return (
    <>
      <p className="ledger-muted">{rows.length} events · spent {money(spent)}</p>
      <table>
        <thead>
          <tr>
            <th>Event</th>
            <th className="ledger-number">Received</th>
            <th className="ledger-number">Spent</th>
            <th className="ledger-number">Net</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="ledger-clickable" title="Show its transactions" onClick={() => props.onSelect(r.name)}>
              <td>
                {r.name}{' '}
                <span className="ledger-muted">· {r.count}</span>{' '}
                {r.note ? (
                  <a className="ledger-event-open" onClick={(e) => { e.stopPropagation(); props.openNote(r.name); }}>open note</a>
                ) : (
                  <span className="ledger-negative">no note</span>
                )}
              </td>
              <td className="ledger-number">{r.received ? money(r.received) : ''}</td>
              <td className="ledger-number">{money(r.spent)}</td>
              <td className="ledger-number">{r.received ? money(r.received - r.spent) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
};
