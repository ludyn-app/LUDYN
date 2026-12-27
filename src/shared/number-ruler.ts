import type { SimGoal, SimSummary } from './simulation.ts';

// The ruler of one number: the goal's band, what it was before, what it is now and what was really played, one row
// each, named on the left with its number written on the right. Told apart by place, words and shape (band, dashed bar,
// solid bar, round dot); colour only helps. This file works out the marks; the window draws them in React, and the
// picture of a turn-in from svgText().

export type Tone = 'band' | 'goal' | 'before' | 'now' | 'actual' | 'text' | 'muted' | 'grid';
export type Mark =
  | { is: 'rect'; x: number; y: number; width: number; height: number; tone: Tone; hollow?: boolean }
  | { is: 'line'; x1: number; y1: number; x2: number; y2: number; tone: Tone; width: number; dashed?: boolean }
  | { is: 'dot'; x: number; y: number; r: number; tone: Tone }
  | { is: 'text'; x: number; y: number; text: string; tone: Tone; size: number; anchor: 'start' | 'middle' | 'end'; bold?: boolean };

export type Spread = Pick<SimSummary, 'median' | 'p10' | 'p90' | 'varies'>;
export type RulerRow =
  | { kind: 'goal'; label: string; text: string; goal: Pick<SimGoal, 'value' | 'low' | 'high'> }
  | { kind: 'before' | 'now'; label: string; text: string; result: Spread }
  /** Oldest first; the last is the one that counts and is drawn biggest. */
  | { kind: 'actual'; label: string; text: string; values: number[] };

const ROW = 34;
const TOP = 26;
const LABEL = 72;
const VALUE = 118;

/** Round steps of 1, 2 or 5, about `count` of them. */
export function ticks(from: number, to: number, count: number): number[] {
  const rough = (to - from) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? 10 * power;
  const out: number[] = [];
  for (let n = Math.ceil(from / step - 1e-9); n * step <= to + step * 1e-9; n += 1) out.push(Number((n * step).toPrecision(9)));
  return out;
}

export function ruler(rows: RulerRow[], unit: string, width: number): { marks: Mark[]; width: number; height: number } {
  const values = rows.flatMap((row) => (row.kind === 'goal' ? [row.goal.value, row.goal.low, row.goal.high] : row.kind === 'actual' ? row.values : row.result.varies ? [row.result.median, row.result.p10, row.result.p90] : [row.result.median])).filter((value): value is number => value !== null);
  let [from, to] = [Math.min(...values), Math.max(...values)];
  const room = to > from ? (to - from) * 0.1 : Math.abs(from) * 0.2 || 1;
  [from, to] = [from - room, to + room];
  const left = LABEL + 8;
  const right = Math.max(left + 60, width - VALUE - 12);
  const x = (value: number) => left + ((value - from) / (to - from)) * (right - left);
  const height = TOP + rows.length * ROW + 4;
  const marks: Mark[] = [];
  const goal = rows.find((row) => row.kind === 'goal')?.goal;
  if (goal && (goal.low !== null || goal.high !== null)) {
    const [a, b] = [goal.low === null ? left : x(goal.low), goal.high === null ? right : x(goal.high)];
    marks.push({ is: 'rect', x: a, y: TOP - 2, width: b - a, height: rows.length * ROW + 2, tone: 'band' });
  }
  for (const tick of ticks(from, to, Math.max(2, Math.min(6, Math.floor((right - left) / 56))))) {
    marks.push({ is: 'line', x1: x(tick), y1: TOP - 6, x2: x(tick), y2: TOP - 2, tone: 'muted', width: 1 });
    marks.push({ is: 'text', x: x(tick), y: TOP - 10, text: tick.toLocaleString('en-US', { maximumFractionDigits: 6 }), tone: 'muted', size: 12, anchor: 'middle' });
  }
  marks.push({ is: 'text', x: width, y: TOP - 10, text: unit, tone: 'muted', size: 12, anchor: 'end' });
  marks.push({ is: 'line', x1: left, y1: TOP - 2, x2: right, y2: TOP - 2, tone: 'grid', width: 1 });
  if (goal) {
    for (const edge of [goal.low, goal.high]) if (edge !== null) marks.push({ is: 'line', x1: x(edge), y1: TOP - 2, x2: x(edge), y2: TOP + rows.length * ROW, tone: 'goal', width: 1 });
    marks.push({ is: 'line', x1: x(goal.value), y1: TOP + 4, x2: x(goal.value), y2: TOP + ROW - 4, tone: 'goal', width: 3 });
  }
  rows.forEach((row, index) => {
    const middle = TOP + index * ROW + ROW / 2;
    marks.push({ is: 'text', x: 0, y: middle + 5, text: row.label, tone: 'text', size: 14, anchor: 'start', bold: row.kind === 'now' });
    marks.push({ is: 'text', x: width, y: middle + 5, text: row.text, tone: 'text', size: 14, anchor: 'end', bold: row.kind === 'now' });
    if (row.kind === 'before' || row.kind === 'now') {
      const { median, p10, p90, varies } = row.result;
      const now = row.kind === 'now';
      const half = now ? 7 : 5;
      if (varies && p90 > p10) marks.push({ is: 'rect', x: x(p10), y: middle - half, width: x(p90) - x(p10), height: half * 2, tone: row.kind, hollow: !now });
      // A pale edge keeps the median visible on the solid bar.
      if (now) marks.push({ is: 'line', x1: x(median), y1: middle - 12, x2: x(median), y2: middle + 12, tone: 'band', width: 7 });
      marks.push({ is: 'line', x1: x(median), y1: middle - (now ? 12 : 8), x2: x(median), y2: middle + (now ? 12 : 8), tone: row.kind, width: 3 });
    }
    if (row.kind === 'actual') row.values.forEach((value, at) => marks.push({ is: 'dot', x: x(value), y: middle, r: at === row.values.length - 1 ? 7 : 4, tone: 'actual' }));
  });
  return { marks, width, height };
}

