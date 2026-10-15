/** Terminal primitives (shared shape with the training CLI): colour, visible width, truncation, boxes, bars, sparklines. */

import { badge } from './cards';

export type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export const C = {
  income: hex('#30d158'), spent: hex('#ff9f0a'), bad: hex('#ff453a'), accent: hex('#a68af9'),
  c1: hex('#3da9ff'), c2: hex('#bf5af2'), crypto: hex('#ffd60a'), c3: hex('#2ee59d'), c4: hex('#ff7a1a'), c5: hex('#ff6482'),
  text: hex('#e6e6e6'), muted: hex('#9a9a9a'), faint: hex('#5c5c5c'),
} satisfies Record<string, RGB>;
export const PALETTE: RGB[] = [C.c1, C.c2, C.crypto, C.c3, C.c4, C.c5];

let COLOR = true;
export function setColor(on: boolean): void {
  COLOR = on;
}

export const fg = (c: RGB, s: string) => (COLOR ? `\x1b[38;2;${c[0]};${c[1]};${c[2]}m${s}\x1b[39m` : s);
export const bold = (s: string) => (COLOR ? `\x1b[1m${s}\x1b[22m` : s);
export const inverse = (s: string) => (COLOR ? `\x1b[7m${s}\x1b[27m` : s);
export const dim = (s: string) => fg(C.muted, s);
export const faint = (s: string) => fg(C.faint, s);

const ANSI = /\x1b\[[0-9;]*m/g;
export const vis = (s: string) => [...s.replace(ANSI, '')].length;
export const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - vis(s)));
export const padStart = (s: string, n: number) => ' '.repeat(Math.max(0, n - vis(s))) + s;

/** Truncate to n visible columns, keeping colour codes intact. */
export function cut(s: string, n: number): string {
  if (vis(s) <= n) return s;
  let out = '';
  let count = 0;
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    if (/^\x1b\[[0-9;]*m$/.test(part)) { out += part; continue; }
    for (const ch of part) {
      if (count >= n - 1) return `${out}…${COLOR ? '\x1b[0m' : ''}`;
      out += ch;
      count++;
    }
  }
  return out;
}

export const BLOCKS = '▁▂▃▄▅▆▇█';

export function sparkline(values: (number | null | undefined)[], color: RGB): string {
  const v = values.filter((x): x is number => typeof x === 'number');
  if (v.length < 2) return '';
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  return values.map((x, i) => {
    if (typeof x !== 'number') return faint('·');
    const ch = BLOCKS[Math.round(((x - lo) / (hi - lo || 1)) * (BLOCKS.length - 1))];
    return i === values.length - 1 ? fg(color, ch) : dim(ch);
  }).join('');
}

export function bar(fraction: number, width: number, color: RGB): string {
  const w = Math.max(1, width);
  const full = Math.round(Math.max(0, Math.min(1, fraction)) * w);
  return fg(color, '━'.repeat(full)) + faint('━'.repeat(w - full));
}

/** A rounded panel exactly `width` columns wide. */
export function box(title: string, lines: string[], width: number, right = ''): string[] {
  const inner = width - 4;
  title = title ? badge(title) : title;
  // A right label that doesn't fit would break the border; trim it.
  if (right && vis(right) > inner - (title ? vis(title) + 4 : 2)) right = cut(right, Math.max(1, inner - (title ? vis(title) + 4 : 2)));
  const used = 1 + (title ? vis(title) + 2 : 0) + (right ? vis(right) + 2 : 0);
  const fill = faint('─'.repeat(Math.max(0, inner + 1 - used)));
  const top = `${faint('╭─')}${title ? ` ${bold(title)} ` : ''}${fill}${right ? ` ${right} ` : ''}${faint('─╮')}`;
  return [
    top,
    ...lines.map((l) => `${faint('│')} ${pad(cut(l, inner), inner)} ${faint('│')}`),
    faint(`╰${'─'.repeat(inner + 2)}╯`),
  ];
}

export const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateOf = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);
export const shortDate = (iso: string) => `${DAY[dateOf(iso).getDay()]} ${dateOf(iso).getDate()} ${MON[dateOf(iso).getMonth()]}`;
export const dayMonth = (iso: string) => `${dateOf(iso).getDate()} ${MON[dateOf(iso).getMonth()]}`;

/** The first n visible columns, exactly (no ellipsis), colour codes intact. */
export function take(s: string, n: number): string {
  let out = '';
  let count = 0;
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    if (/^\x1b\[[0-9;]*m$/.test(part)) { out += part; continue; }
    for (const ch of part) {
      if (count >= n) return out;
      out += ch;
      count++;
    }
  }
  return out + ' '.repeat(Math.max(0, n - count));
}

/** Everything after the first n visible columns, keeping colour state. */
export function drop(s: string, n: number): string {
  let out = '';
  let count = 0;
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    if (/^\x1b\[[0-9;]*m$/.test(part)) { out += part; continue; }
    for (const ch of part) {
      if (count >= n) out += ch;
      count++;
    }
  }
  return out;
}

const RESET = '\x1b[0m';
/** Put `over` on top of `base` starting at visible column `at`. */
export function splice(base: string, at: number, over: string): string {
  const w = vis(over);
  return `${take(base, at)}${COLOR ? RESET : ''}${over}${COLOR ? RESET : ''}${drop(pad(base, at + w), at + w)}`;
}
