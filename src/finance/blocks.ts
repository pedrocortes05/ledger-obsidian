/**
 * ```ledger-dashboard``` — the finance card dashboard — and ```ledger-alerts```
 * — the Alerts note rendered as what it does right now. Both read through
 * FinanceService and redraw when the ledger, the prices or the note change.
 *
 * Dashboard block options (YAML, all optional):
 *   period: month | last-month | 3m | ytd | 12m | all
 *   tab: dashboard | investments
 */

import { LedgerModifier } from '../file-interface';
import type LedgerPlugin from '../main';
import { AlertConfig, BUILTIN_DEFAULTS, evaluateRule, FinanceAlert, financeAlerts, postingFields } from './alerts';
import { CardId, CARDS, presetOf, PRESETS } from './cards';
import { eventNotes, noteExists } from './eventBlocks';
import { eventAlerts } from './events';
import { goalAlerts, goals } from './goals';
import { buildModel, DEFAULT_CONFIG, financeConfig, FinanceModel, PeriodId, PERIODS, TxRow } from './model';
import { FinanceData, parseAlertSource, todayISO } from './service';
import { FinanceTab, renderFinance } from './ui/dashboardView';
import { button, el } from './ui/dom';
import { MarkdownRenderChild, Modal, normalizePath, parseYaml } from 'obsidian';

const ICON: Record<string, string> = { bad: '✗', warn: '!', info: 'i' };

