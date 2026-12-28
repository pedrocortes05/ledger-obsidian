/**
 * `finance` — the finance dashboard in a terminal, from the same model and
 * alerts as the Obsidian ```ledger-dashboard```.
 *
 * Interactive by default (like btop): full screen, redrawn on resize, two
 * columns when wide, cards dropped by priority when short, reloaded when the
 * ledger file changes. `--once` prints a single snapshot.
 *
 *   finance [--once] [--period month|last-month|3m|ytd|12m|all] [--preset all|overview|spending|wealth|review]
 *           [--account ACCOUNT|%TAG[=VALUE]] [--tab dashboard|investments] [--ticker SYMBOL] [--vault PATH]
 *
 * Keys: ↑↓/jk select · ↵ details · a add · e edit · E edit in $EDITOR
 *       v mark reviewed · ←→ period · f account register, or a tag (%trip=Boston) (space mark, * all,
 *       M move marked postings to another account, esc back) · b budget register
 *       (a budget's transactions in the period, spent so far against its limit)
 *       1-0 toggle cards · p preset · m cards menu · r refresh · q quit
 * Env:  FINANCE_VAULT, NO_COLOR.
 */

import { dealiasAccount } from '../src/account-utils';
import { deleteBlock, insertTransaction, replaceBlock } from '../src/file-edits';
import { financeAlerts } from '../src/finance/alerts';
import { budgetBlockText, budgetFor, budgetOn, saveBudgets } from '../src/finance/budgets';
import { eventAlerts, eventsOn, setEventTag, UNTAGGED, untaggedRegister } from '../src/finance/events';
import { goalAlerts, goals, setAsideText, sourceOf } from '../src/finance/goals';
import type { Ticker } from '../src/finance/investments';
import { buildModel, DEFAULT_CONFIG, financeConfig, FinanceModel, PeriodId, PERIODS, TxRow } from '../src/finance/model';
import { PENDING, pendingRegister, register, RegisterRow, tagRegister, txKey, under, withParents } from '../src/finance/register';
import { buildTransactionText, FormContext, initialValues, splitVirtual } from '../src/form-logic';
import type { Operation } from '../src/modals';
import { clearPending, removeTag } from '../src/transaction-utils';
import { CardId, Visibility } from './cards';
import { load, Loaded, today } from './load';
import { AccountPrompt, BudgetEditor, BudgetPicker, CardsMenu, Confirm, Overlay, SetAsideOverlay, SetAsideRow, TxDetail, TxForm } from './overlays';
import * as P from './panels';
import { bold, C, cut, dayMonth, dim, fg, inverse, pad, setColor, shortDate, splice, vis } from './term';
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, unwatchFile, watchFile, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { dirname, join } from 'path';

// ------------------------------------------------------------------ args & env

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const KEYS = '↑↓ select · ↵ details · a add · e edit · v reviewed · c posted · ←→ period · f account · b budget · s set aside · 1-0 cards · p preset · m menu · tab investments · r refresh · q quit';
const INVEST_KEYS = '↑↓ ticker · ↵ open · pgup/pgdn trades · tab dashboard · r refresh · q quit';
const TICKER_KEYS = '↑↓ next ticker · esc back · tab dashboard · r refresh · q quit';
const REGISTER_KEYS = '↑↓ select · space mark · * mark all · M move to account · T tag event · ↵ details · e edit · v reviewed · c posted · ←→ period · f account · b budget · esc back · q quit';
if (flag('help') || flag('h')) {
  console.log(['usage: finance [--once] [--period month|last-month|3m|ytd|12m|all] [--preset all|overview|spending|wealth|review] [--account ACCOUNT|%TAG[=VALUE]] [--vault PATH]', `keys:  ${KEYS}`].join('\n'));
  process.exit(0);
}
const VAULT = opt('vault') ?? process.env.FINANCE_VAULT ?? join(homedir(), 'Documents/Vault');
const INTERACTIVE = !flag('once') && !!process.stdout.isTTY && !!process.stdin.isTTY;
setColor(!process.env.NO_COLOR && (process.stdout.isTTY ?? false));

// ------------------------------------------------------------------ layout

interface Part {
  id: CardId;
  make: (size: number) => string[];
  min?: number;
  max?: number;
}

/** Stack one column's cards into `avail` rows; elastic cards share what's left, the rest drop from the bottom. */
function column(parts: Part[], avail: number): string[] {
  const sizes = parts.map((p) => p.min ?? 0);
  const height = () => parts.reduce((a, p, i) => a + p.make(sizes[i]).length, 0);
  let spare = avail - height();
  for (let i = 0; i < parts.length && spare > 0; i++) {
    const p = parts[i];
    if (p.max === undefined) continue;
    const grow = Math.min(spare, p.max - sizes[i]);
    if (grow <= 0) continue;
    const before = p.make(sizes[i]).length;
    sizes[i] += grow;
    spare -= p.make(sizes[i]).length - before;
  }
  const out: string[] = [];
  parts.forEach((p, i) => {
    const lines = p.make(sizes[i]);
    if (lines.length && out.length + lines.length <= avail) out.push(...lines);
  });
  return out;
}

