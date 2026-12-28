/**
 * ```ledger-event``` — in an event note: what the transactions tagged
 * `; event: [[this note]]` received and spent, and the list. Options (YAML):
 *   event: "[[Another note]]"   show that event instead of this note
 *
 * ```ledger-events``` — every tagged event with its cost, newest first, and
 * totals by the notes' tags (trip, race…). Options (YAML, all optional):
 *   year: 2026     only events that year
 *   tag: trip      only event notes with that tag
 *
 * Both redraw when the ledger or a note's frontmatter changes.
 */

import { LedgerModifier } from '../file-interface';
import type LedgerPlugin from '../main';
import { EVENT_KEY, EventNote, eventNote, eventTotals, linkTarget } from './events';
import { DEFAULT_CONFIG } from './model';
import { RegisterRow, tagRegister } from './register';
import { money } from './ui/dashboardView';
import { el, section } from './ui/dom';
import { App, debounce, MarkdownRenderChild, parseYaml, TFile } from 'obsidian';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (iso: string) => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]}`;
const rangeLabel = (e: EventNote) => {
  const last = new Date(Date.parse(`${e.to}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  return last === e.from ? `${dayLabel(e.from)} ${e.from.slice(0, 4)}` : `${dayLabel(e.from)} – ${dayLabel(last)} ${last.slice(0, 4)}`;
};

