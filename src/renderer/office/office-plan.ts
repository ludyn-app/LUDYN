// The office's room: how large it is, what stands where, which wall holds which board. Pure: no drawing here. Metres;
// the middle of the floor is 0, 0; x to the right along the back wall, z towards the one who looks.

export const SIZES = ['small', 'medium', 'large', 'huge'] as const;
export type Size = (typeof SIZES)[number];
/** The room and how many sit in it. */
export const ROOMS: Record<Size, { w: number; d: number; desks: number }> = {
  small: { w: 10, d: 8, desks: 4 },
  medium: { w: 12, d: 9, desks: 6 },
  large: { w: 14, d: 10, desks: 8 },
  huge: { w: 17, d: 12, desks: 12 },
};
export const MOST_DESKS = 12;

export const PLANS = ['rows', 'faces', 'ring'] as const;
export type Plan = (typeof PLANS)[number];

/** What the user can put in; desks come with the room's size. */
export const EXTRAS = ['plant', 'shelf', 'lamp', 'rug', 'sofa', 'table', 'meet', 'tea', 'cooler'] as const;
export type Kind = 'desk' | (typeof EXTRAS)[number];
/** No more than this many pieces besides the desks, so that the picture stays quick to draw. */
export const MOST_EXTRAS = 24;

export interface Piece {
  id: string;
  kind: Kind;
  x: number;
  z: number;
  /** Quarter turns; 0: a desk is sat at from the front, a sofa looks to the back wall. */
  turn: 0 | 1 | 2 | 3;
}

/** The floor a piece takes, unturned: its middle off the piece's own point, and half its width and depth. `flat`: walked over. */
const FOOT: Record<Kind, { z: number; w: number; d: number; flat?: boolean; tall?: boolean }> = {
  desk: { z: 0.3, w: 0.8, d: 0.7, tall: true },
  sofa: { z: 0, w: 1.1, d: 0.55 },
  table: { z: 0, w: 0.5, d: 0.3 },
  tea: { z: 0, w: 0.8, d: 0.3, tall: true },
  plant: { z: 0, w: 0.3, d: 0.3 },
  shelf: { z: 0, w: 0.7, d: 0.18, tall: true },
  lamp: { z: 0, w: 0.2, d: 0.2, tall: true },
  rug: { z: 0, w: 1.3, d: 0.9, flat: true },
  meet: { z: 0, w: 1.1, d: 0.95 },
  cooler: { z: 0, w: 0.2, d: 0.2, tall: true },
};
/** A point of a piece's own, turned with it: where it is in the room. */
export function spot(piece: Piece, x: number, z: number): { x: number; z: number } {
  const [sin, cos] = [[0, 1], [1, 0], [0, -1], [-1, 0]][piece.turn]! as [number, number];
  return { x: piece.x + x * cos + z * sin, z: piece.z - x * sin + z * cos };
}
export interface Rect {
  x: number;
  z: number;
  w: number;
  d: number;
}
export function footprint(piece: Piece): Rect {
  const foot = FOOT[piece.kind];
  const middle = spot(piece, 0, foot.z);
  return piece.turn % 2 ? { ...middle, w: foot.d, d: foot.w } : { ...middle, w: foot.w, d: foot.d };
}
export const isFlat = (kind: Kind) => FOOT[kind].flat === true;
const hits = (a: Rect, b: Rect, slack = 0.03) => Math.abs(a.x - b.x) < a.w + b.w - slack && Math.abs(a.z - b.z) < a.d + b.d - slack;