export type Tab = 'dashboard' | 'investments';
const TABS: [Tab, string][] = [['dashboard', 'Dashboard'], ['investments', 'Investments']];
const tabBar = (tab: Tab) => TABS.map(([id, label]) => (id === tab ? inverse(` ${label} `) : dim(` ${label} `))).join('');

/**
 * The Investments tab: holdings, performance against the benchmark and every
 * closed trade, from investments.json. Wide terminals put performance on the
 * left; trades take whatever height is left and scroll with ↑↓.
 */
function investLayout(c: P.Ctx, cols: number, rows: number, full: boolean, offset: number, selected: number, open?: Ticker): string[] {
  const W = Math.max(64, cols);
  const A = c.m.analytics;
  const left = `${fg(C.income, '$')} ${bold('FINANCE')}  ${tabBar('investments')}`;
  const right = dim(A ? `USD at ${A.rate.toFixed(2)} MXN · updated ${A.generated.slice(11)}` : shortDate(c.m.today));
  const header = `${pad(left, W - vis(right))}${right}`;
  const avail = full ? 10000 : rows - 2;
  if (open) return [header, ...P.tickerPage(c, Math.min(W, 140), full ? 60 : avail, open)];
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const nTickers = P.tickerList(c).length + 4;
  // performanceBox is its chart height plus 15 lines and one per year.
  const fixed = 15 + (A?.years.length ?? 0);
  if (W >= 150 && A) {
    const lw = Math.floor(W * 0.55);
    const rw = W - lw - 1;
    const L = P.performanceBox(c, lw, full ? 12 : clamp(avail - fixed, 6, 24));
    const inv = P.investmentsBox(c, rw, false);
    const tick = P.tickersBox(c, rw, full ? 1000 : clamp(nTickers + 2, 6, Math.floor((avail - inv.length) * 0.6)), selected, !full);
    const R = [...inv, ...tick, ...P.tradesBox(c, rw, full ? 1000 : Math.max(4, avail - inv.length - tick.length - 2), offset)];
    const n = Math.min(avail, Math.max(L.length, R.length));
    return [header, ...Array.from({ length: n }, (_, i) => `${pad(L[i] ?? '', lw)} ${R[i] ?? ''}`)];
  }
  const w = Math.min(W, 120);
  const inv = P.investmentsBox(c, w, false);
  const tick = P.tickersBox(c, w, full ? 1000 : clamp(nTickers + 2, 6, 16), selected, !full);
  const perf = P.performanceBox(c, w, full ? 12 : clamp(avail - inv.length - tick.length - fixed - 8, 5, 14));
  const trades = P.tradesBox(c, w, full ? 1000 : Math.max(4, avail - inv.length - tick.length - perf.length - 2), offset);
  return [header, ...inv, ...tick, ...perf, ...trades].slice(0, avail + 1);
}

