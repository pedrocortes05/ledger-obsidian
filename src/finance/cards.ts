/** Finance dashboard cards and presets, shared by Obsidian and the terminal. Pure. */

export type CardId =
  | 'hero' | 'alerts' | 'flow' | 'budgets' | 'goals' | 'categories' | 'cashflow'
  | 'networth' | 'investments' | 'performance' | 'trades' | 'accounts' | 'loans' | 'recent';

export const CARDS: { id: CardId; key: string; label: string; title: string }[] = [
  { id: 'hero', key: '', label: 'Net worth & runway', title: '' },
  { id: 'alerts', key: '1', label: 'Alerts', title: 'ALERTS' },
  { id: 'flow', key: '2', label: 'Income & spending', title: 'FLOW' },
  { id: 'budgets', key: '3', label: 'Budgets', title: 'BUDGETS' },
  // Budgets and goals share 3: both are money set against a plan.
  { id: 'goals', key: '3', label: 'Savings goals', title: 'GOALS' },
  { id: 'categories', key: '4', label: 'Categories', title: 'CATEGORIES' },
  { id: 'cashflow', key: '5', label: 'Cash flow', title: 'CASH FLOW' },
  { id: 'networth', key: '6', label: 'Net worth history', title: 'NET WORTH' },
  { id: 'investments', key: '7', label: 'Investments', title: 'INVESTMENTS' },
  // Performance and trades share 7 with investments: all from investments.json.
  { id: 'performance', key: '7', label: 'Performance vs benchmark', title: 'PERFORMANCE' },
  { id: 'trades', key: '7', label: 'Closed trades', title: 'TRADES' },
  { id: 'accounts', key: '8', label: 'Accounts', title: 'ACCOUNTS' },
  { id: 'loans', key: '9', label: 'Loans', title: 'LOANS' },
  { id: 'recent', key: '0', label: 'Transactions', title: 'TRANSACTIONS' },
];

export const PRESETS: { id: string; label: string; cards: CardId[] }[] = [
  { id: 'all', label: 'All', cards: CARDS.map((c) => c.id) },
  { id: 'overview', label: 'Overview', cards: ['hero', 'alerts', 'flow', 'budgets', 'goals', 'recent'] },
  { id: 'spending', label: 'Spending', cards: ['flow', 'budgets', 'categories', 'cashflow', 'recent'] },
  { id: 'wealth', label: 'Wealth', cards: ['hero', 'goals', 'networth', 'investments', 'performance', 'trades', 'accounts', 'loans'] },
  { id: 'review', label: 'Review', cards: ['alerts', 'recent'] },
];

export function presetOf(visible: Set<string>): string | undefined {
  return PRESETS.find((p) => p.cards.length === visible.size && p.cards.every((c) => visible.has(c)))?.id;
}
