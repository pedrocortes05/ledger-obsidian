import { brokenEvents, eventAlerts, eventNote, eventsOn, eventTotals, linkTarget, setEventTag, txEvents, untaggedDuring, untaggedRegister } from '../src/finance/events';
import { parse } from '../src/parser';
import { settingsWithDefaults } from '../src/settings';

const ledger = `2026/05/14 Flight
    ; event: [[2026-05-14 Porto trip]]
    Expenses:Travel:Flights    $3,000.00
    Liabilities:Card

2026/05/15 Tacos
    Expenses:Food:Restaurants    $200.00
    Assets:Cash

2026/05/16 Bistro
    Expenses:Food:Restaurants    $640.00  ; event: [[2026-05-14 Porto trip|Porto]]
    Liabilities:Card

2026/05/16 Card payment
    Liabilities:Card    $1,000.00
    Assets:Checking

2026/05/20 Old name
    ; event: [[Renamed trip]]
    Expenses:Fun    $50.00
    Assets:Cash
`;
const cache = parse(ledger, settingsWithDefaults({}));
const porto = eventNote('2026-05-14 Porto trip', { tags: ['event', 'task', 'trip'], scheduled: '2026-05-14', timeEstimate: 7200 })!;
const dinner = eventNote('2026-05-16T2000 Dinner', { tags: ['event'], scheduled: '2026-05-16T20:00' })!;

test('an event note: dates from scheduled, due or timeEstimate; not an event without the tag', () => {
  expect(porto).toEqual({ name: '2026-05-14 Porto trip', from: '2026-05-14', to: '2026-05-19', tags: ['event', 'task', 'trip'] });
  expect(eventNote('x', { tags: ['event'], scheduled: '2026-09-18', due: '2026-09-21' })).toMatchObject({ from: '2026-09-18', to: '2026-09-22' });
  expect(dinner).toMatchObject({ from: '2026-05-16', to: '2026-05-17' });
  expect(eventNote('x', { tags: ['task'], scheduled: '2026-01-01' })).toBeUndefined();
});

test('links and the events a transaction is tagged with', () => {
  expect(linkTarget('[[A b|alias]]')).toBe('A b');
  expect(linkTarget('[[A#Heading]]')).toBe('A');
  expect(cache.transactions.map(txEvents)).toEqual([['2026-05-14 Porto trip'], [], ['2026-05-14 Porto trip'], [], ['Renamed trip']]);
});

test('trips first among the events on a day', () => {
  expect(eventsOn([dinner, porto], '2026/05/16').map((e) => e.name)).toEqual(['2026-05-14 Porto trip', '2026-05-16T2000 Dinner']);
  expect(eventsOn([dinner, porto], '2026-05-19')).toEqual([]);
});

test('broken links, untagged spending during a trip, and the alerts', () => {
  const exists = (n: string) => n !== 'Renamed trip';
  expect(brokenEvents(cache.transactions, exists)).toEqual([{ name: 'Renamed trip', count: 1 }]);
  // The tacos: spending, untagged, during the trip. The card payment isn't spending.
  const u = untaggedDuring(cache.transactions, [porto, dinner], '2026-05-23');
  expect(u.map((x) => [x.note.name, x.txs.map((t) => t.value.payee)])).toEqual([['2026-05-14 Porto trip', ['Tacos']]]);
  expect(untaggedDuring(cache.transactions, [porto], '2026-12-31')).toEqual([]);
  // event: none marks it as seen.
  const seen = parse(ledger.replace('2026/05/15 Tacos\n', '2026/05/15 Tacos\n    ; event: none\n'), settingsWithDefaults({}));
  expect(untaggedDuring(seen.transactions, [porto], '2026-05-23')).toEqual([]);
  expect(eventAlerts(cache.transactions, [porto], exists, '2026-05-23').map((a) => a.text)).toEqual([
    "1 transaction tagged [[Renamed trip]], but that note doesn't exist (renamed?)",
    '2026-05-14 Porto trip: 1 untagged transaction on 14 May–18 May',
  ]);
});

test('totals per event, the aliased link included', () => {
  const t = eventTotals(cache.transactions, [porto]);
  expect(t.map((x) => [x.name, x.spent, x.count, x.note?.from])).toEqual([
    ['Renamed trip', 50, 1, undefined],
    ['2026-05-14 Porto trip', 3640, 2, '2026-05-14'],
  ]);
});

test('the untagged register lists what the alert counts, with its event', () => {
  const r = untaggedRegister(cache.transactions, [porto, dinner], '2026-05-23');
  expect(r.untagged).toBe(true);
  expect(r.rows.map((x) => [x.payee, x.amount, x.event])).toEqual([['Tacos', 200, '2026-05-14 Porto trip']]);
  expect(r.total).toBe(200);
});

test('setting the event tag adds it under the header or replaces it', () => {
  const block = '2026/05/15 Tacos\n\tExpenses:Food    $200.00\n\tAssets:Cash';
  expect(setEventTag(block, '[[Porto]]')).toBe('2026/05/15 Tacos\n\t; event: [[Porto]]\n\tExpenses:Food    $200.00\n\tAssets:Cash');
  const tagged = '2026/05/15 Tacos\n    ; :unreviewed:\n    ; Event: [[Old]]\n    Expenses:Food    $200.00\n    Assets:Cash';
  expect(setEventTag(tagged, 'none')).toBe('2026/05/15 Tacos\n    ; :unreviewed:\n    ; event: none\n    Expenses:Food    $200.00\n    Assets:Cash');
  // A tag on a posting is left alone; the transaction-level one is added.
  const posting = '2026/05/15 Tacos\n    Expenses:Food    $200.00  ; event: [[X]]\n    Assets:Cash';
  expect(setEventTag(posting, '[[Y]]')).toBe('2026/05/15 Tacos\n    ; event: [[Y]]\n    Expenses:Food    $200.00  ; event: [[X]]\n    Assets:Cash');
});