/** The same words of tokens.css, for a picture that has no style sheet. */
const COLOUR: Record<Tone, string> = { band: '#f7e4be', goal: '#0d0c0b', before: '#516a6a', now: '#183b3e', actual: '#0d0c0b', text: '#0d0c0b', muted: '#516a6a', grid: '#d7d8d0' };
const escape = (text: string) => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);
const n = (value: number) => String(Math.round(value * 100) / 100);

function markText(mark: Mark): string {
  const colour = COLOUR[mark.tone];
  switch (mark.is) {
    case 'rect':
      return `<rect x="${n(mark.x)}" y="${n(mark.y)}" width="${n(mark.width)}" height="${n(mark.height)}" ${mark.hollow ? `rx="3" fill="none" stroke="${colour}" stroke-width="2" stroke-dasharray="5 4"` : `rx="${mark.tone === 'band' ? 0 : 3}" fill="${colour}"`}/>`;
    case 'line':
      return `<line x1="${n(mark.x1)}" y1="${n(mark.y1)}" x2="${n(mark.x2)}" y2="${n(mark.y2)}" stroke="${colour}" stroke-width="${mark.width}"/>`;
    case 'dot':
      return `<circle cx="${n(mark.x)}" cy="${n(mark.y)}" r="${mark.r}" fill="${colour}"/>`;
    case 'text':
      return `<text x="${n(mark.x)}" y="${n(mark.y)}" font-size="${mark.size}" text-anchor="${mark.anchor}" fill="${colour}"${mark.bold ? ' font-weight="700"' : ''}>${escape(mark.text)}</text>`;
  }
}

export interface ChartPart {
  title: string;
  /** Plain lines under the ruler. */
  lines: string[];
  unit: string;
  rows: RulerRow[];
}

/** The picture for a turn-in: every part under the other, 600 units wide (drawn twice as big). */
export function chartSvg(heading: string, parts: ChartPart[], foot: string[]): { svg: string; width: number; height: number } {
  const [width, edge] = [600, 24];
  const line = (y: number, text: string, size: number, tone: Tone, bold = false) => markText({ is: 'text', x: edge, y, text, size, tone, anchor: 'start', bold });
  const body: string[] = [line(38, heading, 20, 'text', true)];
  let y = 62;
  for (const part of parts) {
    body.push(line(y + 10, part.title, 15, 'text', true));
    const drawn = ruler(part.rows, part.unit, width - edge * 2);
    body.push(`<g transform="translate(${edge} ${y + 22})">${drawn.marks.map(markText).join('')}</g>`);
    y += 22 + drawn.height + 6;
    for (const text of part.lines) body.push(line((y += 18) - 4, text, 13, 'muted'));
    y += 20;
  }
  for (const text of foot) body.push(line((y += 18) - 4, text, 12, 'muted'));
  const height = Math.ceil(y + 16);
  return { width, height, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width * 2}" height="${height * 2}" viewBox="0 0 ${width} ${height}" font-family="'Microsoft JhengHei UI','Microsoft JhengHei','Segoe UI',sans-serif"><rect width="${width}" height="${height}" fill="#fbf6ec"/>${body.join('')}</svg>` };
}
