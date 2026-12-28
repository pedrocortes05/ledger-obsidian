/**
 * Node-side loading for the `finance` terminal app and the previews: the
 * plugin's settings from the vault (read-only), the parsed ledger, the
 * ledger-cli valuation, budgets and the Alerts note — the same inputs the
 * Obsidian dashboard uses, so both show the same numbers.
 */

import { execFile } from 'child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from 'fs';
import { join } from 'path';
import moment from 'moment';
import { parse as parseYaml } from 'yaml';
import { AlertConfig, parseAlertConfig } from '../src/finance/alerts';
import { BudgetBlock, parseBudgets } from '../src/finance/budgets';
import { eventNote, EventNote } from '../src/finance/events';
import { Analytics, analyticsPath, parseAnalytics } from '../src/finance/investments';
import { financeConfig } from '../src/finance/model';
import { baseArgs, parserValuation, Runner, valuate, Valued } from '../src/finance/valuation';
import { parse, TransactionCache } from '../src/parser';
import { ISettings, settingsWithDefaults } from '../src/settings';

// The parser reads dates through window.moment, as it does inside Obsidian.
const g = globalThis as unknown as { window?: { moment: typeof moment } };
g.window = Object.assign(g.window ?? {}, { moment });

export const PLUGIN_ID = 'ledger-obsidian-pedro';

export interface Loaded {
  vault: string;
  settings: ISettings;
  text: string;
  cache: TransactionCache;
  valued: Valued;
  budgets: BudgetBlock[];
  alerts: AlertConfig;
  /** Event notes (tagged `event`) and every note's name, for event tags. */
  events: EventNote[];
  noteNames: Set<string>;
  note?: string;
  ms: number;
}

export function readSettings(vault: string): ISettings {
  const file = join(vault, '.obsidian/plugins', PLUGIN_ID, 'data.json');
  try {
    return settingsWithDefaults(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return settingsWithDefaults({});
  }
}

export function ledgerRunner(vault: string, s: ISettings): Runner {
  const prices = join(vault, s.priceDb);
  const args = baseArgs(join(vault, s.ledgerFile), existsSync(prices) ? prices : undefined);
  return (more) => new Promise((resolve, reject) =>
    execFile(s.ledgerBinary || 'ledger', [...args, ...more], { maxBuffer: 64 << 20, cwd: vault }, (err, out, stderr) =>
      err && !out ? reject(new Error(stderr.trim() || err.message)) : resolve(out)));
}

export function readAlerts(vault: string, s: ISettings): AlertConfig {
  try {
    const block = readFileSync(join(vault, s.alertsPath), 'utf8').match(/```ledger-alerts\n([\s\S]*?)\n```/);
    return parseAlertConfig(block ? parseYaml(block[1]) : undefined);
  } catch (e) {
    return { builtin: {}, rules: [], goals: [], errors: [`${s.alertsPath}: ${(e as Error).message.split('\n')[0]}`] };
  }
}

/** investments.json from investments.py, next to the price database. */
export function readAnalytics(vault: string, s: ISettings): Analytics | undefined {
  const file = join(vault, analyticsPath(s.priceDb));
  return existsSync(file) ? parseAnalytics(readFileSync(file, 'utf8')) : undefined;
}

export const today = (): string => moment().format('YYYY-MM-DD');

export async function load(vault: string): Promise<Loaded> {
  const t0 = Date.now();
  const settings = readSettings(vault);
  const text = readFileSync(join(vault, settings.ledgerFile), 'utf8');
  const cache = parse(text, settings);
  let valued: Valued;
  let note: string | undefined;
  try {
    valued = await valuate(ledgerRunner(vault, settings), financeConfig(settings).investments, today());
  } catch (e) {
    valued = parserValuation(cache.transactions);
    note = `ledger-cli failed (${(e as Error).message.split('\n')[0]}); $ amounts only`;
  }
  valued.analytics = readAnalytics(vault, settings);
  const { events, noteNames } = readNotes(vault);
  return { vault, settings, text, cache, valued, budgets: parseBudgets(text), alerts: readAlerts(vault, settings), events, noteNames, note, ms: Date.now() - t0 };
}

const unquote = (s: string) => s.replace(/^(["'])(.*)\1$/, '$2');

/** The frontmatter of a note: flat keys, strings and string lists — enough for event notes. */
export function frontmatter(text: string): Record<string, unknown> | undefined {
  if (!text.startsWith('---')) return undefined;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return undefined;
  const out: Record<string, unknown> = {};
  let list: string[] | undefined;
  for (const line of text.slice(3, end).split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && list) { list.push(unquote(item[1].trim())); continue; }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    list = undefined;
    if (!kv) continue;
    const v = kv[2].trim();
    if (v === '') out[kv[1]] = list = [];
    else if (v.startsWith('[') && v.endsWith(']') && !v.startsWith('[[')) out[kv[1]] = v.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
    else out[kv[1]] = unquote(v);
  }
  return out;
}

/** Event notes and all note names in the vault, reading only the start of each note. */
function readNotes(vault: string): { events: EventNote[]; noteNames: Set<string> } {
  const events: EventNote[] = [];
  const noteNames = new Set<string>();
  const buf = Buffer.alloc(8192);
  const walk = (dir: string) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (d.name.startsWith('.')) continue;
      const p = join(dir, d.name);
      if (d.isDirectory()) { walk(p); continue; }
      if (!d.name.endsWith('.md')) continue;
      const name = d.name.slice(0, -3);
      noteNames.add(name);
      const fd = openSync(p, 'r');
      const n = readSync(fd, buf, 0, buf.length, 0);
      closeSync(fd);
      const e = eventNote(name, frontmatter(buf.toString('utf8', 0, n)));
      if (e) events.push(e);
    }
  };
  try { walk(vault); } catch { /* an unreadable folder just means fewer notes */ }
  return { events, noteNames };
}
