/**
 * Which dashboard cards are visible: btop-style number keys, presets and a
 * menu. Stored in ~/.config/finance/cli.json — the Obsidian dashboard keeps
 * its own choice in the plugin settings, which the terminal never writes.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { CardId, CARDS, PRESETS } from '../src/finance/cards';

export type { CardId } from '../src/finance/cards';
export { CARDS, PRESETS } from '../src/finance/cards';

const SUPER: Record<string, string> = { '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '0': '⁰' };

/** "BUDGETS" → "³BUDGETS": the key that toggles a card, btop-style. */
export function badge(title: string): string {
  const card = CARDS.find((c) => c.title && (title === c.title));
  return card?.key ? `${SUPER[card.key]}${title}` : title;
}

const FILE = join(homedir(), '.config/finance/cli.json');

export class Visibility {
  visible: Set<CardId>;

  constructor(initial?: string) {
    const fromPreset = initial ? PRESETS.find((p) => p.id === initial) : undefined;
    if (fromPreset) {
      this.visible = new Set(fromPreset.cards);
      return;
    }
    let saved: CardId[] | undefined;
    try {
      if (existsSync(FILE)) saved = JSON.parse(readFileSync(FILE, 'utf8')).visible;
    } catch { /* fall back to all */ }
    this.visible = new Set(saved && saved.length ? saved.filter((id) => CARDS.some((c) => c.id === id)) : PRESETS[0].cards);
  }

  has(id: CardId): boolean {
    return this.visible.has(id);
  }

  toggle(id: CardId): void {
    if (this.visible.has(id)) this.visible.delete(id); else this.visible.add(id);
    if (!this.visible.size) this.visible.add('hero');
    this.save();
  }

  apply(presetId: string): void {
    const p = PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    this.visible = new Set(p.cards);
    this.save();
  }

  preset(): string | undefined {
    return PRESETS.find((p) => p.cards.length === this.visible.size && p.cards.every((c) => this.visible.has(c)))?.id;
  }

  cycle(): string {
    const i = PRESETS.findIndex((p) => p.id === this.preset());
    const next = PRESETS[(i + 1) % PRESETS.length];
    this.apply(next.id);
    return next.label;
  }

  byKey(key: string): CardId | undefined {
    return CARDS.find((c) => c.key === key)?.id;
  }

  /** Toggle every card on a key together (budgets and goals share 3): hide them all if any shows. */
  toggleKey(key: string): void {
    const ids = CARDS.filter((c) => c.key === key).map((c) => c.id);
    if (!ids.length) return;
    const show = !ids.some((id) => this.visible.has(id));
    for (const id of ids) if (show) this.visible.add(id); else this.visible.delete(id);
    if (!this.visible.size) this.visible.add('hero');
    this.save();
  }

  private save(): void {
    try {
      mkdirSync(dirname(FILE), { recursive: true });
      writeFileSync(FILE, JSON.stringify({ visible: [...this.visible] }, null, 2));
    } catch { /* read-only home: keep it in memory */ }
  }
}
