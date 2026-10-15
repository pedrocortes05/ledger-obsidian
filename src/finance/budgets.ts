/**
 * Monthly budgets from periodic transactions, which the main parser skips:
 *
 *   ~ Monthly from 2026/01/01 [to 2026/12/31]
 *       Expenses:Food:Restaurants    $1800.00
 *       Assets:Checking
 *
 * Only Expenses postings with a `$` amount are budgets; other periodic
 * postings (an expected salary) are ignored. The budget in force on a date is
 * the latest block whose range contains it. Pure.
 */

export interface BudgetBlock {
  from: string;
  to?: string;
  lines: Record<string, number>; // account → monthly $
}

const iso = (d: string) => d.replace(/\//g, '-').replace(/-(\d)(?=-|$)/g, '-0$1');

export function parseBudgets(text: string): BudgetBlock[] {
  const blocks: BudgetBlock[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^~\s*Monthly(?:\s+from\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2}))?(?:\s+to\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2}))?/i.exec(lines[i]);
    if (!m) continue;
    const block: BudgetBlock = { from: m[1] ? iso(m[1]) : '0000-01-01', to: m[2] ? iso(m[2]) : undefined, lines: {} };
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) {
      const p = /^\s+([^\s;].*?)\s{2,}(-?)\$(-?)([\d,]+(?:\.\d+)?)/.exec(lines[j].replace(/\t/g, '    '));
      if (!p || !p[1].startsWith('Expenses')) continue;
      const v = Number(p[4].replace(/,/g, '')) * (p[2] === '-' || p[3] === '-' ? -1 : 1);
      block.lines[p[1].trim()] = (block.lines[p[1].trim()] ?? 0) + v;
    }
    if (Object.keys(block.lines).length) blocks.push(block);
  }
  return blocks;
}

/** Monthly budget per account in force on `date` (latest matching block wins). */
export function budgetOn(blocks: BudgetBlock[], date: string): Record<string, number> {
  const active = blocks.filter((b) => b.from <= date && (!b.to || date < b.to));
  return active.length ? active[active.length - 1].lines : {};
}

/**
 * An account's budget over [from, to): the budget in force at the start of each
 * calendar month the range touches, summed. Months before any budget add nothing.
 */
export function budgetFor(blocks: BudgetBlock[], account: string, from: string, to: string): number {
  return budgetsIn(blocks, from, to)[account] ?? 0;
}

/** Every account's budget over [from, to), as budgetFor. */
export function budgetsIn(blocks: BudgetBlock[], from: string, to: string): Record<string, number> {
  let [y, mo] = budgetStart(blocks, from).split('-').map(Number);
  const total: Record<string, number> = {};
  for (;;) {
    const start = `${y}-${String(mo).padStart(2, '0')}-01`;
    if (start >= to) break;
    for (const [a, v] of Object.entries(budgetOn(blocks, start))) total[a] = (total[a] ?? 0) + v;
    if (++mo > 12) { mo = 1; y++; }
  }
  return total;
}

/** The later of `from` and the first budget's start: where budgeting over a range begins. */
export function budgetStart(blocks: BudgetBlock[], from: string): string {
  const earliest = blocks.reduce((m, b) => (b.from < m ? b.from : m), '9999-12-31');
  return from > earliest ? from : earliest;
}
