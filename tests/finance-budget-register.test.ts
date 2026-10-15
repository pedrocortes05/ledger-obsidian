import { budgetFor, parseBudgets } from '../src/finance/budgets';

const ledger = `~ Monthly from 2026/01/01
    Expenses:Food:Restaurants    $1800.00
    Expenses:Social:Cinema    $700.00
    Assets:Checking

~ Monthly from 2026/09/01
    Expenses:Food:Restaurants    $1200.00
    Assets:Checking
`;

test('a budget over a period sums the budget in force each month', () => {
  const b = parseBudgets(ledger);
  // One month.
  expect(budgetFor(b, 'Expenses:Food:Restaurants', '2026-10-01', '2026-10-16')).toBe(1200);
  // Jul–Sep: two months of the first block, then the second.
  expect(budgetFor(b, 'Expenses:Food:Restaurants', '2026-07-01', '2026-10-01')).toBe(1800 + 1800 + 1200);
  // The second block replaces the first, so Cinema has no budget from September.
  expect(budgetFor(b, 'Expenses:Social:Cinema', '2026-08-01', '2026-10-01')).toBe(700);
  // Months before any budget add nothing.
  expect(budgetFor(b, 'Expenses:Social:Cinema', '2020-01-01', '2026-03-01')).toBe(1400);
});
