import { financeAlerts, parseAlertConfig } from '../src/finance/alerts';
import { parse } from '../src/parser';
import { settingsWithDefaults } from '../src/settings';
import { buildModel, DEFAULT_CONFIG } from '../src/finance/model';
import { parserValuation } from '../src/finance/valuation';
import { parseBudgets } from '../src/finance/budgets';

const ledger = `~ Monthly from 2026/01/01
\tExpenses:Food:Delivery    $400.00
\tAssets:Checking

2026/10/02 Uber Eats
\tExpenses:Food:Delivery    $450.00
\tAssets:Banking:Checking

2026/10/03 Uber Eats ; :unreviewed:
\tExpenses:Food:Delivery    $200.00
\tAssets:Banking:Checking

2026/10/04 Mystery
\tExpenses:Unknown    $80.00
\tAssets:Banking:Checking

2026/09/01 Salary
\tAssets:Banking:Checking    $20000.00
\tIncome:Salary
`;

test('built-ins and rules over real parsed postings', () => {
  const cache = parse(ledger, settingsWithDefaults({}));
  const valued = parserValuation(cache.transactions);
  const m = buildModel(valued, cache.transactions, parseBudgets(ledger), DEFAULT_CONFIG, '2026-10-05');
  const cfg = parseAlertConfig({
    builtin: { runway: 'off', burn: 'off', savings: 'off' },
    rules: [
      { when: 'payee ~ uber and category = food', say: '{count} Uber orders, last {amount} on {date}', count: 2 },
      { when: 'amount >', say: 'broken' },
    ],
  });
  const alerts = financeAlerts(m, cfg).map((a) => `${a.source}: ${a.text}`);
  expect(alerts).toContain('budget: Delivery over budget: $650 of $400');
  expect(alerts).toContain('unreviewed: 1 unreviewed transactions (oldest 2026-10-03)');
  expect(alerts.find((a) => a.startsWith('unknown:'))).toMatch(/1 postings to Expenses:Unknown/);
  expect(alerts).toContain('rule 1: 2 Uber orders, last 200 on 2026-10-03');
  expect(alerts.find((a) => a.startsWith('config:'))).toMatch(/rule 2/);
});
