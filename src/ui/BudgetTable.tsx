import { makeBudgetRows, PostingPredicate } from '../balance-utils';
import { TransactionCache } from '../parser';
import { formatSigned } from './Charts';
import { GoalsSection, LedgerExtras, MonthlyBudgets } from './LedgerExtras';
import React from 'react';
import styled from 'styled-components';

export const TableStyles = styled.div`
  overflow-x: auto;

  table {
    width: 100%;
    border-spacing: 0;
    border: 1px solid var(--background-modifier-border);
  }

  th {
    text-align: left;
    background: var(--background-primary-alt);
  }

  th,
  td {
    padding: 0.4rem 0.5rem;
    border-bottom: 1px solid var(--background-modifier-border);
  }

  td.ledger-number,
  th.ledger-number {
    text-align: right;
    white-space: nowrap;
  }

  .ledger-negative {
    color: var(--text-error);
  }

  tr.ledger-clickable {
    cursor: pointer;
  }

  tr.ledger-clickable:hover {
    background: var(--background-secondary);
  }
`;

/**
 * BudgetTable: the monthly budgets and savings goals (with the finance
 * dashboard's logic, when it is available), then every envelope — a virtual
 * account such as (Budget:Boston): what was added and spent in the range and
 * what remains at its end. Real accounts that only appear in virtual
 * postings (a goal's [Assets:Savings] earmarks) aren't envelopes.
 */
export const BudgetTable: React.FC<{
  txCache: TransactionCache;
  startISO: string;
  endISO: string;
  include?: PostingPredicate;
  onSelectAccount: (account: string) => void;
  extras?: LedgerExtras;
}> = (props): JSX.Element => {
  const envelopes = React.useMemo(
    () => props.txCache.virtualAccounts.filter((a) => !/^(Assets|Liabilities|Equity|Income|Expenses)(:|$)/.test(a)),
    [props.txCache],
  );
  const rows = React.useMemo(
    () =>
      makeBudgetRows(
        props.txCache.transactions,
        envelopes,
        props.startISO,
        props.endISO,
        props.include,
      ),
    [props.txCache, envelopes, props.startISO, props.endISO, props.include],
  );

  const extras = props.extras && (
    <>
      <MonthlyBudgets transactions={props.txCache.transactions} budgets={props.extras.budgets} startISO={props.startISO} endISO={props.endISO} onSelectAccount={props.onSelectAccount} />
      <GoalsSection goals={props.extras.goals} onSelectAccount={props.onSelectAccount} />
    </>
  );
  if (rows.length === 0) {
    return (
      <TableStyles>
        {extras}
        <p className="ledger-muted">
          No envelopes. An envelope is a virtual account such as{' '}
          <code>(Budget:Trip) -$50</code>.
        </p>
      </TableStyles>
    );
  }

  return (
    <TableStyles>
      {extras}
      {props.extras && <h3>Envelopes</h3>}
      <table>
        <thead>
          <tr>
            <th>Budget</th>
            <th className="ledger-number">Added</th>
            <th className="ledger-number">Spent</th>
            <th className="ledger-number">Remaining</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={`${row.account} ${row.commodity}`}
              className="ledger-clickable"
              onClick={() => props.onSelectAccount(row.account)}
            >
              <td>{row.account}</td>
              <td className="ledger-number">
                {formatSigned(props.txCache, row.commodity, row.added)}
              </td>
              <td className="ledger-number">
                {formatSigned(props.txCache, row.commodity, row.spent)}
              </td>
              <td
                className={
                  'ledger-number' +
                  (row.remaining < 0 ? ' ledger-negative' : '')
                }
              >
                {formatSigned(props.txCache, row.commodity, row.remaining)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableStyles>
  );
};
