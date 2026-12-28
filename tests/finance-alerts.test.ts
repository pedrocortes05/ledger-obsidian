import { financeAlerts, parseAlertConfig } from '../src/finance/alerts';
import { parseBudgets } from '../src/finance/budgets';
import { parseAnalytics, vsHolding } from '../src/finance/investments';
import { buildModel, DEFAULT_CONFIG } from '../src/finance/model';
import { parserValuation } from '../src/finance/valuation';
import { parse } from '../src/parser';
import { settingsWithDefaults } from '../src/settings';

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

describe('investment analytics', () => {
  const file = (today: string) => JSON.stringify({
    generated: `${today} 09:00`, today, benchmark: 'SPY', rate: 20, config: { drift: 5 },
    summary: { value: 100, invested: 80, gain: 20, vsBenchmark: 3, mxn: {} },
    periods: [], series: [], positions: [], years: [],
    signals: [
      { kind: 'dip', sym: 'MSFT', level: 'info', message: 'MSFT is 40% below its 52-week high' },
      { kind: 'drift', sym: 'SPY', level: 'warn', message: 'SPY is 45% of holdings, target 60%' },
    ],
    trades: [
      { sym: 'MSFT', gain: 150, sinceSold: -300 },
      { sym: 'KO', gain: 90, sinceSold: 120 },
      { sym: 'PEP', gain: -10, sinceSold: null },
    ],
  });
  const model = (today: string) => {
    const cache = parse(ledger, settingsWithDefaults({}));
    const valued = { ...parserValuation(cache.transactions), analytics: parseAnalytics(file(today)) };
    return buildModel(valued, cache.transactions, [], DEFAULT_CONFIG, '2026-10-22');
  };
  const cfg = parseAlertConfig({ builtin: { runway: 'off', burn: 'off', savings: 'off', unreviewed: 'off', unknown: 'off', budget: 'off' } });

  test('signals show with their own level; stale analytics warn', () => {
    const fresh = financeAlerts(model('2026-10-22'), cfg).filter((a) => a.source.startsWith('investments'));
    expect(fresh.map((a) => [a.level, a.text])).toEqual([
      ['info', 'MSFT is 40% below its 52-week high'],
      ['warn', 'SPY is 45% of holdings, target 60%'],
    ]);
    const stale = financeAlerts(model('2026-10-15'), cfg).map((a) => a.text);
    expect(stale).toContain('investment analytics are 7 days old — is the ledger-dashboard timer running?');
    const off = financeAlerts(model('2026-10-22'), parseAlertConfig({ builtin: { investments: 'off' } }));
    expect(off.some((a) => a.source.startsWith('investments'))).toBe(false);
  });

  test('selling vs holding, and bad files ignored', () => {
    expect(vsHolding(parseAnalytics(file('2026-10-22'))!.trades)).toBe(300 - 120);
    expect(parseAnalytics('not json')).toBeUndefined();
    expect(parseAnalytics('{"summary": null}')).toBeUndefined();
  });
});