const blockOptions = (source: string): Record<string, unknown> => {
  try {
    const o = parseYaml(source) as unknown;
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

function model(plugin: LedgerPlugin, data: FinanceData, period: PeriodId): FinanceModel {
  return buildModel(data.valued, plugin.txCache.transactions, data.budgets, financeConfig(plugin.settings), todayISO(), period);
}

export class FinanceDashboardBlock extends MarkdownRenderChild {
  private period: PeriodId;
  private tab: FinanceTab;
  private ticker?: string;
  private data?: FinanceData;
  private error?: string;
  private alertConfig?: AlertConfig;

  constructor(el: HTMLElement, private readonly plugin: LedgerPlugin, source: string, private readonly sourcePath: string) {
    super(el);
    const p = String(blockOptions(source)['period'] ?? 'month');
    this.period = PERIODS.some((x) => x.id === p) ? (p as PeriodId) : 'month';
    this.tab = blockOptions(source)['tab'] === 'investments' ? 'investments' : 'dashboard';
  }

  onload(): void {
    this.register(this.plugin.finance.subscribe(() => void this.fetch()));
    this.registerEvent(this.plugin.app.metadataCache.on('changed', (file) => {
      if (file.path === normalizePath(this.plugin.settings.alertsPath)) void this.loadAlerts().then(() => this.paint());
    }));
    void this.loadAlerts();
    void this.fetch();
  }

  private async loadAlerts(): Promise<void> {
    this.alertConfig = await this.plugin.finance.alertConfig();
  }

  private async fetch(): Promise<void> {
    this.paint(this.data ? 'Updating…' : 'Valuing your ledger…');
    try {
      this.data = await this.plugin.finance.load();
      this.error = undefined;
    } catch (e) {
      this.error = `Could not load the ledger: ${(e as Error).message}`;
    }
    this.paint();
  }

  private paint(loading?: string): void {
    const { plugin } = this;
    const m = this.data ? model(plugin, this.data, this.period) : undefined;
    const alerts: FinanceAlert[] = m && this.alertConfig ? [...financeAlerts(m, this.alertConfig, plugin.txCache.parsingErrors.length), ...goalAlerts(this.data!.valued.balances, this.alertConfig.goals), ...eventAlerts(plugin.txCache.transactions, eventNotes(plugin.app), noteExists(plugin.app), todayISO())] : [];
    if (this.data?.note) alerts.unshift({ level: 'info', source: 'valuation', text: this.data.note });
    const ledgerFile = () => plugin.app.vault.getFileByPath(plugin.settings.ledgerFile);
    renderFinance(this.containerEl, {
      model: m,
      loading,
      tab: this.tab,
      ticker: this.ticker,
      error: this.error,
      alerts,
      visible: new Set(plugin.settings.dashboardCards as CardId[]),
      goals: this.data && this.alertConfig ? goals(this.data.valued.balances, this.alertConfig.goals, todayISO()) : [],
    }, {
      period: (id) => { this.period = id; this.paint(); },
      tab: (id) => { this.tab = id; this.ticker = undefined; this.paint(); },
      ticker: (sym) => { this.ticker = sym; this.paint(); },
      add: () => void plugin.openAddTransaction(),
      edit: (row: TxRow) => { const f = ledgerFile(); if (f) new LedgerModifier(plugin, f).openExpenseModal('modify', row.tx); },
      review: (row: TxRow) => { const f = ledgerFile(); if (f) void new LedgerModifier(plugin, f).removeTag(row.tx, DEFAULT_CONFIG.reviewTag); },
      openLedger: () => void plugin.openLedgerDashboard(),
      editAlerts: () => void plugin.app.workspace.openLinkText(plugin.settings.alertsPath, this.sourcePath, false),
      cards: () => new FinanceCardsModal(plugin, () => this.paint()).open(),
      refresh: () => plugin.finance.invalidate(true),
    });
  }
}

export class FinanceAlertsBlock extends MarkdownRenderChild {
  private data?: FinanceData;

  constructor(el: HTMLElement, private readonly plugin: LedgerPlugin, private readonly source: string) {
    super(el);
  }

  onload(): void {
    this.register(this.plugin.finance.subscribe(() => void this.fetch()));
    void this.fetch();
  }

  private async fetch(): Promise<void> {
    this.paint();
    try { this.data = await this.plugin.finance.load(); } catch { /* shown as "not loaded" */ }
    this.paint();
  }

  private paint(): void {
    const root = this.containerEl;
    root.replaceChildren();
    root.className = 'lg-alerts';
    const cfg = parseAlertSource(this.source);
    const m = this.data ? model(this.plugin, this.data, 'month') : undefined;

    const now = el(root, 'div', 'lg-card');
    if (!m) {
      el(now, 'div', 'lg-eyebrow', 'Showing now');
      el(now, 'div', 'lg-muted', 'Valuing your ledger…');
    } else {
      const alerts = [...financeAlerts(m, cfg, this.plugin.txCache.parsingErrors.length), ...goalAlerts(this.data!.valued.balances, cfg.goals), ...eventAlerts(this.plugin.txCache.transactions, eventNotes(this.plugin.app), noteExists(this.plugin.app), todayISO())].filter((a) => a.source !== 'config');
      el(now, 'div', 'lg-eyebrow', `Showing now · ${alerts.length}`);
      if (!alerts.length) el(now, 'div', 'lg-muted', 'Nothing to flag.');
      for (const a of alerts) {
        const row = el(now, 'div', `lg-alert lg-alert-${a.level}`);
        el(row, 'span', 'lg-alert-icon', ICON[a.level]);
        el(row, 'span', 'lg-alert-text', a.text);
        el(row, 'span', 'lg-alert-meta', a.source);
      }
    }

    if (cfg.rules.length) {
      const box = el(root, 'div', 'lg-card');
      el(box, 'div', 'lg-eyebrow', 'Your rules');
      const today = todayISO();
      const longest = Math.max(...cfg.rules.map((r) => r.days));
      const since = new Date(Date.parse(`${today}T12:00:00Z`) - longest * 86400000).toISOString().slice(0, 10);
      const rows = postingFields(this.plugin.txCache.transactions, today, since);
      cfg.rules.forEach((r, i) => {
        let hit: { text: string; count: number } | undefined;
        let err = '';
        try { hit = evaluateRule(r, rows, today); } catch (e) { err = (e as Error).message; }
        const row = el(box, 'div', `lg-rule${hit ? ' is-firing' : ''}${err ? ' is-error' : ''}`);
        const top = el(row, 'div', 'lg-rule-top');
        el(top, 'span', `lg-rule-state lg-alert-${hit ? r.level : 'quiet'}`, err ? 'error' : hit ? `firing · ${hit.count}` : 'quiet');
        el(top, 'code', 'lg-rule-when', r.when);
        el(row, 'div', 'lg-rule-say', err || (hit ? hit.text : r.say));
        el(row, 'div', 'lg-rule-meta', `rule ${i + 1} · ${r.level} · last ${r.days} days${r.count > 1 ? ` · at least ${r.count}` : ''}`);
      });
    }

    const b = el(root, 'div', 'lg-card');
    el(b, 'div', 'lg-eyebrow', 'Built-in checks');
    const chips = el(b, 'div', 'lg-chips');
    for (const id of Object.keys(BUILTIN_DEFAULTS)) {
      const off = cfg.builtin[id] === false;
      const params = { ...BUILTIN_DEFAULTS[id], ...(cfg.builtin[id] || {}) };
      const desc = Object.entries(params).filter(([k]) => k !== 'level').map(([k, v]) => `${k} ${v}`).join(', ');
      el(chips, 'span', `lg-chip${off ? ' is-off' : ''}`, `${off ? '○' : '●'} ${id}${desc && !off ? ` · ${desc}` : ''}`);
    }

    if (cfg.errors.length) {
      const e = el(root, 'div', 'lg-card');
      el(e, 'div', 'lg-eyebrow', 'Problems in this note');
      for (const msg of cfg.errors) el(e, 'div', 'lg-error', msg);
    }
  }
}

export class FinanceCardsModal extends Modal {
  constructor(private readonly plugin: LedgerPlugin, private readonly onChange: () => void) {
    super(plugin.app);
  }

  onOpen(): void {
    this.modalEl.addClass('lg-modal');
    this.draw();
  }

  private async set(cards: string[]): Promise<void> {
    this.plugin.settings.dashboardCards = cards.length ? cards : ['hero'];
    await this.plugin.saveData(this.plugin.settings);
    this.onChange();
    this.draw();
  }

  private draw(): void {
    const root = this.contentEl;
    root.replaceChildren();
    root.className = 'lg-cards-menu';
    el(root, 'div', 'lg-title', 'Dashboard cards');
    el(root, 'div', 'lg-muted lg-small', 'Shared with the finance terminal app and your other devices.');
    const vis = new Set(this.plugin.settings.dashboardCards);
    const current = presetOf(vis);
    el(root, 'div', 'lg-eyebrow', 'Presets');
    const row = el(root, 'div', 'lg-tools');
    for (const p of PRESETS) {
      const b = button(row, p.label, () => void this.set(p.cards), 'plain');
      if (p.id === current) b.classList.add('is-active');
    }
    el(root, 'div', 'lg-eyebrow', 'Cards');
    for (const c of CARDS) {
      const r = el(root, 'label', 'lg-toggle-row');
      el(r, 'span', 'lg-toggle-text', c.label);
      if (c.key) el(r, 'kbd', 'lg-key-hint', c.key);
      const box = el(r, 'input', 'lg-toggle');
      box.type = 'checkbox';
      box.checked = vis.has(c.id);
      box.addEventListener('change', () => {
        const next = CARDS.map((x) => x.id).filter((id) => (id === c.id ? box.checked : vis.has(id)));
        void this.set(next);
      });
    }
  }
}