/** What a wall board can show. */
export const SHOWS = ['members', 'quests', 'usage', 'context', 'doing', 'waiting', 'accepted', 'clock', 'note', 'none'] as const;
export type Show = (typeof SHOWS)[number];
export type SlotId = 'back1' | 'back2' | 'back3' | 'back4' | 'side1' | 'side2';
/** A place for a board. `wall` 0: the back; 2: the one with the window. x along the wall, y up to the board's middle. */
export interface Slot {
  id: SlotId;
  wall: 0 | 2;
  x: number;
  y: number;
  w: number;
  h: number;
}
const TALL = 2;
export function slotsOf(size: Size): Slot[] {
  const { w } = ROOMS[size];
  const wide: Array<[SlotId, number, number]> = {
    small: [['back1', -3, 2.5], ['back2', 0.7, 3.4]],
    medium: [['back1', -3.75, 3], ['back2', 0.75, 3.9]],
    large: [['back1', -5.1, 2.5], ['back2', -1.35, 3.4], ['back4', 2.4, 2.5]],
    huge: [['back1', -6.3, 3.2], ['back2', -1.9, 4], ['back4', 2.6, 3.2]],
  }[size] as Array<[SlotId, number, number]>;
  return [
    ...wide.map(([id, x, width]): Slot => ({ id, wall: 0, x, y: 1.5, w: width, h: TALL })),
    { id: 'back3', wall: 0, x: w / 2 - 1.65, y: 1.95, w: 1.6, h: 0.8 },
    { id: 'side1', wall: 2, x: -2.4, y: 1.65, w: 2.2, h: 1.4 },
    { id: 'side2', wall: 2, x: 2.9, y: 1.65, w: 1.6, h: 1.4 },
  ];
}
export const PLAIN_WALLS: Record<SlotId, Show> = { back1: 'members', back2: 'quests', back3: 'usage', back4: 'doing', side1: 'none', side2: 'none' };

/** A tall thing may not stand in front of a board: nobody could read it. The small one hangs above the tea corner. */
function boardFloors(size: Size, walls: Record<SlotId, Show>): Rect[] {
  const { w, d } = ROOMS[size];
  const deep = 0.45;
  return slotsOf(size)
    .filter((slot) => walls[slot.id] !== 'none' && slot.y - slot.h / 2 < 1.2)
    .map((slot) => (slot.wall === 0 ? { x: slot.x, z: -d / 2 + deep, w: slot.w / 2, d: deep } : { x: -w / 2 + deep, z: -slot.x, w: deep, d: slot.w / 2 }));
}

export interface Room {
  size: Size;
  walls: Record<SlotId, Show>;
}
/** Whether a piece can stand there: in the room, on nothing else, before no board. */
export function fits(piece: Piece, others: readonly Piece[], room: Room): boolean {
  const { w, d } = ROOMS[room.size];
  const own = footprint(piece);
  if (Math.abs(own.x) + own.w > w / 2 + 0.01 || Math.abs(own.z) + own.d > d / 2 + 0.01) return false;
  if (isFlat(piece.kind)) return !others.some((other) => other.id !== piece.id && isFlat(other.kind) && hits(own, footprint(other)));
  if (others.some((other) => other.id !== piece.id && !isFlat(other.kind) && hits(own, footprint(other)))) return false;
  return !FOOT[piece.kind].tall || !boardFloors(room.size, room.walls).some((floor) => hits(own, floor));
}
const tidy = (value: number) => Math.round(value * 10) / 10;
/** Kept inside the room: a piece pulled past a wall slides along it. */
export function within(piece: Piece, size: Size): Piece {
  const { w, d } = ROOMS[size];
  const own = footprint(piece);
  const back = (at: number, half: number, edge: number) => {
    const over = Math.abs(at) + half - edge;
    return over > 0.01 ? -Math.sign(at) * (Math.ceil(over * 10 - 0.1) / 10) : 0;
  };
  return { ...piece, x: tidy(piece.x + back(own.x, own.w, w / 2)), z: tidy(piece.z + back(own.z, own.d, d / 2)) };
}
/** The nearest place it can stand, by tenths of a metre; null: the room is full. */
export function nearest(piece: Piece, others: readonly Piece[], room: Room): Piece | null {
  const { w, d } = ROOMS[room.size];
  let best: { piece: Piece; far: number } | null = null;
  for (let x = -w / 2; x <= w / 2; x += 0.1) {
    for (let z = -d / 2; z <= d / 2; z += 0.1) {
      const far = Math.hypot(x - piece.x, z - piece.z);
      if (best && far >= best.far) continue;
      const there = { ...piece, x: tidy(x), z: tidy(z) };
      if (fits(there, others, room)) best = { piece: there, far };
    }
  }
  return best?.piece ?? null;
}

