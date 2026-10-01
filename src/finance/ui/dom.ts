/**
 * Tiny DOM helpers for the finance dashboard (no Obsidian HTMLElement
 * extensions, so views can be previewed in a plain browser page).
 */

export function el<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement | null, tag: K, cls?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

const SVG = 'http://www.w3.org/2000/svg';

export function svg(parent: HTMLElement, w: number, h: number, cls?: string): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', `0 0 ${w} ${h}`);
  s.setAttribute('preserveAspectRatio', 'none');
  if (cls) s.setAttribute('class', cls);
  parent.appendChild(s);
  return s;
}

export function shape(parent: SVGElement, tag: string, attrs: Record<string, string | number>): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent.appendChild(e);
  return e;
}

/** Progress ring: value 0–100. Colour comes from CSS (currentColor). */
export function ring(parent: HTMLElement, value: number, size = 132, stroke = 12, cls = 'lg-ring'): HTMLElement {
  const wrap = el(parent, 'div', cls);
  const s = svg(wrap, size, size);
  s.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  shape(s, 'circle', { cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': stroke, class: 'lg-ring-track' });
  shape(s, 'circle', {
    cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': stroke, class: 'lg-ring-value',
    'stroke-linecap': 'round', 'stroke-dasharray': `${(Math.max(0, Math.min(100, value)) / 100) * c} ${c}`,
    transform: `rotate(-90 ${size / 2} ${size / 2})`,
  });
  return wrap;
}

/** Sparkline over the last N values, with an optional normal band. */
export function spark(parent: HTMLElement, values: (number | null)[], band?: [number, number]): void {
  const pts = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] !== null);
  if (pts.length < 2) return;
  const W = 100;
  const H = 28;
  const ys = pts.map((p) => p[1]).concat(band ?? []);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const span = hi - lo || 1;
  const x = (i: number) => (i / (values.length - 1)) * (W - 4) + 2;
  const y = (v: number) => H - 3 - ((v - lo) / span) * (H - 6);
  const s = svg(parent, W, H, 'lg-spark');
  if (band) shape(s, 'rect', { x: 0, y: y(band[1]), width: W, height: Math.max(1, y(band[0]) - y(band[1])), class: 'lg-spark-band' });
  shape(s, 'polyline', { points: pts.map((p) => `${x(p[0])},${y(p[1])}`).join(' '), class: 'lg-spark-line', fill: 'none', 'vector-effect': 'non-scaling-stroke' });
  const last = pts[pts.length - 1];
  shape(s, 'circle', { cx: x(last[0]), cy: y(last[1]), r: 2.4, class: 'lg-spark-dot' });
}

export function button(parent: HTMLElement, text: string, onClick: () => void, variant: 'primary' | 'ghost' | 'plain' = 'plain'): HTMLButtonElement {
  const b = el(parent, 'button', `lg-btn lg-btn-${variant}`, text);
  b.type = 'button';
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return b;
}

/** iOS-style segmented control. */
export function segmented<T extends string>(parent: HTMLElement, options: [T, string][], value: T, onChange: (v: T) => void): HTMLElement {
  const wrap = el(parent, 'div', 'lg-seg');
  const buttons: HTMLButtonElement[] = [];
  for (const [v, label] of options) {
    const b = el(wrap, 'button', `lg-seg-opt${v === value ? ' is-active' : ''}`, label);
    b.type = 'button';
    b.addEventListener('click', (e) => {
      e.preventDefault();
      buttons.forEach((x) => x.classList.remove('is-active'));
      b.classList.add('is-active');
      onChange(v);
    });
    buttons.push(b);
  }
  return wrap;
}

/** Labelled number input with an optional unit; empty → undefined. */
export function numberField(parent: HTMLElement, label: string, value: number | undefined, unit: string, onChange: (v: number | undefined) => void, hint?: string): HTMLInputElement {
  const f = el(parent, 'label', 'lg-field');
  el(f, 'span', 'lg-field-label', label);
  const box = el(f, 'span', 'lg-field-box');
  const input = el(box, 'input', 'lg-field-input');
  input.type = 'number';
  input.inputMode = 'decimal';
  input.step = 'any';
  if (value !== undefined) input.value = String(value);
  if (unit) el(box, 'span', 'lg-field-unit', unit);
  if (hint) el(f, 'span', 'lg-field-hint', hint);
  input.addEventListener('input', () => {
    const n = Number(input.value.replace(',', '.'));
    onChange(input.value.trim() === '' || !Number.isFinite(n) ? undefined : n);
  });
  return input;
}

/** − n + stepper for counting things (gels, bottles). */
export function stepper(parent: HTMLElement, label: string, sub: string, value: number, onChange: (v: number) => void): HTMLElement {
  const row = el(parent, 'div', 'lg-stepper');
  const text = el(row, 'div', 'lg-stepper-text');
  el(text, 'div', 'lg-stepper-label', label);
  if (sub) el(text, 'div', 'lg-stepper-sub', sub);
  const ctl = el(row, 'div', 'lg-stepper-ctl');
  let n = value;
  const out = el(ctl, 'span', 'lg-stepper-value', String(n));
  const set = (v: number) => {
    n = Math.max(0, v);
    out.textContent = String(n);
    row.classList.toggle('is-zero', n === 0);
    onChange(n);
  };
  const minus = button(ctl, '−', () => set(n - 1), 'ghost');
  ctl.insertBefore(minus, out);
  button(ctl, '+', () => set(n + 1), 'ghost');
  row.classList.toggle('is-zero', n === 0);
  return row;
}

export function section(parent: HTMLElement, title: string, action?: [string, () => void]): HTMLElement {
  const s = el(parent, 'section', 'lg-section');
  const head = el(s, 'div', 'lg-section-head');
  el(head, 'div', 'lg-section-title', title);
  if (action) button(head, action[0], action[1], 'ghost').classList.add('lg-section-action');
  return s;
}

export function clockMin(m: number): string {
  const r = Math.round(m);
  return r >= 60 ? `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}` : `${r}'`;
}

export function hours(m: number): string {
  return `${(m / 60).toFixed(m >= 600 ? 0 : 1)} h`;
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDate(iso: string, withDay = true): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00`);
  return `${withDay ? `${DAY[d.getDay()]} ` : ''}${d.getDate()} ${MON[d.getMonth()]}`;
}
export function dayLetter(iso: string): string {
  return DAY[new Date(`${iso}T12:00:00`).getDay()].slice(0, 1);
}