function layout(c: P.Ctx, cols: number, rows: number, full: boolean, show: Visibility, focus: boolean): string[] {
  const W = Math.max(64, cols);
  const left = `${fg(C.income, '$')} ${bold('FINANCE')}${c.m.analytics ? `  ${tabBar('dashboard')}` : ''}`;
  const preset = show.preset();
  const periods = W < (c.m.analytics ? 140 : 110) ? dim(`◂ ${c.m.period.label} ▸`) : PERIODS.map((p) => (p.id === c.m.period.id ? inverse(` ${p.label} `) : dim(` ${p.label} `))).join('');
  const right = dim(`${preset ? `${preset} · ` : ''}${shortDate(c.m.today)}`);
  const header = `${pad(`${left}  ${periods}`, W - vis(right))}${right}`;
  const avail = full ? 10000 : rows - 2;

  const parts = (w: number): Record<CardId, Part> => ({
    hero: { id: 'hero', make: () => P.heroBox(c, w) },
    alerts: { id: 'alerts', make: (n) => P.alertsBox(c, w, n), min: full ? 12 : 2, max: 12 },
    flow: { id: 'flow', make: () => P.flowBox(c, w) },
    budgets: { id: 'budgets', make: () => P.budgetsBox(c, w) },
    goals: { id: 'goals', make: () => P.goalsBox(c, w) },
    categories: { id: 'categories', make: (n) => P.categoriesBox(c, w, n), min: full ? 10 : 3, max: 12 },
    recent: { id: 'recent', make: (n) => (c.register ? P.registerBox(c, w, n, focus) : P.recentBox(c, w, n, focus)), min: full ? 16 : 3, max: 40 },
    cashflow: { id: 'cashflow', make: (h) => P.cashflowBox(c, w, h), min: full ? 8 : 4, max: 12 },
    networth: { id: 'networth', make: (h) => P.networthBox(c, w, h), min: full ? 8 : 4, max: 12 },
    investments: { id: 'investments', make: () => P.investmentsBox(c, w) },
    accounts: { id: 'accounts', make: (n) => P.accountsBox(c, w, n), min: full ? 12 : 3, max: 16 },
    loans: { id: 'loans', make: (n) => P.loansBox(c, w, n), min: full ? 10 : 3, max: 12 },
  });
  const pick = (w: number, ids: CardId[]) => { const all = parts(w); return ids.filter((id) => show.has(id)).map((id) => all[id]); };

  const LEFT: CardId[] = ['hero', 'alerts', 'flow', 'budgets', 'goals', 'recent', 'categories'];
  const RIGHT: CardId[] = ['cashflow', 'networth', 'investments', 'accounts', 'loans'];
  const ONE: CardId[] = ['hero', 'alerts', 'flow', 'budgets', 'goals', 'recent', 'categories', 'cashflow', 'networth', 'investments', 'accounts', 'loans'];

  if (W >= 150 && LEFT.some((id) => show.has(id)) && RIGHT.some((id) => show.has(id))) {
    const lw = Math.floor(W * 0.55);
    const rw = W - lw - 1;
    const L = column(pick(lw, LEFT), avail);
    const R = column(pick(rw, RIGHT), avail);
    const n = Math.max(L.length, R.length);
    return [header, ...Array.from({ length: n }, (_, i) => `${pad(L[i] ?? '', lw)} ${R[i] ?? ''}`)];
  }
  const w = Math.min(W, 120);
  return [header, ...column(pick(w, ONE), avail)];
}

function compose(base: string[], overlay: string[], cols: number): string[] {
  const out = [...base];
  const w = Math.max(...overlay.map(vis));
  const top = Math.max(1, Math.floor((base.length - overlay.length) / 3));
  const left = Math.max(0, Math.floor((cols - w) / 2));
  overlay.forEach((line, i) => {
    out[top + i] = splice(out[top + i] ?? '', left, line);
  });
  return out;
}

// ------------------------------------------------------------------ app

class App {
  private data?: Loaded;
  private error = '';
  private period: PeriodId = (PERIODS.find((p) => p.id === opt('period'))?.id) ?? 'month';
  private selected = 0;
  private overlay?: { o: Overlay; onSubmit?: () => void };
  private status = '';
  private flash = '';
  private updated = new Date();
  private readonly show = new Visibility(opt('preset'));
  private tab: Tab = opt('tab') === 'investments' || opt('ticker') ? 'investments' : 'dashboard';
  /** First trade shown on the Investments tab. */
  private tradeOffset = 0;
  /** Selected row of the Tickers box, and whether its page is open. */
  private tickerIndex = 0;
  private tickerOpen = false;
  /** --ticker SYM: open that ticker's page once the data is in. */
  private pendingTicker = opt('ticker')?.toUpperCase();
  private loading?: Promise<void>;
  /** Our own writes to the ledger, so the watcher doesn't reload twice. */
  private selfWrite = 0;
  /** Account the transactions card is filtered to (a register), if any. */
  private filter = opt('account');
  /** txKey()s of marked register rows. */
  private readonly marked = new Set<string>();
  /** Set when the register was opened from a budget (b): `filter` is its account. */
  private budget?: string;

  async load(): Promise<void> {
    if (this.loading) return this.loading;
    this.status = 'valuing with ledger-cli…';
    this.draw();
    this.loading = load(VAULT).then((d) => {
      this.data = d;
      this.error = '';
      this.updated = new Date();
    }).catch((e) => {
      this.error = (e as Error).message;
    }).finally(() => {
      this.loading = undefined;
      this.status = '';
      this.draw();
    });
    return this.loading;
  }

  private model(): FinanceModel | undefined {
    const d = this.data;
    return d && buildModel(d.valued, d.cache.transactions, d.budgets, financeConfig(d.settings), today(), this.period);
  }

  private rows(m: FinanceModel): TxRow[] {
    return [...m.unreviewed, ...m.recent.filter((r) => !r.unreviewed)].slice(0, 300);
  }

