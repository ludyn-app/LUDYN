import { BOARD_FRAME, BOARD_FRAME_MARGIN, BOARD_GAP, BOARD_PICTURE_WIDTH, BOARD_SCROLL_ROOM } from './art-whiteboard.ts';

// Where things go on the art board's whiteboard (reviewed numbers 220, 24, 540 × 340 and 40, 12, 70). Plain boxes in
// the board's own coordinates; the window turns them into drawing elements.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Room at the top of a frame for its name, and inside its edges. */
export const FRAME_PADDING = 24;
/** The tallest a new picture is drawn (a very tall picture is narrower instead). */
export const PICTURE_MAX_HEIGHT = 330;

/** A picture's size on the board: 220 wide, its own proportions, at most 330 tall. */
export function pictureSize(natural: { width: number; height: number } | null): { width: number; height: number } {
  if (!natural || natural.width <= 0 || natural.height <= 0) return { width: BOARD_PICTURE_WIDTH, height: BOARD_PICTURE_WIDTH * 0.75 };
  const height = (BOARD_PICTURE_WIDTH * natural.height) / natural.width;
  if (height <= PICTURE_MAX_HEIGHT) return { width: BOARD_PICTURE_WIDTH, height };
  return { width: (PICTURE_MAX_HEIGHT * natural.width) / natural.height, height: PICTURE_MAX_HEIGHT };
}

export const touches = (a: Box, b: Box, margin = 0): boolean => a.x < b.x + b.width + margin && a.x + a.width + margin > b.x && a.y < b.y + b.height + margin && a.y + a.height + margin > b.y;

/** Pictures inside a frame, two to a row, from the top under its name; the frame grows to hold them. */
export function fillFrame(frame: Box, sizes: ReadonlyArray<{ width: number; height: number }>): { frame: Box; spots: Box[] } {
  const spots: Box[] = [];
  let y = frame.y + FRAME_PADDING * 2;
  for (let index = 0; index < sizes.length; index += 2) {
    const row = sizes.slice(index, index + 2);
    let x = frame.x + FRAME_PADDING;
    for (const size of row) {
      spots.push({ x, y, ...size });
      x += size.width + BOARD_GAP;
    }
    y += Math.max(...row.map((one) => one.height)) + BOARD_GAP;
  }
  return { frame: { ...frame, height: Math.max(frame.height, y - frame.y) }, spots };
}

/**
 * The first time a board is drawn (2.1): Not grouped down the left, then one frame per direction from left to right, each
 * frame's pictures in the cards' order.
 */
export function firstLayout(refs: ReadonlyArray<{ id: string; directionId: string | null; size: { width: number; height: number } }>, directions: ReadonlyArray<{ id: string }>): { pictures: Map<string, Box>; frames: Map<string, Box> } {
  const pictures = new Map<string, Box>();
  const frames = new Map<string, Box>();
  const loose = refs.filter((one) => one.directionId === null || !directions.some((d) => d.id === one.directionId));
  let y = 0;
  for (const one of loose) {
    pictures.set(one.id, { x: 0, y, ...one.size });
    y += one.size.height + BOARD_GAP;
  }
  let x = loose.length > 0 ? BOARD_PICTURE_WIDTH + BOARD_FRAME.gap : 0;
  for (const direction of directions) {
    const inside = refs.filter((one) => one.directionId === direction.id);
    const filled = fillFrame({ x, y: 0, width: BOARD_FRAME.width, height: BOARD_FRAME.height }, inside.map((one) => one.size));
    frames.set(direction.id, filled.frame);
    inside.forEach((one, index) => pictures.set(one.id, filled.spots[index]!));
    x += BOARD_FRAME.width + BOARD_FRAME.gap;
  }
  return { pictures, frames };
}

/** A new direction's frame: to the right of the rightmost frame, 40 apart (2.2). */
export function nextFrame(frames: readonly Box[], others: readonly Box[] = []): Box {
  const right = Math.max(...frames.map((one) => one.x + one.width), ...others.map((one) => one.x + one.width), -BOARD_FRAME.gap);
  const top = frames.length > 0 ? Math.min(...frames.map((one) => one.y)) : 0;
  return { x: right + BOARD_FRAME.gap, y: top, width: BOARD_FRAME.width, height: BOARD_FRAME.height };
}

/**
 * New references where the user is looking (2.4): side by side in the middle of the view, 24 apart; moved down past any
 * frame they would touch (12 apart), so they are plainly Not grouped; then how far the view must slide down for the
 * lowest to sit 70 above the view's bottom edge (0 when it already does).
 */
export function placeNew(sizes: ReadonlyArray<{ width: number; height: number }>, view: Box, frames: readonly Box[], zoom = 1): { spots: Box[]; slide: number } {
  if (sizes.length === 0) return { spots: [], slide: 0 };
  const total = sizes.reduce((sum, one) => sum + one.width, 0) + BOARD_GAP * (sizes.length - 1);
  const tallest = Math.max(...sizes.map((one) => one.height));
  let row: Box = { x: view.x + view.width / 2 - total / 2, y: view.y + view.height / 2 - tallest / 2, width: total, height: tallest };
  for (let round = 0; round < 50; round += 1) {
    const hit = frames.filter((frame) => touches(row, frame, BOARD_FRAME_MARGIN));
    if (hit.length === 0) break;
    row = { ...row, y: Math.max(...hit.map((frame) => frame.y + frame.height)) + BOARD_FRAME_MARGIN };
  }
  const spots: Box[] = [];
  let x = row.x;
  for (const size of sizes) {
    spots.push({ x, y: row.y, ...size });
    x += size.width + BOARD_GAP;
  }
  const bottom = row.y + tallest;
  const limit = view.y + view.height - BOARD_SCROLL_ROOM / zoom;
  return { spots, slide: bottom > limit ? bottom - limit : 0 };
}

