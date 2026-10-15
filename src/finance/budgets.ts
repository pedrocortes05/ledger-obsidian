/**
 * Monthly budgets from periodic transactions, which the main parser skips:
 *
 *   ~ Monthly from 2026/01/01 [to 2026/12/31]
 *       Expenses:Food:Restaurants    $1800.00
 *       Assets:Checking
 *
 * Only Expenses postings with a `$` amount are budgets; other periodic
 * postings (an expected salary) are ignored. The budget in force on a date is
 * the block with the latest start whose range contains it (file order breaks
 * ties). Pure.
 */

export interface BudgetBlock {
  from: string;
  to?: string;
  lines: Record<string, number>; // account → monthly $
  /** Where the block is in the file (0-based, inclusive) and its text, to replace it. */
  firstLine: number;
  lastLine: number;
  text: string;
}

const iso = (d: string) => d.replace(/\//g, '-').replace(/-(\d)(?=-|$)/g, '-0$1');

export function parseBudgets(text: string): BudgetBlock[] {
  const blocks: BudgetBlock[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^~\s*Monthly(?:\s+from\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2}))?(?:\s+to\s+(\d{4}[/-]\d{1,2}[/-]\d{1,2}))?/i.exec(lines[i]);
    if (!m) continue;
    const block: BudgetBlock = { from: m[1] ? iso(m[1]) : '0000-01-01', to: m[2] ? iso(m[2]) : undefined, lines: {}, firstLine: i, lastLine: i, text: '' };
    let j = i + 1;
    for (; j < lines.length && /^\s+\S/.test(lines[j]); j++) {
      const p = /^\s+([^\s;].*?)\s{2,}(-?)\$(-?)([\d,]+(?:\.\d+)?)/.exec(lines[j].replace(/\t/g, '    '));
      if (!p || !p[1].startsWith('Expenses')) continue;
      const v = Number(p[4].replace(/,/g, '')) * (p[2] === '-' || p[3] === '-' ? -1 : 1);
      block.lines[p[1].trim()] = (block.lines[p[1].trim()] ?? 0) + v;
    }
    block.lastLine = j - 1;
    block.text = lines.slice(i, j).join('\n');
    if (Object.keys(block.lines).length) blocks.push(block);
  }
  return blocks;
}

/** Monthly budget per account in force on `date` (latest matching block wins). */
export function budgetOn(blocks: BudgetBlock[], date: string): Record<string, number> {
  const active = blocks.filter((b) => b.from <= date && (!b.to || date < b.to));
  if (!active.length) return {};
  return active.reduce((best, b) => (b.from >= best.from ? b : best)).lines;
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

/** A budget block as ledger text, balanced against Equity:Budget so it says nothing about how you pay. */
export function budgetBlockText(from: string, lines: Record<string, number>): string {
  const width = Math.max(...Object.keys(lines).map((a) => a.length), 20);
  return [
    `~ Monthly from ${from.replace(/-/g, '/')}`,
    ...Object.entries(lines).map(([a, v]) => `    ${a.padEnd(width)}    $${v.toFixed(2)}`),
    '    Equity:Budget',
  ].join('\n');
}

/**
 * Save a set of budgets from a date: replace the block that starts that day,
 * or add a new block after the last one (earlier months keep their budgets).
 * `lines` is the whole set — a block replaces earlier ones, it doesn't add to them.
 */
export function saveBudgets(contents: string, from: string, lines: Record<string, number>): { text: string; replaced: boolean } {
  const blocks = parseBudgets(contents);
  const block = budgetBlockText(from, lines);
  const same = [...blocks].reverse().find((b) => b.from === from);
  const rows = contents.split('\n');
  if (same) {
    rows.splice(same.firstLine, same.lastLine - same.firstLine + 1, ...block.split('\n'));
    return { text: rows.join('\n'), replaced: true };
  }
  const last = blocks[blocks.length - 1];
  if (!last) return { text: `${contents.replace(/\n*$/, '')}\n\n${block}\n`, replaced: false };
  rows.splice(last.lastLine + 1, 0, '', ...block.split('\n'));
  return { text: rows.join('\n'), replaced: false };
}