  private ctx(): P.Ctx | undefined {
    const m = this.model();
    if (!m || !this.data) return undefined;
    const names = this.data.noteNames;
    const goalList = goals(this.data.valued.balances, this.data.alerts.goals, today());
    const alerts = [...financeAlerts(m, this.data.alerts, this.data.cache.parsingErrors.length), ...goalAlerts(this.data.valued.balances, this.data.alerts.goals), ...eventAlerts(this.data.cache.transactions, this.data.events, (n) => names.has(n.split('/').pop()!), today())];
    if (this.data.note) alerts.unshift({ level: 'info', source: 'valuation', text: this.data.note });
    const reg = !this.filter ? undefined
      : this.filter === PENDING ? pendingRegister(this.data.cache.transactions, DEFAULT_CONFIG.reviewTag)
      : this.filter === UNTAGGED ? untaggedRegister(this.data.cache.transactions, this.data.events, today(), DEFAULT_CONFIG.reviewTag)
      : this.filter.startsWith('%') ? tagRegister(this.data.cache.transactions, this.filter, m.period, DEFAULT_CONFIG.reviewTag)
      : register(this.data.cache.transactions, this.filter, m.period, DEFAULT_CONFIG.reviewTag);
    const rows = reg ? reg.rows : this.rows(m);
    this.selected = Math.max(0, Math.min(this.selected, rows.length - 1));
    const budget = this.budget && this.budget === this.filter ? { account: this.budget, limit: budgetFor(this.data.budgets, this.budget, m.period.from, m.period.to) } : undefined;
    return { m, alerts, rows, selected: this.selected, register: reg, marked: this.marked, budget, goals: goalList };
  }

  /** The Investments tab needs investments.json; without it the dashboard shows. */
  private investing(c?: P.Ctx): boolean {
    return this.tab === 'investments' && !!c?.m.analytics;
  }

  private page(c: P.Ctx, cols: number, rows: number, full: boolean): string[] {
    if (!this.investing(c)) return layout(c, cols, rows, full, this.show, !full);
    const list = P.tickerList(c);
    if (this.pendingTicker) {
      const i = list.findIndex((t) => t.sym === this.pendingTicker);
      if (i >= 0) { this.tickerIndex = i; this.tickerOpen = true; }
      this.pendingTicker = undefined;
    }
    this.tickerIndex = Math.max(0, Math.min(this.tickerIndex, list.length - 1));
    const open = this.tickerOpen ? list[this.tickerIndex] : undefined;
    return investLayout(c, cols, rows, full, this.tradeOffset, this.tickerIndex, open);
  }

  draw(): void {
    const cols = process.stdout.columns || 100;
    const rows = process.stdout.rows || 40;
    const c = this.ctx();
    if (!INTERACTIVE) {
      if (c) process.stdout.write(`${this.page(c, Math.min(cols, 120), 1000, true).join('\n')}\n`);
      else if (this.error) process.stderr.write(`finance: ${this.error}\n`);
      return;
    }
    let lines = c ? this.page(c, cols, rows, false).slice(0, rows - 1)
      : [`${fg(C.income, '$')} ${bold('FINANCE')}`, '', this.error ? fg(C.bad, this.error) : dim('Valuing your ledger…')];
    while (lines.length < rows - 1) lines.push('');
    if (this.overlay) lines = compose(lines, this.overlay.o.render(Math.min(cols - 4, 110)), cols);
    lines = lines.slice(0, rows - 1).map((l) => cut(l, cols));
    const keys = this.overlay ? '' : (this.investing(c) ? (this.tickerOpen ? TICKER_KEYS : INVEST_KEYS) : this.filter ? REGISTER_KEYS : KEYS).split(' · ')
      .map((k) => { const [key, ...rest] = k.split(' '); return `${inverse(` ${key} `)} ${rest.join(' ')}`; }).join(' ');
    const right = dim(`${this.flash || this.status || `updated ${this.updated.toTimeString().slice(0, 5)}`}  ${cols}×${rows}`);
    const statusLine = `${pad(cut(keys, Math.max(0, cols - vis(right) - 1)), cols - vis(right))}${right}`;
    process.stdout.write(`\x1b[H${lines.map((l) => pad(l, cols)).join('\n')}\n${cut(statusLine, cols)}\x1b[J`);
  }

  private say(msg: string): void {
    this.flash = msg;
    setTimeout(() => { if (this.flash === msg) { this.flash = ''; this.draw(); } }, 4000);
  }

  private ledgerPath(): string {
    return join(VAULT, this.data!.settings.ledgerFile);
  }

  /** Edit the ledger file (re-read first, so edits made in Obsidian meanwhile are kept), then revalue. */
  private edit(fn: (contents: string) => string, done: string): void {
    try {
      const path = this.ledgerPath();
      const next = fn(readFileSync(path, 'utf8'));
      this.selfWrite = Date.now();
      writeFileSync(path, next);
      this.say(done);
      void this.load();
    } catch (e) {
      this.say(`not saved: ${(e as Error).message}`);
    }
  }

  private current(): TxRow | undefined {
    return this.ctx()?.rows[this.selected];
  }

  /** Remove the ! once the bank shows the charge posted. */
  private posted(row: TxRow): void {
    this.edit((s) => replaceBlock(s, row.tx.block, clearPending(row.tx.block.block)), `posted ${row.payee}`);
  }

