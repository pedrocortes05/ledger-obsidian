/**
 * Loads what the finance dashboards need inside Obsidian: dollar valuation
 * through ledger-cli on desktop (Electron's child_process, reached through
 * window.require so the mobile bundle has no Node imports), the parser's
 * estimate on mobile, budgets, and the Alerts note's config.
 *
 * The valuation is cached until the ledger file or the price database
 * changes, so several open dashboards share one set of ledger runs.
 */

import type LedgerPlugin from '../main';
import { AlertConfig, parseAlertConfig } from './alerts';
import { BudgetBlock, parseBudgets } from './budgets';
import { analyticsPath, parseAnalytics } from './investments';
import { financeConfig } from './model';
import { baseArgs, parserValuation, Runner, valuate, Valued } from './valuation';
import { FileSystemAdapter, normalizePath, parseYaml, Platform, TFile } from 'obsidian';

export interface FinanceData {
  valued: Valued;
  budgets: BudgetBlock[];
  /** Why the numbers are estimated, when ledger-cli could not be used. */
  note?: string;
}

type ExecFile = (file: string, args: string[], opts: { maxBuffer: number; cwd?: string }, cb: (err: (Error & { code?: string }) | null, stdout: string, stderr: string) => void) => void;

const nodeRequire = (): ((m: string) => unknown) | undefined =>
  (window as unknown as { require?: (m: string) => unknown }).require;

/** Where ledger usually lives when Obsidian was started without a login shell's PATH. */
const CANDIDATES = [
  '~/.nix-profile/bin/ledger',
  '/etc/profiles/per-user/$USER/bin/ledger',
  '/run/current-system/sw/bin/ledger',
  '/opt/homebrew/bin/ledger',
  '/usr/local/bin/ledger',
  '/usr/bin/ledger',
];

export const todayISO = (): string => window.moment().format('YYYY-MM-DD');

export class FinanceService {
  private data?: Promise<FinanceData>;
  private stamp = '';
  private binary?: string;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly plugin: LedgerPlugin) {}

  /** fn runs whenever the data may have changed; returns the unsubscribe. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Drops the cache when the ledger or prices changed (or always, when forced) and tells the dashboards. */
  invalidate(force = false): void {
    if (force || this.currentStamp() !== this.stamp) this.data = undefined;
    this.listeners.forEach((fn) => fn());
  }

  load(): Promise<FinanceData> {
    const stamp = this.currentStamp();
    if (!this.data || stamp !== this.stamp) {
      this.stamp = stamp;
      const p = this.compute();
      this.data = p;
      p.catch(() => { if (this.data === p) this.data = undefined; });
    }
    return this.data;
  }

  async alertConfig(): Promise<AlertConfig> {
    const f = this.plugin.app.vault.getFileByPath(normalizePath(this.plugin.settings.alertsPath));
    if (!f) return parseAlertConfig(undefined);
    const block = (await this.plugin.app.vault.cachedRead(f)).match(/```ledger-alerts\n([\s\S]*?)\n```/);
    return parseAlertSource(block?.[1]);
  }

  private file(path: string): TFile | null {
    return this.plugin.app.vault.getFileByPath(normalizePath(path));
  }

  private currentStamp(): string {
    const s = this.plugin.settings;
    return [s.ledgerFile, s.priceDb, s.ledgerBinary, s.investmentAccounts, this.file(s.ledgerFile)?.stat.mtime, this.file(s.priceDb)?.stat.mtime,
      this.file(analyticsPath(s.priceDb))?.stat.mtime].join('|');
  }

  private async compute(): Promise<FinanceData> {
    const { settings, app } = this.plugin;
    const ledger = this.file(settings.ledgerFile);
    const text = ledger ? await app.vault.cachedRead(ledger) : '';
    const budgets = parseBudgets(text);
    // A plain vault file, so mobile gets the analytics as well.
    const analyticsFile = this.file(analyticsPath(settings.priceDb));
    const analytics = analyticsFile ? parseAnalytics(await app.vault.read(analyticsFile)) : undefined;
    const estimate = (note: string): FinanceData => ({ valued: { ...parserValuation(this.plugin.txCache.transactions), analytics }, budgets, note });

    const run = await this.runner();
    if (typeof run === 'string') return estimate(run);
    try {
      return { valued: { ...(await valuate(run, financeConfig(settings).investments, todayISO())), analytics }, budgets };
    } catch (e) {
      console.error('ledger: ledger-cli valuation failed', e);
      return estimate(`ledger-cli failed: ${firstLine(e)}`);
    }
  }

  /** A runner for ledger-cli, or the reason there is none. */
  private async runner(): Promise<Runner | string> {
    if (!Platform.isDesktopApp) return 'Estimated: ledger-cli is only available on desktop.';
    const adapter = this.plugin.app.vault.adapter;
    const req = nodeRequire();
    if (!(adapter instanceof FileSystemAdapter) || !req) return 'Estimated: the vault is not on a local disk.';
    const base = adapter.getBasePath();
    const { settings } = this.plugin;
    const execFile = (req('child_process') as { execFile: ExecFile }).execFile;
    const exec = (bin: string, args: string[]) => new Promise<string>((resolve, reject) =>
      execFile(bin, args, { maxBuffer: 64 << 20, cwd: base }, (err, out, stderr) => {
        if (err && !out) reject(Object.assign(err, { message: stderr?.trim() || err.message }));
        else resolve(out);
      }));

    if (!this.binary) {
      const os = req('os') as { homedir(): string; userInfo(): { username: string } };
      const candidates = [settings.ledgerBinary, ...CANDIDATES]
        .map((c) => c.replace(/^~/, os.homedir()).replace('$USER', os.userInfo().username));
      for (const bin of candidates) {
        try {
          await exec(bin, ['--version']);
          this.binary = bin;
          break;
        } catch (e) {
          if ((e as { code?: string }).code !== 'ENOENT') return `Estimated: ${bin} --version failed: ${firstLine(e)}`;
        }
      }
      if (!this.binary) return `Estimated: ledger-cli not found (tried "${settings.ledgerBinary}"; set its path in the Ledger settings).`;
    }
    const bin = this.binary;
    const prices = this.file(settings.priceDb) ? `${base}/${normalizePath(settings.priceDb)}` : undefined;
    const args = baseArgs(`${base}/${normalizePath(settings.ledgerFile)}`, prices);
    return (more) => exec(bin, [...args, ...more]);
  }

  /** Forget the resolved binary (after the setting changes). */
  resetBinary(): void {
    this.binary = undefined;
  }
}

export function parseAlertSource(source: string | undefined): AlertConfig {
  if (source === undefined) return parseAlertConfig(undefined);
  try {
    return parseAlertConfig(parseYaml(source));
  } catch (e) {
    return { builtin: {}, rules: [], goals: [], errors: [`YAML: ${firstLine(e)}`] };
  }
}

const firstLine = (e: unknown): string => String((e as Error)?.message ?? e).split('\n')[0];
