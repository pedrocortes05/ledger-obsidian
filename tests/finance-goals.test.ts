import { parseAlertConfig } from '../src/finance/alerts';
import { goalAlerts, goals, overdrawn, parseGoals, setAsideText, sourceOf } from '../src/finance/goals';

const balances = {
  'Assets:Banking:Alpha:Savings': 0,
  'Assets:Banking:Alpha:Savings:Camera': 6200,
  'Assets:Cash:Jar': 1800,
  'Assets:Cash:Jar:Camera': 2500,
  'Assets:Banking:Beta:Checking': 9000,
};

test('goals come from the Alerts note, with checks', () => {
  const errors: string[] = [];
  expect(parseGoals({ 'Camera': { target: 30000 }, Lisbon: { target: '$50,000', by: '2027-03' } }, errors)).toEqual([
    { name: 'Camera', target: 30000, by: undefined },
    { name: 'Lisbon', target: 50000, by: '2027-03' },
  ]);
  expect(errors).toEqual([]);
  parseGoals({ X: { target: -1, by: 'soon' } }, errors);
  expect(errors).toHaveLength(2);
  const cfg = parseAlertConfig({ goals: { 'Camera': { target: 30000 } } });
  expect(cfg.goals[0].name).toBe('Camera');
});

test('the pot, where it is, and what is left', () => {
  const [g] = goals(balances, [{ name: 'Camera', target: 30000 }], '2026-10-19');
  expect(g.saved).toBe(8700);
  expect(g.parts).toEqual([
    { account: 'Assets:Banking:Alpha:Savings', amount: 6200 },
    { account: 'Assets:Cash:Jar', amount: 2500 },
  ]);
  expect(g.left).toBe(21300);
  expect(g.pct).toBeCloseTo(0.29);
  expect(g.perMonth).toBeUndefined();
  const [dated] = goals(balances, [{ name: 'Camera', target: 30000, by: '2027-04' }], '2026-10-19');
  expect(dated.months).toBeCloseTo(6.3, 1);
  expect(dated.perMonth).toBeCloseTo(21300 / dated.months!);
  expect(sourceOf('Assets:Cash:Jar:Camera', 'Camera')).toBe('Assets:Cash:Jar');
});

test('spending goal money from an account is flagged', () => {
  const spent = { ...balances, 'Assets:Cash:Jar': -700 };
  expect(overdrawn(balances, [{ name: 'Camera' }])).toEqual([]);
  expect(overdrawn(spent, [{ name: 'Camera' }])).toEqual([{ account: 'Assets:Cash:Jar', free: -700, goals: ['Camera'] }]);
  expect(goalAlerts(spent, [{ name: 'Camera' }])[0].text).toBe("Cash:Jar is $700 short of what's set aside for Camera — move the earmark or top it up");
});

test('a set-aside entry moves each amount into the goal sub-account', () => {
  expect(setAsideText('2026-10-20', 'Camera', { 'Assets:Banking:Beta:Checking': 3000, 'Assets:Cash:Jar': -400.25 })).toBe([
    '2026/10/20 Set aside for Camera',
    '    [Assets:Banking:Beta:Checking:Camera]    $3,000.00',
    '    [Assets:Banking:Beta:Checking]    -$3,000.00',
    '    [Assets:Cash:Jar:Camera]    -$400.25',
    '    [Assets:Cash:Jar]    $400.25',
  ].join('\n'));
});
