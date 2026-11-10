import { financeAlerts, parseAlertConfig } from '../src/finance/alerts';
import { buildModel, DEFAULT_CONFIG } from '../src/finance/model';
import { pendingRegister } from '../src/finance/register';
import { parserValuation } from '../src/finance/valuation';
import { parse } from '../src/parser';
import { settingsWithDefaults } from '../src/settings';
import { clearPending } from '../src/transaction-utils';

const ledger = `2026/11/01 ! OXXO
    ; :unreviewed:
    Expenses:Food    $60.00
    Liabilities:CreditCard

2026/11/03 ! (123) Spotify
    Expenses:Spotify    $120.00
    Assets:Checking

2026/11/04 Posted
    Expenses:Food    $50.00
    Assets:Checking
`;

describe('pending (!) transactions', () => {
  const cache = parse(ledger, settingsWithDefaults({}));

  test('clearPending drops the ! and keeps the rest of the block', () => {
    expect(clearPending('2026/11/03 ! (123) Spotify\n    Expenses:Spotify    $120.00')).toEqual('2026/11/03 (123) Spotify\n    Expenses:Spotify    $120.00');
    expect(clearPending('2026/11/04 Posted\n    ; not ! here')).toEqual('2026/11/04 Posted\n    ; not ! here');
  });

  test('the register lists only ! transactions, newest first', () => {
    const reg = pendingRegister(cache.transactions, 'unreviewed');
    expect(reg.pending).toBe(true);
    expect(reg.rows.map((r) => [r.date, r.payee, r.amount, r.account, r.unreviewed])).toEqual([
      ['2026-11-03', 'Spotify', 120, 'Expenses:Spotify', false],
      ['2026-11-01', 'OXXO', 60, 'Expenses:Food', true],
    ]);
    expect(reg.total).toBe(180);
  });

  test('the alert counts the ones pending for the configured days', () => {
    const m = buildModel(parserValuation(cache.transactions), cache.transactions, [], DEFAULT_CONFIG, '2026-11-05');
    expect(m.pending.map((r) => r.payee)).toEqual(['Spotify', 'OXXO']);
    const only = (days: number) => financeAlerts(m, parseAlertConfig({ builtin: { pending: { days } } })).filter((a) => a.source === 'pending').map((a) => a.text);
    expect(only(3)).toEqual(['1 transaction still pending after 3+ days (oldest 2026-11-01): clear the ! once posted']);
    expect(only(1)).toEqual(['2 transactions still pending after 1+ days (oldest 2026-11-01): clear the ! once posted']);
    expect(only(10)).toEqual([]);
  });
});