  private review(row: TxRow): void {
    this.edit((s) => replaceBlock(s, row.tx.block, removeTag(row.tx.block.block, DEFAULT_CONFIG.reviewTag)), `reviewed ${row.payee}`);
  }

  /** Add (no row), edit (modify) or copy (clone) a transaction in the form. */
  private openForm(operation: Operation, row?: TxRow): void {
    if (!this.data) return;
    const form = new TxForm(this.data.cache, this.data.settings, operation, row?.tx);
    form.events = this.data.events;
    this.overlay = {
      o: form,
      onSubmit: () => {
        if (!form.text) return;
        if (operation === 'modify' && row) this.edit((s) => replaceBlock(s, row.tx.block, form.text!), `saved ${row.payee}`);
        else this.edit((s) => insertTransaction(s, form.text!, form.date), 'transaction added');
      },
    };
  }

  /**
   * Edit the transaction as text in $VISUAL / $EDITOR (vi if neither is set),
   * for anything the form can't express. The block is replaced only if it
   * is still exactly as it was when the editor opened.
   */
  private editRaw(row: TxRow): void {
    const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
    const file = join(mkdtempSync(join(tmpdir(), 'finance-')), 'transaction.ledger');
    writeFileSync(file, `${row.tx.block.block}\n`);
    const out = process.stdout;
    process.stdin.setRawMode(false);
    process.stdin.pause();
    out.write('\x1b[?25h\x1b[?1049l');
    const res = spawnSync('sh', ['-c', `${editor} "$1"`, 'finance', file], { stdio: 'inherit' });
    out.write('\x1b[?1049h\x1b[?25l');
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const text = readFileSync(file, 'utf8').replace(/\s+$/, '');
    rmSync(dirname(file), { recursive: true, force: true });
    if (res.status !== 0) return this.say(`${editor} exited with ${res.status ?? res.signal}; nothing saved`);
    if (text === row.tx.block.block.replace(/\s+$/, '')) return this.say('unchanged');
    if (!text) return this.say('empty — use d in the details to delete');
    this.edit((s) => replaceBlock(s, row.tx.block, text), `saved ${row.payee}`);
  }

  private openDetail(): void {
    const row = this.current();
    if (!row) return;
    const d = new TxDetail(row);
    this.overlay = {
      o: d,
      onSubmit: () => {
        if (d.action === 'review') this.review(row);
        else if (d.action === 'edit') this.openForm('modify', row);
        else if (d.action === 'raw') this.editRaw(row);
        else if (d.action === 'clone') this.openForm('clone', row);
        else if (d.action === 'delete') {
          this.overlay = {
            o: new Confirm('DELETE', [`Delete ${bold(row.payee)} ${dim(`(${shortDate(row.date)})`)} from the ledger?`]),
            onSubmit: () => this.edit((s) => deleteBlock(s, row.tx.block), `deleted ${row.payee}`),
          };
        }
      },
    };
  }

  // ---------------------------------------------------------------- register

  /** Every account and parent, most used first, for the pickers. */
  private accountPool(): string[] {
    const c = this.data!.cache;
    const used = c.accountsByUsage;
    return [...new Set([...used, ...withParents(c.accounts).sort()])];
  }

  /** Tags as ledger queries, %key and %key=value, most used keys first. */
  private tagPool(): string[] {
    const c = this.data!.cache;
    return [PENDING, UNTAGGED, ...c.metadataKeys.flatMap((k) => [`%${k}`, ...(c.metadataValues.get(k) ?? []).filter((v) => v.trim()).map((v) => `%${k}=${v}`)])];
  }

  private pickFilter(): void {
    if (!this.data) return;
    const p = new AccountPrompt('ACCOUNT OR TAG', 'Show the register of one account (and its sub-accounts), or the transactions with a tag: %event or %event=[[Note]]. !pending: transactions still marked ! (pending at the bank). !%event: spending during recent trips with no event tag. Empty shows all transactions.', [...this.accountPool(), ...this.tagPool()], this.filter ?? '');
    this.overlay = {
      o: p,
      onSubmit: () => {
        this.filter = p.value || undefined;
        this.budget = undefined;
        this.marked.clear();
        this.selected = 0;
        if (this.filter && !this.show.has('recent')) this.show.toggle('recent');
      },
    };
  }

  /** Pick a budget and show its account's register, with spent-so-far against the limit. */
  private pickBudget(): void {
    const m = this.ctx()?.m;
    if (!m) return;
    const p = new BudgetPicker(m.periodBudgets, m.period.label.toLowerCase(), this.budget);
    this.overlay = {
      o: p,
      onSubmit: () => {
        if (p.action === 'edit') return this.editBudgets();
        this.filter = this.budget = p.account;
        this.marked.clear();
        this.selected = 0;
        if (!this.show.has('recent')) this.show.toggle('recent');
      },
    };
  }

