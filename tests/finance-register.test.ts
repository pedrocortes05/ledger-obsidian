import { register, withParents } from '../src/finance/register';
import { parse } from '../src/parser';
import { settingsWithDefaults } from '../src/settings';

const ledger = `2026/08/01 Salary
    Assets:Checking    $1,000.00
    Income:Acme

2026/09/01 Loan from Acme
    Assets:Checking    $500.00
    Income:Acme:Advance

2026/09/15 Salary
    ; :unreviewed:
    Assets:Checking    $1,000.00
    Income:Acme

2026/09/20 Coffee
    Expenses:Food    $5.00
    Assets:Checking
`;

test('register shows income as positive with a running balance', () => {
  const cache = parse(ledger, settingsWithDefaults({}));
  const reg = register(cache.transactions, 'Income:Acme', { from: '2026-09-01', to: '2026-10-01' }, 'unreviewed');
  expect(reg.sign).toBe(-1);
  // Newest first, sub-accounts included, August outside the period.
  expect(reg.rows.map((r) => [r.date, r.amount, r.balance, r.unreviewed])).toEqual([
    ['2026-09-15', 1000, 2500, true],
    ['2026-09-01', 500, 1500, false],
  ]);
  expect(reg.total).toBe(1500);
  expect(reg.balance).toBe(2500);
  expect(reg.rows[0].account).toBe('Assets:Checking');
});

test('withParents lists every parent account', () => {
  expect(withParents(['Income:Acme:Advance']).sort()).toEqual(['Income', 'Income:Acme', 'Income:Acme:Advance']);
});