/** The room as it comes: its desks in this order, the sofa corner, the tea corner, plants. */
export function arrange(size: Size, plan: Plan): Piece[] {
  const { w, d, desks } = ROOMS[size];
  const pieces: Piece[] = [];
  const desk = (x: number, z: number, turn: Piece['turn']) => pieces.push({ id: `desk${pieces.length + 1}`, kind: 'desk', x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, turn });
  if (plan === 'rows') {
    const columns = size === 'huge' ? 4 : desks / 2;
    for (let index = 0; index < desks; index++) desk(-w / 2 + 2.4 + (index % columns) * 2.2, -d / 2 + 2.3 + Math.floor(index / columns) * 3, 0);
  } else if (plan === 'faces') {
    // Pairs, screen to screen, side by side on one long table.
    const tables = { small: [[-1.6, 0.2, 2]], medium: [[-2.6, 0.2, 3]], large: [[-4.4, 0.2, 2], [0.2, 0.2, 2]], huge: [[-3.4, -2.3, 3], [-3.4, 2.1, 3]] }[size] as Array<[number, number, number]>;
    for (const [x, z, pairs] of tables) {
      for (let index = 0; index < pairs; index++) {
        const at = x + (index - (pairs - 1) / 2) * 1.62;
        desk(at, z + 0.41, 0);
        desk(at, z - 0.41, 2);
      }
    }
  } else {
    // Three sides of a ring, open to the one who looks; everybody faces its middle.
    const back = size === 'small' || size === 'medium' ? 2 : 4;
    const sides = (desks - back) / 2;
    const middle = -w / 2 + 0.3 + back * 0.85 + 1.4;
    const top = -d / 2 + 2.5;
    for (let index = 0; index < back; index++) desk(middle + (index - (back - 1) / 2) * 1.7, top, 2);
    for (let index = 0; index < sides; index++) desk(middle - back * 0.85 - 0.4, top + 1.3 + index * 1.7, 3);
    for (let index = 0; index < sides; index++) desk(middle + back * 0.85 + 0.4, top + 1.3 + index * 1.7, 1);
  }
  const put = (id: string, kind: Kind, x: number, z: number, turn: Piece['turn'] = 0) => pieces.push({ id, kind, x: tidy(x), z: tidy(z), turn });
  put('tea1', 'tea', w / 2 - 1.4, -d / 2 + 0.4);
  put('sofa1', 'sofa', w / 2 - 2.2, d / 2 - 1.1);
  put('table1', 'table', w / 2 - 2.2, d / 2 - 2.3);
  put('plant1', 'plant', -w / 2 + 0.6, -d / 2 + 0.6);
  put('plant2', 'plant', w / 2 - 0.5, 0.3);
  put('plant3', 'plant', -w / 2 + 0.6, d / 2 - 0.7);
  put('plant4', 'plant', w / 2 - 3.6, -d / 2 + 0.5);
  if (size !== 'small') put('rug1', 'rug', w / 2 - 2.2, d / 2 - 2.2);
  if (size === 'large' || size === 'huge') put('lamp1', 'lamp', w / 2 - 0.5, d / 2 - 1.2);
  return pieces;
}

/** Kept pieces as they can be used: known kinds, as many desks as the room has, all inside it. Otherwise null. */
export function readPieces(kept: unknown, size: Size): Piece[] | null {
  if (!Array.isArray(kept)) return null;
  const { w, d, desks } = ROOMS[size];
  const good = (kept as Piece[]).every(
    (one) => one && typeof one.id === 'string' && one.kind in FOOT && Number.isFinite(one.x) && Number.isFinite(one.z) && Math.abs(one.x) <= w / 2 && Math.abs(one.z) <= d / 2 && [0, 1, 2, 3].includes(one.turn),
  );
  if (!good || kept.filter((one) => (one as Piece).kind === 'desk').length !== desks || kept.length > desks + MOST_EXTRAS) return null;
  return kept as Piece[];
}