const options = (source: string): Record<string, unknown> => {
  try {
    const o = parseYaml(source) as unknown;
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Every event note in the vault (tagged `event`, with a scheduled date). */
export function eventNotes(app: App): EventNote[] {
  const out: EventNote[] = [];
  for (const f of app.vault.getMarkdownFiles()) {
    const e = eventNote(f.basename, app.metadataCache.getFileCache(f)?.frontmatter);
    if (e) out.push(e);
  }
  return out;
}

/** Whether a link target resolves to a note. */
export const noteExists = (app: App) => (name: string): boolean => !!app.metadataCache.getFirstLinkpathDest(name, '');

abstract class LedgerChild extends MarkdownRenderChild {
  constructor(el: HTMLElement, protected plugin: LedgerPlugin) {
    super(el);
  }

  private readonly redraw = debounce(() => this.paint(), 400, true);

  onload(): void {
    const sub = () => this.paint();
    this.plugin.registerTxCacheSubscription(sub);
    this.register(() => this.plugin.deregisterTxCacheSubscription(sub));
    this.registerEvent(this.plugin.app.metadataCache.on('changed', () => this.redraw()));
    this.paint();
  }

  protected edit(row: RegisterRow): void {
    const f = this.plugin.app.vault.getFileByPath(this.plugin.settings.ledgerFile);
    if (f) new LedgerModifier(this.plugin, f).openExpenseModal('modify', row.tx);
  }

  abstract paint(): void;
}

export class EventBlock extends LedgerChild {
  constructor(el: HTMLElement, plugin: LedgerPlugin, private readonly source: string, private readonly sourcePath: string) {
    super(el, plugin);
  }

  paint(): void {
    const root = this.containerEl;
    root.replaceChildren();
    root.className = 'lg-dash lg-event';
    const opt = String(options(this.source)['event'] ?? '');
    const name = linkTarget(opt) ?? (opt.trim() || this.plugin.app.vault.getAbstractFileByPath(this.sourcePath)?.name.replace(/\.md$/, '') || '');
    const txs = this.plugin.txCache?.transactions ?? [];
    const reg = tagRegister(txs, `%${EVENT_KEY}=[[${name}]]`, { from: '0000-01-01', to: '9999-12-31' }, DEFAULT_CONFIG.reviewTag)!;
    const s = section(root, 'Spending');
    const card = el(s, 'div', 'lg-card lg-list');
    if (!reg.rows.length) {
      // In a template for every task: say nothing in notes that aren't events.
      const file = this.plugin.app.vault.getFileByPath(this.sourcePath);
      if (!opt && !eventNote(name, file ? this.plugin.app.metadataCache.getFileCache(file)?.frontmatter : undefined)) { root.replaceChildren(); return; }
      el(card, 'div', 'lg-muted lg-small', `No transactions tagged "; ${EVENT_KEY}: [[${name}]]" yet.`);
      return;
    }
    const totals = el(card, 'div', 'lg-event-totals');
    for (const [cur, t] of Object.entries(reg.totals ?? {})) {
      const fmt = (v: number) => (cur === '$' ? money(v, true) : `${v.toFixed(2)} ${cur}`);
      const line = el(totals, 'div', 'lg-event-total');
      if (Math.abs(t.received) > 0.005) {
        el(line, 'span', 'lg-event-stat is-pos', `received ${fmt(t.received)}`);
        el(line, 'span', 'lg-event-stat is-spent', `spent ${fmt(t.spent)}`);
        el(line, 'span', 'lg-event-stat', `net ${fmt(t.received - t.spent)}`);
      } else el(line, 'span', 'lg-event-stat is-spent', `spent ${fmt(t.spent)}`);
    }
    el(totals, 'div', 'lg-muted lg-small', `${reg.rows.length} transaction${reg.rows.length > 1 ? 's' : ''}`);
    for (const r of [...reg.rows].reverse()) {
      const row = el(card, 'div', `lg-row lg-tx${r.unreviewed ? ' is-unreviewed' : ''}${r.other ? ' is-other' : ''}`);
      row.addEventListener('click', () => this.edit(r));
      el(row, 'span', 'lg-row-date', dayLabel(r.date));
      const main = el(row, 'span', 'lg-row-main');
      el(main, 'span', 'lg-tx-payee', r.payee);
      el(main, 'span', 'lg-tx-account', r.account);
      const fmt = (v: number) => (r.commodity === '$' ? money(v, true) : `${v.toFixed(2)} ${r.commodity}`);
      if (r.other) el(row, 'span', 'lg-row-amount lg-muted', fmt(r.amount));
      else {
        if (r.received) el(row, 'span', 'lg-row-amount is-pos', `+${fmt(r.received)}`);
        if (r.spent) el(row, 'span', 'lg-row-amount', fmt(r.spent));
      }
    }
  }
}

export class EventsBlock extends LedgerChild {
  constructor(el: HTMLElement, plugin: LedgerPlugin, private readonly source: string) {
    super(el, plugin);
  }

  paint(): void {
    const root = this.containerEl;
    root.replaceChildren();
    root.className = 'lg-dash lg-events';
    const o = options(this.source);
    const year = o['year'] !== undefined ? String(o['year']) : undefined;
    const tag = o['tag'] !== undefined ? String(o['tag']).replace(/^#/, '').toLowerCase() : undefined;
    const notes = eventNotes(this.plugin.app);
    const all = eventTotals(this.plugin.txCache?.transactions ?? [], notes, DEFAULT_CONFIG.reviewTag)
      .filter((e) => !year || (e.note?.from ?? e.first).startsWith(year))
      .filter((e) => !tag || e.note?.tags.includes(tag));
    const label = [tag && `#${tag}`, year].filter(Boolean).join(' · ');
    if (!all.length) {
      el(section(root, 'Events'), 'div', 'lg-card lg-muted lg-small', `No events with "; ${EVENT_KEY}: [[…]]" transactions${label ? ` (${label})` : ''}.`);
      return;
    }
    // Totals by the notes' own tags, the generic ones left out.
    const byTag = new Map<string, { spent: number; n: number }>();
    for (const e of all) {for (const t of e.note?.tags ?? []) {
      if (t === EVENT_KEY || t === 'task' || t === tag) continue;
      const x = byTag.get(t) ?? { spent: 0, n: 0 };
      x.spent += e.spent; x.n++;
      byTag.set(t, x);
    }}
    const spent = all.reduce((s, e) => s + e.spent, 0);
    const head = el(section(root, `Events${label ? ` · ${label}` : ''}`), 'div', 'lg-card');
    el(head, 'div', 'lg-event-stat is-spent', `${all.length} events · spent ${money(spent)}`);
    if (byTag.size) {
      const tags = el(head, 'div', 'lg-event-tags');
      for (const [t, x] of [...byTag].sort((a, b) => b[1].spent - a[1].spent).slice(0, 8)) el(tags, 'span', 'lg-event-tag', `#${t} ${money(x.spent)} · ${x.n}`);
    }
    const card = el(root, 'div', 'lg-card lg-list');
    for (const e of all) {
      const row = el(card, 'div', 'lg-row lg-tx');
      const f = this.plugin.app.metadataCache.getFirstLinkpathDest(e.name, '');
      row.addEventListener('click', () => { if (f instanceof TFile) void this.plugin.app.workspace.getLeaf(false).openFile(f); });
      el(row, 'span', 'lg-row-date', e.note ? dayLabel(e.note.from) : dayLabel(e.first));
      const main = el(row, 'span', 'lg-row-main');
      el(main, 'span', 'lg-tx-payee', e.note?.name.replace(/^\d{4}-\d{2}-\d{2}(T\d{4})? /, '') ?? e.name);
      el(main, 'span', 'lg-tx-account', [e.note ? rangeLabel(e.note) : 'no note', `${e.count} transaction${e.count > 1 ? 's' : ''}`, ...(e.note?.tags.filter((t) => t !== EVENT_KEY && t !== 'task').map((t) => `#${t}`) ?? [])].join(' · '));
      if (Math.abs(e.received) > 0.005) el(row, 'span', 'lg-row-amount is-pos', `+${money(e.received)}`);
      el(row, 'span', 'lg-row-amount', money(e.spent));
    }
  }
}