  /** Edit the budgets in force today, saved from a date (default: the start of this month). */
  private editBudgets(): void {
    const d = this.data;
    if (!d) return;
    const day = today();
    const pool = this.accountPool().filter((a) => a.startsWith('Expenses:'));
    const e = new BudgetEditor(budgetOn(d.budgets, day), `${day.slice(0, 8)}01`, pool, d.budgets.map((b) => b.from));
    this.overlay = {
      o: e,
      onSubmit: () => {
        const r = e.result();
        if (typeof r === 'string') return;
        const replaced = d.budgets.some((b) => b.from === r.from);
        const fresh = Object.keys(r.lines).filter((a) => !pool.includes(a));
        this.overlay = {
          o: new Confirm('SAVE BUDGETS', [
            replaced ? `Replace the budgets that start ${bold(r.from.replace(/-/g, '/'))} with:` : `Add budgets from ${bold(r.from.replace(/-/g, '/'))} (earlier months keep theirs):`,
            '',
            ...budgetBlockText(r.from, r.lines).split('\n').map((l) => dim(l)),
            ...fresh.map((a) => fg(C.spent, `${a} is a new account — check the spelling.`)),
          ]),
          onSubmit: () => this.edit((s) => saveBudgets(s, r.from, r.lines).text, replaced ? `budgets from ${r.from.replace(/-/g, '/')} replaced` : `budgets from ${r.from.replace(/-/g, '/')} added`),
        };
      },
    };
  }

  private registerRows(): RegisterRow[] {
    return (this.ctx()?.register?.rows ?? []);
  }

  private toggleMark(advance: boolean): void {
    if (!this.filter) return this.say('press f to pick an account first');
    const row = this.registerRows()[this.selected];
    if (!row) return;
    const key = txKey(row.tx);
    if (this.marked.has(key)) this.marked.delete(key); else this.marked.add(key);
    if (advance) this.selected = Math.min(this.registerRows().length - 1, this.selected + 1);
  }

  private toggleAll(): void {
    if (!this.filter) return this.say('press f to pick an account first');
    const keys = this.registerRows().map((r) => txKey(r.tx));
    const all = keys.every((k) => this.marked.has(k));
    keys.forEach((k) => (all ? this.marked.delete(k) : this.marked.add(k)));
  }

  /** Marked rows (in this period), or the selected row when nothing is marked. */
  private targets(): RegisterRow[] {
    const rows = this.registerRows();
    const marked = rows.filter((r) => this.marked.has(txKey(r.tx)));
    return marked.length ? marked : rows.slice(this.selected, this.selected + 1);
  }

  private pickMove(): void {
    const from = this.filter;
    if (!from || !this.data) return this.say('press f to pick an account first');
    if (from.startsWith('%') || from === UNTAGGED || from === PENDING) return this.say('M moves postings of an account; pick an account with f');
    const rows = this.targets();
    if (!rows.length) return;
    const p = new AccountPrompt('MOVE TO', `Move the ${from} posting of ${rows.length} transaction${rows.length > 1 ? 's' : ''} to another account. Sub-accounts move along (${from}:X → <new>:X).`, this.accountPool(), '', true);
    this.overlay = {
      o: p,
      onSubmit: () => {
        const to = p.value;
        if (!to || to === from) return;
        const total = rows.reduce((s, r) => s + r.amount, 0);
        const list = rows.slice(0, 10).map((r) => `  ${dim(dayMonth(r.date).padEnd(7))}${pad(r.payee, 34)} ${P.money(r.amount, true)}`);
        if (rows.length > 10) list.push(dim(`  … ${rows.length - 10} more`));
        this.overlay = {
          o: new Confirm('MOVE', [`Move ${bold(String(rows.length))} posting${rows.length > 1 ? 's' : ''} (${bold(P.money(total, true))})`, `from ${bold(from)}`, `to   ${bold(to)}?`, ...(this.accountPool().includes(to) ? [] : [fg(C.spent, `${to} is a new account — check the spelling.`)]), '', ...list]),
          onSubmit: () => this.movePostings(rows, from, to),
        };
      },
    };
  }

