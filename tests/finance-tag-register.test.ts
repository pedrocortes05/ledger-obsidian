import { parseTagQuery, tagRegister } from '../src/finance/register';
import { parse } from '../src/parser';
import { settingsWithDefaults } from '../src/settings';

const ledger = `2026/09/01 Flight
    ; trip: Boston
    Expenses:Travel:Flights    $8,000.00
    Liabilities:Card

2026/09/02 Groceries and a gift
    Expenses:Food:Groceries    $300.00
    Expenses:Gifts    $200.00  ; trip: Boston
    Assets:Checking

2026/09/03 Star Market
    ; trip: boston
    Expenses:Food:Groceries    50.00 USD
    Assets:Cash

2026/09/04 Lunch at home
    Expenses:Food:Restaurants    $100.00
    Assets:Checking

2026/09/05 Madrid deposit
    ; trip: Madrid
    Expenses:Travel:Hotels    $1,000.00
    Assets:Checking
`;

const cache = parse(ledger, settingsWithDefaults({}));
const period = { from: '2026-09-01', to: '2026-10-01' };

test('parses ledger-style tag queries', () => {
  expect(parseTagQuery('%trip=Boston')).toEqual({ key: 'trip', value: 'Boston' });
  expect(parseTagQuery('%trip')).toEqual({ key: 'trip', value: undefined });
  expect(parseTagQuery('Expenses:Food')).toBeUndefined();
});

test('a trip: only the tagged spending, per commodity', () => {
  const r = tagRegister(cache.transactions, '%trip=Boston', period, 'unreviewed')!;
  // The posting-level tag counts the gift, not the groceries; values ignore case.
  expect(r.rows.map((x) => [x.date, x.spent, x.commodity, x.balance])).toEqual([
    ['2026-09-03', 50, 'USD', -50],
    ['2026-09-02', 200, '$', -8200],
    ['2026-09-01', 8000, '$', -8000],
  ]);
  expect(r.totals).toEqual({ $: { received: 0, spent: 8200 }, USD: { received: 0, spent: 50 } });
  expect(r.tag).toBe('%trip=Boston');
  // Any value of the tag.
  expect(tagRegister(cache.transactions, '%trip', period, 'unreviewed')!.rows).toHaveLength(4);
});

test('a project: payments received, one paid in kind, and a transfer shown but not counted', () => {
  const c = parse(`2026/09/10 Payment
    Assets:Checking    $4,000.00  ; project: website
    Income:Client

2026/09/22 Laptop paid by the client
    Expenses:Equipment    $1,250.00  ; project: website
    Income:Client

2026/10/02 Payment
    ; project: website
    Assets:Cash    $4,000.00
    Income:Client

2026/10/08 Move to savings
    ; project: website
    Assets:Savings    $1,000.00
    Assets:Checking
`, settingsWithDefaults({}));
  const r = tagRegister(c.transactions, '%project=website', { from: '2026-09-01', to: '2026-11-01' }, 'unreviewed')!;
  expect(r.rows.map((x) => [x.payee, x.received, x.spent, x.other, x.balance])).toEqual([
    ['Move to savings', undefined, undefined, true, 8000],
    ['Payment', 4000, 0, false, 8000],
    ['Laptop paid by the client', 1250, 1250, false, 4000],
    ['Payment', 4000, 0, false, 4000],
  ]);
  expect(r.totals!.$.received).toBeCloseTo(9250);
  expect(r.totals!.$.spent).toBeCloseTo(1250);
  expect(r.total).toBeCloseTo(8000);
});
