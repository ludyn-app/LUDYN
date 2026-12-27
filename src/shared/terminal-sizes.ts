// What a terminal printed is kept as it came, and shown again to a window that opens it later. Windows' pseudoconsole
// moves the cursor by row and column, so what it printed is only right at the size the terminal had then: shown again
// at another size, lines in the history are written over. The sizes are kept beside the text, never in it, so nothing a
// program prints can pass for one.

/** From this character of the kept text on, the terminal was this big. */
export interface SizeFrom {
  at: number;
  columns: number;
  rows: number;
}

/** The sizes a terminal may have: smallest, largest, and the one it has when none is asked for. */
export const TERMINAL_SIZE = { columns: [20, 500, 120], rows: [5, 200, 30] } as const;

/** The nearest size a terminal may have. A window must show no other: the program would be printing for a different one. */
export function allowedSize(columns: number, rows: number): { columns: number; rows: number } {
  const within = (value: number, [least, most]: readonly [number, number, number]) => Math.min(most, Math.max(least, value));
  return { columns: within(columns, TERMINAL_SIZE.columns), rows: within(rows, TERMINAL_SIZE.rows) };
}

/**
 * For xterm: when a terminal gets narrower, the line the cursor is on is laid out again like the others. By default xterm cuts it
 * off, and a line half printed at that moment loses its end.
 */
export const KEEP_LINES = { reflowCursorLine: true } as const;

/**
 * For xterm: that Windows' pseudoconsole is behind it, by the system's version ("10.0.26200"). It draws the whole
 * screen again after a change of size; unless xterm knows, a terminal that gets taller has lines of its history drawn
 * over.
 */
export function behindPseudoconsole(systemVersion: string): { windowsPty?: { backend: 'conpty'; buildNumber: number } } {
  const build = /^\d+\.\d+\.(\d+)/.exec(systemVersion)?.[1];
  return build === undefined ? {} : { windowsPty: { backend: 'conpty', buildNumber: Number(build) } };
}

/** How many changes of size are kept: each makes the window lay the whole history out again. */
export const MOST_SIZES = 50;

/** The sizes with one more, from the text's end on. One with nothing printed since the last takes its place. */
export function withSize(sizes: readonly SizeFrom[], length: number, columns: number, rows: number): SizeFrom[] {
  return [...sizes.filter((size) => size.at < length), { at: length, columns, rows }].slice(-MOST_SIZES);
}

/** The last `limit` characters or so of the text, from a line's start, with the sizes moved along. */
export function keepLast(kept: string, sizes: readonly SizeFrom[], limit: number): { kept: string; sizes: SizeFrom[] } {
  const line = kept.indexOf('\n', kept.length - limit);
  const cut = line === -1 ? Math.max(0, kept.length - limit) : line + 1;
  const before = sizes.filter((size) => size.at <= cut).at(-1);
  return { kept: kept.slice(cut), sizes: [...(before ? [{ ...before, at: 0 }] : []), ...sizes.filter((size) => size.at > cut).map((size) => ({ ...size, at: size.at - cut }))] };
}

export interface Printed {
  size: { columns: number; rows: number } | null;
  data: string;
}

/** The text in pieces, each with the size it was printed at; what comes before the first size known is shown at that one. */
export function printedPieces(kept: string, sizes: readonly SizeFrom[]): Printed[] {
  if (sizes.length === 0) return [{ size: null, data: kept }];
  return sizes.map(({ columns, rows }, index) => ({ size: { columns, rows }, data: kept.slice(index === 0 ? 0 : sizes[index]!.at, sizes[index + 1]?.at ?? kept.length) }));
}

/** Sizes read from a file, or none: they only count for the very text they were kept with. */
export function readSizes(json: string, length: number): SizeFrom[] {
  try {
    const read = JSON.parse(json) as { length?: unknown; sizes?: unknown };
    if (read.length !== length || !Array.isArray(read.sizes)) return [];
    const whole = (value: unknown, least: number, most: number): value is number => Number.isInteger(value) && (value as number) >= least && (value as number) <= most;
    const sizes = (read.sizes as SizeFrom[]).slice(-MOST_SIZES);
    let last = -1;
    for (const size of sizes) {
      if (!whole(size?.at, 0, length) || size.at <= last || !whole(size.columns, 2, 1000) || !whole(size.rows, 1, 1000)) return [];
      last = size.at;
    }
    return sizes.map(({ at, columns, rows }) => ({ at, columns, rows }));
  } catch {
    return [];
  }
}
