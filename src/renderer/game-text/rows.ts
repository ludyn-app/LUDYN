// The long list's arithmetic, apart from the screen so it can be tested: rows of one fixed height, only those in sight
// and a few around them drawn, read from core a page at a time.

export const ROW_HEIGHT = 60;
/** Rows drawn above and below what is in sight. */
export const ROWS_AROUND = 10;
/** Core's page (routes.ts LINES_PER_PAGE). */
export const PAGE_ROWS = 200;

export interface Range {
  from: number;
  /** Not included. */
  to: number;
}

export function rowsInSight(scrollTop: number, height: number, total: number): Range {
  const first = Math.floor(Math.max(0, scrollTop) / ROW_HEIGHT);
  const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, height)) / ROW_HEIGHT);
  const to = Math.min(total, last + ROWS_AROUND);
  return { from: Math.max(0, Math.min(first - ROWS_AROUND, to)), to };
}

export function pagesOf({ from, to }: Range): number[] {
  if (to <= from) return [];
  const first = Math.floor(from / PAGE_ROWS);
  return Array.from({ length: Math.floor((to - 1) / PAGE_ROWS) - first + 1 }, (_, n) => first + n);
}

/** Where to scroll so this row is whole in sight; the same place when it already is. */
export function scrollTo(index: number, scrollTop: number, height: number): number {
  const top = index * ROW_HEIGHT;
  if (top < scrollTop) return top;
  return top + ROW_HEIGHT > scrollTop + height ? top + ROW_HEIGHT - height : scrollTop;
}

/** The two texts cut into the same beginning, the part that differs, and the same end. */
export function differing(before: string, after: string): { start: string; before: string; after: string; end: string } {
  const a = [...before];
  const b = [...after];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return { start: a.slice(0, start).join(''), before: a.slice(start, a.length - end).join(''), after: b.slice(start, b.length - end).join(''), end: end === 0 ? '' : a.slice(-end).join('') };
}
