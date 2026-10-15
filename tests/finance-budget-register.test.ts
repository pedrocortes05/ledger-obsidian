import { budgetFor, budgetOn, parseBudgets, saveBudgets } from '../src/finance/budgets';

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

test('saving budgets replaces the block from that date or adds one after the last', () => {
  const file = `2025/12/31 Rent\n    Expenses:Rent    $100.00\n    Assets:Checking\n\n${ledger}\n2026/10/01 Lunch\n    Expenses:Food:Restaurants    $10.00\n    Assets:Checking\n`;
  // Same date: replaced in place, balanced against Equity:Budget.
  const a = saveBudgets(file, '2026-09-01', { 'Expenses:Food:Restaurants': 1100 });
  expect(a.replaced).toBe(true);
  expect(a.text).toContain('~ Monthly from 2026/09/01\n    Expenses:Food:Restaurants    $1100.00\n    Equity:Budget\n\n2026/10/01 Lunch');
  expect(budgetOn(parseBudgets(a.text), '2026-10-01')).toEqual({ 'Expenses:Food:Restaurants': 1100 });
  // New date: a new block after the last one; earlier months untouched.
  const b = saveBudgets(file, '2026-11-01', { 'Expenses:Food:Restaurants': 900, 'Expenses:Food:Matcha': 300 });
  expect(b.replaced).toBe(false);
  const blocks = parseBudgets(b.text);
  expect(blocks).toHaveLength(3);
  expect(budgetOn(blocks, '2026-10-15')).toEqual({ 'Expenses:Food:Restaurants': 1200 });
  expect(budgetOn(blocks, '2026-11-02')).toEqual({ 'Expenses:Food:Restaurants': 900, 'Expenses:Food:Matcha': 300 });
  expect(b.text).toContain('2026/10/01 Lunch');
});

test('the block with the latest start wins, wherever it is in the file', () => {
  const b = parseBudgets(`~ Monthly from 2026/06/01\n    Expenses:A    $2.00\n    Equity:Budget\n\n~ Monthly from 2026/01/01\n    Expenses:A    $1.00\n    Equity:Budget\n`);
  expect(budgetOn(b, '2026-07-01')).toEqual({ 'Expenses:A': 2 });
  expect(budgetOn(b, '2026-02-01')).toEqual({ 'Expenses:A': 1 });
});
