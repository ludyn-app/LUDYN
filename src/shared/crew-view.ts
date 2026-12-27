// Which members are on screen together and how much space each gets. In short:
//
// - The user says WHO is on screen (a switch on each lineup entry). LUDYN decides WHERE:
//   members are laid out in rows, in lineup order, so there is one order to learn and it is
//   the one the user already arranged.
// - The user can change how much space each gets: the height of each row, and the width of
//   each member within its row.
//
// Pure data and pure functions, shared by core (checking, storing) and the renderer.

export interface CrewView {
  /** Members on screen. Their order on screen follows the lineup, not this list. */
  shownMemberIds: string[];
  /** Fraction of the height each row gets; adds up to 1. */
  rowShares: number[];
  /** For each row, the fraction of the width each member gets; each row adds up to 1. */
  cellShares: number[][];
  /** Set while one member temporarily fills the whole area. */
  soloMemberId: string | null;
}

/**
 * The smallest a member's cell may be, in pixels, measured in the real window with the default terminal font
 * (scripts/measure-cell.mjs). Width: the fullest header still fits in two rows, in both interface languages; the
 * terminal then has 49 columns. Height: a two-row header (91) and the open message box (100.5) leave the terminal at
 * least as much as they take themselves, which is 10 lines (200), plus 20 of edges. Since the crew frame the panes
 * share one message box under them, so a cell holds the header (91), the terminal's 10 lines (200) and the edges (20):
 * 311, rounded up to 312.
 */
export const MIN_CELL_WIDTH = 380;
export const MIN_CELL_HEIGHT = 312;
/** More than three side by side leaves each too narrow on common screens. */
export const MAX_PER_ROW = 3;
/** Three rows of three. Beyond that nothing can be read, on any screen. */
export const MAX_SHOWN = MAX_PER_ROW * 3;
const SMALLEST_SHARE = 0.12;

/** How many members go in each row for `count` members: rows as even as possible. */
export function rowSizes(count: number): number[] {
  if (count <= 0) return [];
  const rows = Math.ceil(count / MAX_PER_ROW);
  const base = Math.floor(count / rows);
  const larger = count % rows;
  return Array.from({ length: rows }, (_, row) => base + (row < larger ? 1 : 0));
}

const even = (parts: number) => Array.from({ length: parts }, () => 1 / parts);

/** A view of these members with the space divided evenly. */
export function evenView(shownMemberIds: readonly string[]): CrewView {
  const sizes = rowSizes(shownMemberIds.length);
  return { shownMemberIds: [...shownMemberIds], rowShares: even(sizes.length), cellShares: sizes.map(even), soloMemberId: null };
}

/** The shown members in lineup order, split into rows. */
export function rowsOf(view: CrewView, lineupIds: readonly string[]): string[][] {
  const shown = lineupIds.filter((id) => view.shownMemberIds.includes(id));
  const rows: string[][] = [];
  let next = 0;
  for (const size of view.cellShares.map((cells) => cells.length)) {
    rows.push(shown.slice(next, next + size));
    next += size;
  }
  return rows;
}

/** The smallest area in which every member still has a usable terminal. */
export function neededSize(view: CrewView): { width: number; height: number } {
  const widest = Math.max(1, ...view.cellShares.map((cells) => cells.length));
  return { width: widest * MIN_CELL_WIDTH, height: Math.max(1, view.rowShares.length) * MIN_CELL_HEIGHT };
}

/**
 * Puts a member on screen or takes it off. Because the number of members changes, the space
 * is divided evenly again. Returns null when the limit would be exceeded or nobody would be left.
 */
export function toggled(view: CrewView, memberId: string): CrewView | null {
  const shown = view.shownMemberIds.includes(memberId)
    ? view.shownMemberIds.filter((id) => id !== memberId)
    : [...view.shownMemberIds, memberId];
  if (shown.length === 0 || shown.length > MAX_SHOWN) return null;
  return evenView(shown);
}

/** Moves the boundary after `index` in a list of shares so that the part before it ends at `position` (0–1 of the whole). */
function moveBoundary(shares: readonly number[], index: number, position: number): number[] {
  const before = shares.slice(0, index).reduce((sum, share) => sum + share, 0);
  const pair = shares[index]! + shares[index + 1]!;
  const first = Math.min(pair - SMALLEST_SHARE, Math.max(SMALLEST_SHARE, position - before));
  const next = [...shares];
  next[index] = first;
  next[index + 1] = pair - first;
  return next;
}

/** Drags the boundary below row `row` to `position` (fraction of the area's height). */
export function withRowBoundary(view: CrewView, row: number, position: number): CrewView {
  if (row < 0 || row >= view.rowShares.length - 1) return view;
  return { ...view, rowShares: moveBoundary(view.rowShares, row, position) };
}

/** Drags the boundary to the right of cell `cell` in row `row` to `position` (fraction of the width). */
export function withCellBoundary(view: CrewView, row: number, cell: number, position: number): CrewView {
  const cells = view.cellShares[row];
  if (!cells || cell < 0 || cell >= cells.length - 1) return view;
  return { ...view, cellShares: view.cellShares.map((shares, index) => (index === row ? moveBoundary(shares, cell, position) : shares)) };
}

/** Returns a description of what is wrong, or null when `input` can be stored for these members. */
export function checkView(input: unknown, projectMemberIds: readonly string[]): string | null {
  const view = input as Partial<CrewView> | null;
  if (typeof view !== 'object' || view === null) return 'the view must be an object';
  const { shownMemberIds, rowShares, cellShares } = view;
  if (!Array.isArray(shownMemberIds) || shownMemberIds.length === 0 || shownMemberIds.length > MAX_SHOWN) {
    return `shownMemberIds must list 1 to ${MAX_SHOWN} members`;
  }
  if (new Set(shownMemberIds).size !== shownMemberIds.length) return 'a member can be shown once only';
  if (shownMemberIds.some((id) => typeof id !== 'string' || !projectMemberIds.includes(id))) {
    return 'every shown member must belong to this project';
  }
  const sizes = rowSizes(shownMemberIds.length);
  const sharesOk = (shares: unknown, parts: number) =>
    Array.isArray(shares) &&
    shares.length === parts &&
    shares.every((share) => typeof share === 'number' && share >= SMALLEST_SHARE - 1e-6) &&
    Math.abs(shares.reduce((sum: number, share: number) => sum + share, 0) - 1) < 1e-3;
  if (!sharesOk(rowShares, sizes.length)) return 'rowShares must give each row a share, adding up to 1';
  if (!Array.isArray(cellShares) || cellShares.length !== sizes.length || !sizes.every((size, row) => sharesOk(cellShares[row], size))) {
    return 'cellShares must give each member of each row a share, adding up to 1';
  }
  const solo = view.soloMemberId ?? null;
  if (solo !== null && !shownMemberIds.includes(solo)) return 'soloMemberId must be one of the shown members';
  return null;
}