/** A free spot for one picture inside a frame (Cards moved it there): the first row slot that touches nothing. */
export function spotInFrame(frame: Box, taken: readonly Box[], size: { width: number; height: number }): { spot: Box; frame: Box } {
  for (let y = frame.y + FRAME_PADDING * 2; ; y += BOARD_GAP) {
    for (let x = frame.x + FRAME_PADDING; x + size.width <= frame.x + frame.width - FRAME_PADDING + 0.001; x += BOARD_GAP) {
      const spot = { x, y, ...size };
      if (!taken.some((one) => touches(spot, one, BOARD_GAP / 2))) return { spot, frame: { ...frame, height: Math.max(frame.height, y + size.height + FRAME_PADDING - frame.y) } };
    }
    if (y > frame.y + frame.height + 5000) return { spot: { x: frame.x + FRAME_PADDING, y, ...size }, frame: { ...frame, height: y + size.height + FRAME_PADDING - frame.y } };
  }
}

/**
 * Where a taken suggestion's sticky note goes: beside what it points at, touching nothing already on the board (frames
 * are not in `taken`; a note may sit in one). Right of it first, then below; when both are taken, further right one
 * step at a time, then a row further down, until a free spot is found (never left or above).
 */
export function besideFree(anchor: Box, size: { width: number; height: number }, taken: readonly Box[]): Box {
  const free = (spot: Box) => !taken.some((box) => touches(spot, box, BOARD_GAP / 2));
  const near: Box[] = [
    { x: anchor.x + anchor.width + BOARD_GAP, y: anchor.y, ...size },
    { x: anchor.x, y: anchor.y + anchor.height + BOARD_GAP, ...size },
  ];
  for (const spot of near) if (free(spot)) return spot;
  const stepX = size.width + BOARD_GAP;
  const stepY = size.height + BOARD_GAP;
  for (let row = 0; row < 50; row += 1) {
    for (let column = 1; column <= 20; column += 1) {
      const spot = { x: anchor.x + anchor.width + BOARD_GAP + (column - 1) * stepX, y: anchor.y + row * stepY, ...size };
      if (free(spot)) return spot;
    }
  }
  // Never reached on any real board; the first spot rather than none.
  return near[0]!;
}

/**
 * Where a bar of buttons over the board goes (a bar that floats up never covers anything): the first of the given spots
 * that stays on the paper and touches none of the other drawn boxes (10 px apart, so it does not look stuck to one).
 * When no given spot is free and the chosen thing's box is given: the free spot nearest it on an 8 px grid, covering
 * nothing and not the chosen thing either. Else the given spot that covers the least. All in screen pixels from the
 * paper's top left.
 */
export function barSpot(spots: ReadonlyArray<{ x: number; y: number }>, size: { width: number; height: number }, others: readonly Box[], paper: Box, near?: Box): { x: number; y: number } {
  const on = (spot: { x: number; y: number }): Box => ({ x: spot.x, y: spot.y, width: size.width, height: size.height });
  const inside = (box: Box) => box.x >= paper.x && box.y >= paper.y && box.x + box.width <= paper.x + paper.width && box.y + box.height <= paper.y + paper.height;
  const clamp = (spot: { x: number; y: number }) => ({
    x: Math.max(paper.x, Math.min(spot.x, paper.x + paper.width - size.width)),
    y: Math.max(paper.y, Math.min(spot.y, paper.y + paper.height - size.height)),
  });
  const covered = (box: Box) =>
    others.reduce((sum, other) => {
      const width = Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x);
      const height = Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y);
      return sum + (width > 0 && height > 0 ? width * height : 0);
    }, 0);
  const free = spots.find((spot) => inside(on(spot)) && !others.some((other) => touches(on(spot), other, 10)));
  if (free) return free;
  if (near) {
    const all = [...others, near];
    const gap = (box: Box) => Math.max(0, near.x - (box.x + box.width), box.x - (near.x + near.width)) + Math.max(0, near.y - (box.y + box.height), box.y - (near.y + near.height));
    let best: { x: number; y: number } | null = null;
    let bestGap = Infinity;
    for (let y = paper.y; y + size.height <= paper.y + paper.height; y += 8) {
      for (let x = paper.x; x + size.width <= paper.x + paper.width; x += 8) {
        const box = on({ x, y });
        const away = gap(box);
        if (away >= bestGap || all.some((other) => touches(box, other, 10))) continue;
        best = { x, y };
        bestGap = away;
      }
    }
    if (best) return best;
  }
  const kept = spots.map(clamp);
  return kept.reduce((best, spot) => (covered(on(spot)) < covered(on(best)) ? spot : best), kept[0] ?? { x: paper.x, y: paper.y });
}
