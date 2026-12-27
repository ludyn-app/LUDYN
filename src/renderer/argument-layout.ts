import type { RoundTable, RoundTablePoint } from '../shared/round-table.ts';

// The argument map of a round table: what was proposed on the left, and on the right what argues against it and the
// answers to that, one under the other. Lines: dashed against, solid answers.

export const BLOCK_HEIGHT = 60;
const STEP = 76;
/** The steps whose points argue against what they are about; the others answer or speak for it. */
const AGAINST = new Set([2, 6, 7]);

export interface ArgumentPlace {
  point: RoundTablePoint;
  column: 0 | 1;
  y: number;
}

export function argumentLayout(table: Pick<RoundTable, 'points' | 'turns'>): { places: ArgumentPlace[]; lines: Array<{ id: string; path: string; against: boolean }>; height: number } {
  const places: ArgumentPlace[] = [];
  const lines: Array<{ id: string; path: string; against: boolean }> = [];
  const known = new Set(table.points.map((point) => point.id));
  const round = new Map(table.turns.map((turn) => [turn.id, turn.round]));
  let y = 0;
  const walk = (parent: ArgumentPlace) => {
    for (const point of table.points.filter((one) => one.about === parent.point.id)) {
      const place: ArgumentPlace = { point, column: 1, y };
      places.push(place);
      y += STEP;
      const half = BLOCK_HEIGHT / 2;
      // Across from the left column; along the right column's edge from one above it.
      const path = parent.column === 0 ? `M44 ${parent.y + half} C50 ${parent.y + half} 50 ${place.y + half} 56 ${place.y + half}` : `M56 ${parent.y + half} C50 ${parent.y + half} 50 ${place.y + half} 56 ${place.y + half}`;
      lines.push({ id: point.id, path, against: AGAINST.has(round.get(point.turnId) ?? 0) });
      walk(place);
    }
  };
  for (const point of table.points.filter((one) => one.about === null || !known.has(one.about))) {
    const place: ArgumentPlace = { point, column: 0, y };
    places.push(place);
    const before = y;
    walk(place);
    if (y === before) y += STEP;
  }
  return { places, lines, height: y };
}