  /** Re-point the postings under `from` to `to` with the form logic, all in one write. */
  private movePostings(rows: RegisterRow[], from: string, to: string): void {
    const d = this.data!;
    try {
      const edits = rows.map((r) => {
        const ctx: FormContext = { operation: 'modify', settings: d.settings, txCache: d.cache, initialState: r.tx };
        const { values, leadingComments } = initialValues(ctx);
        values.lines = values.lines.map((l) => {
          const { account } = splitVirtual(l.account, l.virtual);
          const real = dealiasAccount(account, d.cache.aliases);
          return under(real, from) ? { ...l, account: to + real.slice(from.length) } : l;
        });
        return { block: r.tx.block, text: buildTransactionText(values, ctx, leadingComments) };
      });
      // Bottom-up, so earlier line numbers stay valid.
      edits.sort((a, b) => b.block.firstLine - a.block.firstLine);
      this.marked.clear();
      this.edit((s) => edits.reduce((acc, e) => replaceBlock(acc, e.block, e.text), s), `moved ${edits.length} posting${edits.length > 1 ? 's' : ''} to ${to}`);
    } catch (e) {
      this.say(`not moved: ${(e as Error).message}`);
    }
  }

  /** Tag the marked transactions (or the selected one) with an event, or "none". */
  private pickEventTag(): void {
    if (!this.filter || !this.data) return this.say('press f to pick an account, a tag or !%event first');
    const rows = this.targets();
    if (!rows.length) return;
    const d = this.data;
    // Events on the rows' dates first (trips first), then every event note, newest first.
    const on = [...new Set(rows.flatMap((r) => eventsOn(d.events, r.date).map((e) => e.name)))];
    const all = [...d.events].sort((a, b) => b.from.localeCompare(a.from)).map((e) => e.name);
    const pool = [...new Set([...on, ...all])].map((n) => `[[${n}]]`);
    const same = [...new Set(rows.map((r) => r.event).filter(Boolean))];
    const p = new AccountPrompt('TAG EVENT', `Tag ${rows.length} transaction${rows.length > 1 ? 's' : ''} with an event note, or "none" for not part of one.`, [...pool, 'none'], same.length === 1 ? `[[${same[0]}]]` : '');
    this.overlay = {
      o: p,
      onSubmit: () => {
        const value = p.value.trim();
        if (!value) return;
        const list = rows.slice(0, 10).map((r) => `  ${dim(dayMonth(r.date).padEnd(7))}${pad(r.payee, 34)} ${P.money(r.amount, true)}`);
        if (rows.length > 10) list.push(dim(`  … ${rows.length - 10} more`));
        this.overlay = {
          o: new Confirm('TAG EVENT', [`Tag ${bold(String(rows.length))} transaction${rows.length > 1 ? 's' : ''} with ${bold(`event: ${value}`)}?`, '', ...list]),
          onSubmit: () => {
            const edits = rows.map((r) => ({ block: r.tx.block, text: setEventTag(r.tx.block.block, value) })).sort((a, b) => b.block.firstLine - a.block.firstLine);
            this.marked.clear();
            this.edit((s) => edits.reduce((acc, e) => replaceBlock(acc, e.block, e.text), s), `tagged ${edits.length} with event: ${value}`);
          },
        };
      },
    };
  }

  /** Set money aside for a savings goal from the liquid accounts (never more than is free). */
  private openSetAside(): void {
    const d = this.data;
    if (!d) return;
    const names = d.alerts.goals.map((g) => g.name);
    const bal = d.valued.balances;
    const investments = Object.values(financeConfig(d.settings).investments).flat();
    const isGoal = (a: string) => names.some((g) => sourceOf(a, g) !== undefined);
    const rows: SetAsideRow[] = Object.keys(bal)
      .filter((a) => DEFAULT_CONFIG.liquid.some((p) => a === p || a.startsWith(`${p}:`)))
      .filter((a) => !isGoal(a) && !investments.some((p) => a === p || a.startsWith(`${p}:`)))
      .map((account) => ({ account, free: bal[account] ?? 0, aside: Object.fromEntries(names.map((g) => [g, bal[`${account}:${g}`] ?? 0])) }))
      .filter((r) => Math.abs(r.free) >= 1 || Object.values(r.aside).some((v) => Math.abs(v) >= 0.005))
      .sort((a, b) => b.free - a.free);
    const o = new SetAsideOverlay(names, rows);
    const submit = () => {
      const r = o.result();
      if (typeof r === 'string') return;
      const day = today();
      const text = setAsideText(day, o.goal, r);
      this.overlay = {
        o: new Confirm('SET ASIDE', ['This goes into the ledger file:', '', ...text.split('\n').map((l) => dim(l))]),
        onSubmit: () => this.edit((s) => insertTransaction(s, text, day), `set aside for ${o.goal}`),
      };
    };
    this.overlay = { o, onSubmit: submit };
  }

  private shiftPeriod(d: 1 | -1): void {
    const i = PERIODS.findIndex((p) => p.id === this.period);
    this.period = PERIODS[(i + d + PERIODS.length) % PERIODS.length].id;
  }

