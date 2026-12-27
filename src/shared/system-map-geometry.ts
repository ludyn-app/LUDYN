// Sizes and free spots on a system map, without the layout library, so core can place a
// member's new node without loading dagre.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const GAP = 24;
export const NODE_HEIGHT = 46;
/** How wide a node is drawn: by its label, between 96 and 240. */
export const nodeWidth = (label: string) => Math.min(240, Math.max(96, 22 + [...label].reduce((sum, character) => sum + (/[　-鿿＀-￯]/.test(character) ? 14 : 8), 0)));

export const overlaps = (a: Box, b: Box, margin: number) => a.x < b.x + b.width + margin && b.x < a.x + a.width + margin && a.y < b.y + b.height + margin && b.y < a.y + a.height + margin;

/** A free spot next to a neighbour, for a node a member added (placed beside it, arranged later). */
export function spotBeside(neighbour: Box | null, others: Box[], label: string): { x: number; y: number } {
  const width = nodeWidth(label);
  const start = neighbour ? { x: neighbour.x + neighbour.width + 60, y: neighbour.y } : { x: others.length ? Math.max(...others.map((box) => box.x + box.width)) + 60 : 0, y: 0 };
  for (let ring = 0; ring < 60; ring++) {
    for (const [sx, sy] of [[0, 0], [0, 1], [0, -1], [1, 0], [1, 1], [1, -1]] as const) {
      const box = { x: start.x + sx * (width + 40) * Math.ceil(ring / 3), y: start.y + sy * (NODE_HEIGHT + 30) * (ring % 3 + (ring ? 1 : 0)), width, height: NODE_HEIGHT };
      if (!others.some((other) => overlaps(box, other, GAP))) return { x: Math.round(box.x), y: Math.round(box.y) };
    }
  }
  return { x: Math.round(start.x), y: Math.round(start.y + (NODE_HEIGHT + 30) * others.length) };
}
