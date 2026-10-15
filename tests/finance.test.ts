import { parseBudgets, budgetOn } from '../src/finance/budgets';
import { buildModel, DEFAULT_CONFIG, periodOf } from '../src/finance/model';
import { dollars, monthEnds, Valued } from '../src/finance/valuation';

describe('dollars', () => {
  test('reads the $ part of ledger amounts', () => {
    expect(dollars('$1,234.50')).toBe(1234.5);
    expect(dollars('$-1,234.50')).toBe(-1234.5);
    expect(dollars('-$12')).toBe(-12);
    expect(dollars('$3,505.52\n134.41 EUR')).toBe(3505.52);
    expect(dollars('134.41 EUR')).toBeUndefined();
  });
  test('month ends', () => {
    expect(monthEnds('2026-10-01', 3)).toEqual(['2026-08-01', '2026-09-01', '2026-10-01']);
  });
});

describe('budgets', () => {
  const text = `~ Monthly from 2025/10/01
\tExpenses:Food:Restaurants    $900.00
\tAssets:Checking

~ Monthly from 2026/01/01
\tExpenses:Food:Restaurants    $1800.00
\tExpenses:Social:Cinema    $700.00
\tAssets:Checking

~ Monthly from 2026/02/01
\tAssets:Checking    $20000.00
    Income:Salary
`;
  test('latest block in force wins; non-expense periodic lines ignored', () => {
    const blocks = parseBudgets(text);
    expect(blocks).toHaveLength(2);
    expect(budgetOn(blocks, '2025-12-15')).toEqual({ 'Expenses:Food:Restaurants': 900 });
    expect(budgetOn(blocks, '2026-10-01')).toEqual({ 'Expenses:Food:Restaurants': 1800, 'Expenses:Social:Cinema': 700 });
  });
});

describe('model', () => {
  const valued: Valued = {
    balances: {
      'Assets:Banking:Checking': 50000, 'Assets:Banking:Alpha:USA': 120000, 'Assets:Cash:Wallet': 1000,
      'Assets:Loans:Ana': 500, 'Assets:Loans:Bob': -200, 'Liabilities:CreditCard': -3000,
    },
    market: { 'Assets:Banking:Alpha:USA': 110000 },
    basis: { Alpha: 90000 },
    months: [
      { month: '2026-07', account: 'Expenses:Food', amount: 9000 },
      { month: '2026-08', account: 'Expenses:Food', amount: 12000 },
      { month: '2026-09', account: 'Expenses:Food', amount: 9000 },
      { month: '2026-09', account: 'Expenses', amount: 300 },
      { month: '2026-09', account: 'Income:Salary', amount: -40000 },
      { month: '2026-10', account: 'Expenses:Food:Restaurants', amount: 600 },
      { month: '2026-10', account: 'Income:Salary', amount: -20000 },
    ],
    allTime: {},
    postings: [],
    history: [{ date: '2026-09-30', netWorth: 160000, invested: 100000 }],
    source: 'ledger',
  };
  const budgets = parseBudgets('~ Monthly from 2026/01/01\n\tExpenses:Food:Restaurants    $1800.00\n\tAssets:Checking\n');

  test('net worth, liquid excludes holdings, burn and runway', () => {
    const m = buildModel(valued, [], budgets, { ...DEFAULT_CONFIG, investments: { Alpha: ['Assets:Banking:Alpha:USA'] } }, '2026-10-10');
    expect(m.netWorth).toBe(168300);
    expect(m.invested).toBe(110000);
    expect(m.liquid).toBe(50000 + 120000 + 1000 - 110000);
    expect(m.burn).toBeCloseTo((9000 + 12000 + 9300) / 3);
    expect(m.runway).toBeCloseTo(61000 / 10100);
    expect(m.loans.map((l) => [l.name, l.amount])).toEqual([['Ana', 500], ['Bob', -200]]);
    expect(m.netWorthChange?.amount).toBe(8300);
    expect(m.holdings[0]).toEqual({ group: 'Alpha', market: 110000, basis: 90000 });
  });

  test('period totals, uncategorized bucket and budget pace', () => {
    const m = buildModel(valued, [], budgets, DEFAULT_CONFIG, '2026-10-10', 'last-month');
    expect(m.income).toBe(40000);
    expect(m.expenses).toBe(9300);
    expect(m.categories.map((c) => [c.name, c.amount])).toEqual([['Food', 9000], ['Uncategorized', 300]]);
    const b = m.budgets[0];
    expect(b).toMatchObject({ account: 'Expenses:Food:Restaurants', budget: 1800, spent: 600 });
    expect(b.pace).toBeCloseTo(600 / (1800 * (10 / 31)));
    expect(periodOf('3m', '2026-10-10')).toMatchObject({ from: '2026-07-01', to: '2026-10-01' });
  });

  test('budgets over the period: summed per month, pace only when the period ends today', () => {
    const last = buildModel(valued, [], budgets, DEFAULT_CONFIG, '2026-10-10', 'last-month').periodBudgets[0];
    expect(last).toMatchObject({ account: 'Expenses:Food:Restaurants', budget: 1800, pace: 0 });
    expect(last.elapsed).toBeUndefined();
    const ytd = buildModel(valued, [], budgets, DEFAULT_CONFIG, '2026-10-10', 'ytd').periodBudgets[0];
    expect(ytd.budget).toBe(1800 * 10);
    // 1 Jan to 10 Oct, of 1 Jan to the end of October.
    expect(ytd.elapsed).toBeCloseTo(283 / 304);
    const month = buildModel(valued, [], budgets, DEFAULT_CONFIG, '2026-10-10', 'month');
    expect(month.periodBudgets[0].elapsed).toBeCloseTo(10 / 31);
    expect(month.periodBudgets[0].pace).toBeCloseTo(month.budgets[0].pace);
  });
});