  private onKey(k: string): void {
    if (this.overlay) {
      const current = this.overlay;
      const res = current.o.key(k);
      if (res === 'close') this.overlay = undefined;
      if (res === 'submit') {
        this.overlay = undefined;
        current.onSubmit?.();
      }
      this.draw();
      return;
    }
    if (k === 'q' || k === '\x03') process.exit(0);
    if (k === 'r') { void this.load(); return; }
    if (k === '\t' || k === 'i') {
      if (!this.data?.valued.analytics) this.say('no investments.json yet: it comes from Scripts/ledger/investments.py');
      else this.tab = this.tab === 'investments' ? 'dashboard' : 'investments';
      this.draw();
      return;
    }
    if (this.investing(this.ctx())) {
      const tickers = this.data?.valued.analytics?.tickers?.length ?? 0;
      const trades = this.data?.valued.analytics?.trades.length ?? 0;
      if (k === '\x1b[A' || k === 'k') this.tickerIndex = Math.max(0, this.tickerIndex - 1);
      else if (k === '\x1b[B' || k === 'j') this.tickerIndex = Math.min(Math.max(0, tickers - 1), this.tickerIndex + 1);
      else if (k === '\r' || k === '\n') this.tickerOpen = true;
      else if (k === '\x1b[5~') this.tradeOffset = Math.max(0, this.tradeOffset - 10);
      else if (k === '\x1b[6~') this.tradeOffset = Math.min(Math.max(0, trades - 1), this.tradeOffset + 10);
      else if (k === 'g') this.tickerIndex = 0;
      else if (k === '\x1b') { if (this.tickerOpen) this.tickerOpen = false; else this.tab = 'dashboard'; }
      this.draw();
      return;
    }
    const n = this.ctx()?.rows.length ?? 0;
    if (k === '\x1b[D' || k === '[' || k === 'h') this.shiftPeriod(-1);
    else if (k === '\x1b[C' || k === ']' || k === 'l') this.shiftPeriod(1);
    else if (k === '\x1b[A' || k === 'k') this.selected = Math.max(0, this.selected - 1);
    else if (k === '\x1b[B' || k === 'j') this.selected = Math.min(n - 1, this.selected + 1);
    else if (k === '\x1b[5~') this.selected = Math.max(0, this.selected - 10);
    else if (k === '\x1b[6~') this.selected = Math.min(n - 1, this.selected + 10);
    else if (k === 'g') this.selected = 0;
    else if (k === '\r' || k === '\n') this.openDetail();
    else if (k === 'a') this.openForm('new');
    else if (k === 'e') { const r = this.current(); if (r) this.openForm('modify', r); }
    else if (k === 'E') { const r = this.current(); if (r) this.editRaw(r); }
    else if (k === 'c') { const r = this.current(); if (r?.status === '!') this.posted(r); else this.say('not pending'); }
    else if (k === 'v') { const r = this.current(); if (r?.unreviewed) this.review(r); else this.say('already reviewed'); }
    else if (/^[0-9]$/.test(k)) this.show.toggleKey(k);
    else if (k === 'p') this.say(`preset: ${this.show.cycle()}`);
    else if (k === 'm') this.overlay = { o: new CardsMenu(this.show) };
    else if (k === 'f') this.pickFilter();
    else if (k === 'b') this.pickBudget();
    else if (k === ' ') this.toggleMark(true);
    else if (k === '*') this.toggleAll();
    else if (k === 'M') this.pickMove();
    else if (k === 'T') this.pickEventTag();
    else if (k === 's') this.openSetAside();
    else if (k === '\x1b') {
      if (this.marked.size) this.marked.clear();
      else if (this.filter) { this.filter = this.budget = undefined; this.selected = 0; }
    }
    this.draw();
  }

  async run(): Promise<void> {
    if (!INTERACTIVE) {
      await this.load();
      if (!this.data) process.exit(1);
      return;
    }
    const out = process.stdout;
    out.write('\x1b[?1049h\x1b[?25l');
    process.on('exit', () => {
      out.write('\x1b[?25h\x1b[?1049l');
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    });
    process.on('SIGINT', () => process.exit(0));
    process.on('SIGTERM', () => process.exit(0));
    out.on('resize', () => this.draw());
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    // One read can hold several keys (typing fast, a held arrow, a paste).
    process.stdin.on('data', (chunk: string) => {
      for (const k of chunk.match(/\x1b\[[0-9;]*[~A-Za-z]|\x1b.?|[\s\S]/gu) ?? []) this.onKey(k);
    });

    await this.load();
    // Reload when the ledger changes elsewhere (Obsidian, an editor, an import).
    if (this.data) {
      const path = this.ledgerPath();
      watchFile(path, { interval: 2000 }, () => {
        if (Date.now() - this.selfWrite < 3000) return;
        this.say('ledger changed — reloading');
        void this.load();
      });
      process.on('exit', () => unwatchFile(path));
    }
    // A new day changes "this month" and the alerts.
    setInterval(() => this.draw(), 60 * 1000);
  }
}

void new App().run();
