/**
 * Node-side loading for the `finance` terminal app and the previews: the
 * plugin's settings from the vault (read-only), the parsed ledger, the
 * ledger-cli valuation, budgets and the Alerts note — the same inputs the
 * Obsidian dashboard uses, so both show the same numbers.
 */

import { execFile } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import moment from 'moment';
import { parse as parseYaml } from 'yaml';
import { AlertConfig, parseAlertConfig } from '../src/finance/alerts';
import { BudgetBlock, parseBudgets } from '../src/finance/budgets';
import { DEFAULT_CONFIG } from '../src/finance/model';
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
    return { builtin: {}, rules: [], errors: [`${s.alertsPath}: ${(e as Error).message.split('\n')[0]}`] };
  }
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
    valued = await valuate(ledgerRunner(vault, settings), DEFAULT_CONFIG.investments, today());
  } catch (e) {
    valued = parserValuation(cache.transactions);
    note = `ledger-cli failed (${(e as Error).message.split('\n')[0]}); $ amounts only`;
  }
  return { vault, settings, text, cache, valued, budgets: parseBudgets(text), alerts: readAlerts(vault, settings), note, ms: Date.now() - t0 };
}