/* ---- walking: the floor in squares of a quarter metre ---- */
const CELL = 0.25;
export interface Walk {
  /** From one place to another round the furniture: the corners to walk to. Empty: no way. */
  way(from: { x: number; z: number }, to: { x: number; z: number }): Array<{ x: number; z: number }>;
  /** Free places round a point, the nearest first, each at least 0.7 m from the one before it. */
  near(x: number, z: number, count: number): Array<{ x: number; z: number }>;
}
export function walkOf(size: Size, pieces: readonly Piece[]): Walk {
  const { w, d } = ROOMS[size];
  const [wide, deep] = [Math.round(w / CELL) + 1, Math.round(d / CELL) + 1];
  const solid = pieces.filter((piece) => !isFlat(piece.kind)).map(footprint);
  const open = (x: number, z: number) => Math.abs(x) <= w / 2 - 0.4 && Math.abs(z) <= d / 2 - 0.4 && !solid.some((one) => Math.abs(x - one.x) < one.w + 0.2 && Math.abs(z - one.z) < one.d + 0.2);
  const free = Array.from({ length: wide * deep }, (_, at) => open((at % wide) * CELL - w / 2, Math.floor(at / wide) * CELL - d / 2));
  const place = (at: number) => ({ x: (at % wide) * CELL - w / 2, z: Math.floor(at / wide) * CELL - d / 2 });
  const closest = (x: number, z: number) => {
    let best = -1;
    let far = Infinity;
    free.forEach((ok, at) => {
      if (!ok) return;
      const one = place(at);
      const here = Math.hypot(one.x - x, one.z - z);
      if (here < far) [best, far] = [at, here];
    });
    return best;
  };
  const clear = (a: { x: number; z: number }, b: { x: number; z: number }) => {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.1);
    for (let step = 0; step <= steps; step++) if (!open(a.x + ((b.x - a.x) * step) / (steps || 1), a.z + ((b.z - a.z) * step) / (steps || 1))) return false;
    return true;
  };
  return {
    way(from, to) {
      const [start, goal] = [closest(from.x, from.z), closest(to.x, to.z)];
      if (start < 0 || goal < 0) return [];
      const before = new Map<number, number>([[start, -1]]);
      const queue = [start];
      for (let head = 0; head < queue.length && !before.has(goal); head++) {
        const at = queue[head]!;
        const column = at % wide;
        for (const [next, ok] of [[at - 1, column > 0], [at + 1, column < wide - 1], [at - wide, at >= wide], [at + wide, at < wide * (deep - 1)]] as const) {
          if (!ok || !free[next] || before.has(next)) continue;
          before.set(next, at);
          queue.push(next);
        }
      }
      if (!before.has(goal)) return [];
      const cells: Array<{ x: number; z: number }> = [];
      for (let at = goal; at !== -1; at = before.get(at)!) cells.unshift(place(at));
      // Straight on as far as nothing stands between.
      const corners = [cells[0]!];
      for (let at = 0; at < cells.length - 1; ) {
        let next = cells.length - 1;
        while (next > at + 1 && !clear(cells[at]!, cells[next]!)) next--;
        corners.push(cells[next]!);
        at = next;
      }
      return corners;
    },
    near(x, z, count) {
      const all = free.flatMap((ok, at) => (ok ? [place(at)] : [])).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
      const chosen: Array<{ x: number; z: number }> = [];
      for (const one of all) {
        if (chosen.length === count) break;
        if (chosen.every((other) => Math.hypot(other.x - one.x, other.z - one.z) >= 0.7)) chosen.push(one);
      }
      return chosen;
    },
  };
}
