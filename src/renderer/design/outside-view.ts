// What the doc page shows of a chapter changed outside LUDYN or with a git conflict. Pure functions, so the
// window and the unit tests read the same thing.

import type { DiffLine } from './redraft-view.ts';

/** The middle column's width from which the two sides of a conflict stand side by side. */
export const SIDES_FROM = 620;

/**
 * The outside diff without the chapter's own front matter when it did not change (the doc page never shows those
 * lines); a front matter that did change stays, since then it is part of what changed.
 */
export function bodyOfDiff(diff: DiffLine[]): DiffLine[] {
  if (diff[0]?.op !== 'same' || diff[0].line.replace(/^\uFEFF/, '') !== '---') return diff;
  for (let index = 1; index < diff.length; index += 1) {
    if (diff[index]!.op !== 'same') return diff;
    if (diff[index]!.line === '---') return diff.slice(index + 1);
  }
  return diff;
}

/** The file on disk as the outside diff gives it (LUDYN's lines that stayed and the disk's own), LF. */
export function diskTextOf(diff: DiffLine[]): string {
  return diff
    .filter((line) => line.op !== 'del')
    .map((line) => line.line)
    .join('\n');
}

/**
 * Which lines of `a` are not in a longest common run with `b` (0-based): the lines that differ between the two sides
 * of a conflict (marked with a bar and a gold fill). Compared line by line, the same as the redraft's diff.
 */
export function differingLines(a: string[], b: string[]): Set<number> {
  const n = a.length;
  const m = b.length;
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  }
  const out = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) out.add(i++);
    else j += 1;
  }
  while (i < n) out.add(i++);
  return out;
}

/** A text's front matter lines and the rest (LF, no BOM); no front matter when the block is not closed. */
function split(text: string): { front: string[]; rest: string[] } {
  const lines = text.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '').split('\n');
  const close = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  return close > 0 ? { front: lines.slice(0, close + 1), rest: lines.slice(close + 1) } : { front: [], rest: lines };
}

/**
 * The two sides' lines as the page shows them: without the front matter, as the doc page shows a chapter, unless the
 * two front matters differ (a conflict in the first lines): then they are part of what to compare, and stay.
 */
export function shownSides(ours: string, theirs: string): { ours: string[]; theirs: string[] } {
  const a = split(ours);
  const b = split(theirs);
  if (a.front.join('\n') !== b.front.join('\n')) return { ours: [...a.front, ...a.rest], theirs: [...b.front, ...b.rest] };
  return { ours: a.rest, theirs: b.rest };
}
