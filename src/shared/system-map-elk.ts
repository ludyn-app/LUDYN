import { GAP, NODE_HEIGHT, nodeWidth, overlaps, type Box } from './system-map-geometry.ts';

// "Auto-arrange" for the whiteboard page: elkjs's layered layout, with rules on top that keep a map steady when it is
// arranged again after a small change. The caller hands in the ELK instance (the window loads elkjs only when it
// arranges; the tests make their own). Rules, in the order they act:
//  1. One level at a time: a board under a node is its own graph, so arranging it never moves its parent.
//  2. Fixed input order: nodes and edges go to ELK in the order they were made, with considerModelOrder, so the same
//     graph always gives the same picture.
//  3. Previous layout as hints: with hints, every old node keeps its column and its y; only new or grown nodes make room
//     (incrementalPlace). ELK's own node placement re-balances whole layers, which moves too much for one change.
//  4. Without hints ("Auto-arrange" pressed) the picture is ELK's, moved so the nodes both pictures share move as
//     little as possible (median offset).
//  5. Pinned nodes (the person dragged them) keep where they are.

/** The ELK calls this file uses (elkjs's ELK class has them). */
export interface ElkLike {
  layout(graph: ElkGraph): Promise<{ children?: Array<{ id: string; x?: number; y?: number; width?: number; height?: number }> }>;
}
interface ElkGraph {
  id: string;
  layoutOptions: Record<string, string>;
  children: Array<{ id: string; width: number; height: number; layoutOptions: Record<string, string> }>;
  edges: Array<{ id: string; sources: string[]; targets: string[] }>;
}

export const LAYOUT_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.crossingMinimization.forceNodeModelOrder': 'false',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
  'elk.spacing.nodeNode': '28',
  'elk.layered.spacing.nodeNodeBetweenLayers': '64',
  'elk.spacing.edgeNode': '16',
  'elk.separateConnectedComponents': 'false',
};

export interface LevelNode {
  id: string;
  label: string;
  /** Pinned: dragged by the person; it stays where it is (rule 5). */
  locked?: boolean;
  x?: number | null;
  y?: number | null;
  /** A node dropped at a point, or grown beside another: where it should go when it is new. */
  place?: { at?: { x: number; y: number }; near?: string; side?: 'l' | 'r' | 't' | 'b' };
  /** The size it is drawn at; by default LUDYN's node box for its label. */
  width?: number;
  height?: number;
}
export interface LevelEdge {
  id: string;
  source: string;
  target: string;
}
/** A level: its nodes and edges in the order they were made (rule 2). */
export interface Level {
  nodes: LevelNode[];
  edges: LevelEdge[];
}
export interface Placed {
  x: number;
  y: number;
  width: number;
  height: number;
  layer?: number;
  slot?: number;
  loose?: boolean;
}
export type Hints = Record<string, Placed>;

const sizeOf = (node: LevelNode) => ({ width: node.width ?? nodeWidth(node.label), height: node.height ?? NODE_HEIGHT });

function buildGraph(level: Level, prev: Hints, hints: boolean): ElkGraph {
  const ids = new Set(level.nodes.map((node) => node.id));
  return {
    id: 'root',
    layoutOptions: LAYOUT_OPTIONS,
    children: level.nodes.map((node) => {
      const before = prev[node.id];
      const layoutOptions: Record<string, string> = {};
      if (hints && before && Number.isInteger(before.layer)) {
        layoutOptions['elk.layered.layering.layerChoiceConstraint'] = String(before.layer);
        layoutOptions['elk.layered.crossingMinimization.positionChoiceConstraint'] = String(before.slot);
      }
      return { id: node.id, ...sizeOf(node), layoutOptions };
    }),
    edges: level.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)).map((edge) => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })),
  };
}

/** Which edges close a loop: one whose target sits in the same or an earlier layer (or a node to itself). */
export function feedbackEdges(level: Level, placed: Hints): Set<string> {
  const out = new Set<string>();
  for (const edge of level.edges) {
    const from = placed[edge.source];
    const to = placed[edge.target];
    if (edge.source === edge.target || (from && to && (to.layer ?? 0) <= (from.layer ?? 0))) out.add(edge.id);
  }
  return out;
}

/**
 * The layers of a picture, read off it: in a left-to-right layered drawing the nodes of one layer overlap in x and two
 * layers never do (elkjs does not hand back the layers it computed). Also how a map's current picture becomes hints.
 */
export function assignLayers(placed: Hints): void {
  const boxes = Object.values(placed).sort((a, b) => a.x - b.x);
  let layer = -1;
  let edge = -Infinity;
  for (const box of boxes) {
    if (box.x >= edge) {
      layer++;
      edge = box.x + box.width;
    } else edge = Math.max(edge, box.x + box.width);
    box.layer = layer;
  }
  for (let at = 0; at <= layer; at++) boxes.filter((box) => box.layer === at).sort((a, b) => a.y - b.y).forEach((box, index) => (box.slot = index));
}

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2]! : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
};

async function run(elk: ElkLike, graph: ElkGraph): Promise<Hints> {
  const out = await elk.layout(graph);
  const placed: Hints = {};
  for (const child of out.children ?? []) placed[child.id] = { x: child.x ?? 0, y: child.y ?? 0, width: child.width ?? 0, height: child.height ?? 0 };
  assignLayers(placed);
  return placed;
}

/**
 * Lays out one level. With hints (prev from the last layout, and options.hints not false), old nodes keep their columns
 * and places (rule 3); without, the picture is ELK's anchored on the old one (rule 4). Pinned nodes stay (rule 5).
 */
export async function layoutLevel(elk: ElkLike, level: Level, prev: Hints = {}, options: { hints?: boolean } = {}): Promise<Hints> {
  const hints = options.hints !== false;
  let placed: Hints;
  try {
    placed = await run(elk, buildGraph(level, prev, hints));
  } catch (error) {
    // A constraint ELK cannot honour (rare: a hint that contradicts new edges): without hints then.
    if (!hints) throw error;
    placed = await run(elk, buildGraph(level, prev, false));
  }
  const common = Object.keys(placed).filter((id) => prev[id] && Number.isFinite(prev[id]!.x));
  if (common.length > 0 && hints) {
    // A new island (two or more new nodes joined only to each other, a template say) is laid out on its own and put to
    // the right of the picture in columns of its own, so nothing already there moves.
    const islands = freshIslands(level, prev);
    const inIsland = new Set(islands.flat());
    const main: Hints = Object.fromEntries(Object.entries(placed).filter(([id]) => !inIsland.has(id)));
    incrementalPlace({ nodes: level.nodes.filter((node) => !inIsland.has(node.id)), edges: level.edges.filter((edge) => !inIsland.has(edge.source) && !inIsland.has(edge.target)) }, main, prev);
    let lastLayer = Math.max(-1, ...Object.values(main).map((box) => box.layer ?? 0));
    let right = Math.max(0, ...Object.values(main).map((box) => box.x + box.width));
    const top = Object.keys(main).length > 0 ? Math.min(...Object.values(main).map((box) => box.y)) : 0;
    for (const ids of islands) {
      const set = new Set(ids);
      const got = await run(elk, buildGraph({ nodes: level.nodes.filter((node) => set.has(node.id)), edges: level.edges.filter((edge) => set.has(edge.source) && set.has(edge.target)) }, {}, false));
      const x0 = Math.min(...Object.values(got).map((box) => box.x));
      const y0 = Math.min(...Object.values(got).map((box) => box.y));
      for (const [id, box] of Object.entries(got)) placed[id] = { ...box, x: Math.round(right + 120 + box.x - x0), y: Math.round(top + box.y - y0), layer: lastLayer + 1 + (box.layer ?? 0), loose: false };
      lastLayer = Math.max(...Object.values(got).map((box) => box.layer ?? 0)) + lastLayer + 1;
      right = Math.max(...ids.map((id) => placed[id]!.x + placed[id]!.width));
    }
  } else if (common.length > 0) {
    const dx = median(common.map((id) => prev[id]!.x - placed[id]!.x));
    const dy = median(common.map((id) => prev[id]!.y - placed[id]!.y));
    for (const box of Object.values(placed)) {
      box.x += dx;
      box.y += dy;
    }
  }
  // Whole pixels, so a node that did not move reads back exactly the same.
  for (const box of Object.values(placed)) {
    box.x = Math.round(box.x);
    box.y = Math.round(box.y);
  }
  for (const node of level.nodes) {
    const box = placed[node.id];
    if (node.locked && Number.isFinite(node.x) && Number.isFinite(node.y) && box) {
      box.x = node.x!;
      box.y = node.y!;
    }
  }
  return placed;
}

/** Connected groups of two or more new nodes with no edge to an old node (a single new node joins the flow instead). */
function freshIslands(level: Level, prev: Hints): string[][] {
  const fresh = new Set(level.nodes.filter((node) => !prev[node.id]).map((node) => node.id));
  const touchesOld = new Set<string>();
  const near = new Map<string, string[]>([...fresh].map((id) => [id, []]));
  for (const edge of level.edges) {
    const from = fresh.has(edge.source);
    const to = fresh.has(edge.target);
    if (from && to) {
      near.get(edge.source)!.push(edge.target);
      near.get(edge.target)!.push(edge.source);
    } else if (from) touchesOld.add(edge.source);
    else if (to) touchesOld.add(edge.target);
  }
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const id of fresh) {
    if (seen.has(id)) continue;
    const group: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length > 0) {
      const one = stack.pop()!;
      group.push(one);
      for (const other of near.get(one)!) {
        if (seen.has(other)) continue;
        seen.add(other);
        stack.push(other);
      }
    }
    if (group.length >= 2 && !group.some((one) => touchesOld.has(one)) && !group.some((one) => level.nodes.find((node) => node.id === one)?.place)) out.push(group);
  }
  return out;
}

const GAP_Y = 28; // elk.spacing.nodeNode
const GAP_X = 64; // elk.layered.spacing.nodeNodeBetweenLayers
const MIN_GAP_X = 24; // a widened node may eat into the gap this far before it pushes the next layer

/**
 * Weighted isotonic regression with spacing: keeps the order of the items, keeps them `size` apart, and moves them as
 * little as possible from where each wants to be (sum of weight × squared move). Pool-adjacent-violators.
 */
function stack(items: Array<{ want: number; w: number; size: number }>): number[] {
  let offset = 0;
  const blocks: Array<{ sum: number; w: number; n: number }> = [];
  for (const item of items) {
    const target = item.want - offset;
    offset += item.size;
    blocks.push({ sum: target * item.w, w: item.w, n: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1]!;
      const before = blocks[blocks.length - 2]!;
      if (before.sum / before.w <= last.sum / last.w) break;
      blocks.splice(-2, 2, { sum: before.sum + last.sum, w: before.w + last.w, n: before.n + last.n });
    }
  }
  const out: number[] = [];
  offset = 0;
  let index = 0;
  for (const block of blocks) {
    for (let k = 0; k < block.n; k++, index++) {
      out.push(block.sum / block.w + offset);
      offset += items[index]!.size;
    }
  }
  return out;
}

/**
 * Rule 3 for coordinates: after the first layout ELK is only asked about new nodes. Every old node keeps its column and
 * its y; a new node joins the column right of the node feeding it (else left of the node it feeds, else the column ELK
 * put its layer-mates in), and each column is stacked again so only the nodes in the way of a new or grown node make
 * room. A column shifts right only when the one before it grew into it.
 */
function incrementalPlace(level: Level, placed: Hints, prevIn: Hints): void {
  const locked = new Set(level.nodes.filter((node) => node.locked && Number.isFinite(node.x)).map((node) => node.id));
  const ids = Object.keys(placed);
  const ins = new Map<string, string[]>(ids.map((id) => [id, []]));
  const outs = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const edge of level.edges) {
    if (!placed[edge.source] || !placed[edge.target] || edge.source === edge.target) continue;
    outs.get(edge.source)!.push(edge.target);
    ins.get(edge.target)!.push(edge.source);
  }
  // A node that sat alone joins the flow like a new one once it gets its first edge.
  const prev: Hints = { ...prevIn };
  for (const id of ids) if (prev[id]?.loose && (ins.get(id)!.length > 0 || outs.get(id)!.length > 0)) delete prev[id];
  const place = Object.fromEntries(level.nodes.filter((node) => node.place).map((node) => [node.id, node.place!]));
  const col: Record<string, number> = {};
  for (const id of ids) if (prev[id]) col[id] = prev[id]!.layer ?? 0;
  for (const id of ids.filter((one) => !prev[one])) {
    const from = ins.get(id)!.filter((other) => prev[other]);
    const to = outs.get(id)!.filter((other) => prev[other]);
    const spot = place[id];
    const near = spot?.near && prev[spot.near] ? spot.near : null;
    if (near) col[id] = col[near]! + (spot!.side === 'r' ? 1 : spot!.side === 'l' ? -1 : 0);
    else if (from.length > 0) col[id] = Math.max(...from.map((other) => col[other]!)) + 1;
    else if (to.length > 0) col[id] = Math.min(...to.map((other) => col[other]!)) - 1;
    else if (spot?.at) {
      const old = ids.filter((other) => prev[other]);
      const distance = (other: string) => Math.max(0, prev[other]!.x - spot.at!.x, spot.at!.x - prev[other]!.x - prev[other]!.width);
      col[id] = old.length > 0 ? col[old.reduce((a, b) => (distance(b) < distance(a) ? b : a))]! : 0;
    } else {
      const mates = ids.filter((other) => prev[other] && placed[other]!.layer === placed[id]!.layer);
      col[id] = mates.length > 0 ? col[mates[0]!]! : 0;
    }
  }
  const cols = [...new Set(Object.values(col))].sort((a, b) => a - b);
  const oldLeft = (column: number, withLocked: boolean) => {
    const xs = ids.filter((id) => col[id] === column && prev[id] && (withLocked || !locked.has(id))).map((id) => prev[id]!.x);
    return xs.length > 0 ? Math.min(...xs) : null;
  };
  const colLeft: Record<number, number> = {};
  const firstOld = cols.findIndex((column) => oldLeft(column, true) !== null);
  for (let at = firstOld - 1; at >= 0; at--) {
    const width = Math.max(0, ...ids.filter((id) => col[id] === cols[at] && !locked.has(id)).map((id) => placed[id]!.width));
    colLeft[cols[at]!] = (colLeft[cols[at + 1]!] ?? oldLeft(cols[at + 1]!, true) ?? 0) - GAP_X - width;
  }
  let right = -Infinity;
  for (const column of cols) {
    const members = ids.filter((id) => col[id] === column && !locked.has(id));
    const old = members.filter((id) => prev[id]);
    if (column in colLeft) {
      for (const id of members) placed[id]!.x = Math.round(colLeft[column]!);
      if (members.length > 0) right = Math.max(right, ...members.map((id) => placed[id]!.x + placed[id]!.width));
      continue;
    }
    const left = old.length > 0 ? Math.min(...old.map((id) => prev[id]!.x)) : (oldLeft(column, true) ?? (Number.isFinite(right) ? right + GAP_X : 0));
    const minLeft = Number.isFinite(right) ? right + (old.length > 0 ? MIN_GAP_X : GAP_X) : -Infinity;
    const shift = Math.max(0, minLeft - left);
    const at = (id: string) => (old.length === 0 && place[id]?.at ? place[id]!.at!.x - placed[id]!.width / 2 : null);
    for (const id of members) {
      const dropped = at(id);
      placed[id]!.x = Math.round(prev[id] ? prev[id]!.x + shift : dropped !== null ? Math.max(dropped, minLeft) : left + shift);
    }
    if (members.length > 0) right = Math.max(right, ...members.map((id) => placed[id]!.x + placed[id]!.width));
  }
  for (const column of cols) {
    const members = ids.filter((id) => col[id] === column && !locked.has(id));
    const items = members.map((id) => {
      const height = placed[id]!.height;
      if (prev[id]) return { id, want: prev[id]!.y, w: 1, size: height + GAP_Y };
      const spot = place[id];
      const near = spot?.near ? prev[spot.near] : undefined;
      let want: number;
      if (near) want = spot!.side === 't' ? near.y - height - GAP_Y : spot!.side === 'b' ? near.y + near.height + GAP_Y : near.y + near.height / 2 - height / 2;
      else if (spot?.at) want = spot.at.y - height / 2;
      else {
        const ys = [...ins.get(id)!, ...outs.get(id)!].filter((other) => prev[other]).map((other) => prev[other]!.y + prev[other]!.height / 2);
        want = ys.length > 0 ? ys.reduce((a, b) => a + b, 0) / ys.length - height / 2 : 0;
      }
      return { id, want, w: 0.01, size: height + GAP_Y };
    });
    // Old nodes never swap places: in order of where each wants to be.
    items.sort((a, b) => a.want - b.want || (prev[a.id] ? -1 : 1));
    const ys = stack(items);
    items.forEach((item, index) => (placed[item.id]!.y = Math.round(ys[index]!)));
  }
  const first = Math.min(0, ...cols);
  for (const id of ids) {
    placed[id]!.layer = col[id]! - first;
    placed[id]!.loose = ins.get(id)!.length === 0 && outs.get(id)!.length === 0;
  }
  for (const column of cols) ids.filter((id) => col[id] === column).sort((a, b) => placed[a]!.y - placed[b]!.y).forEach((id, index) => (placed[id]!.slot = index));
}

/** The hints for the next layout of this level. */
export function hintsFrom(placed: Hints): Hints {
  const out: Hints = {};
  for (const [id, box] of Object.entries(placed)) out[id] = { x: box.x, y: box.y, width: box.width, height: box.height, layer: box.layer, slot: box.slot, loose: Boolean(box.loose) };
  return out;
}

/** A map's current picture as hints: where its placed nodes are, with layers read off it. */
export function hintsOfPicture(nodes: LevelNode[]): Hints {
  const out: Hints = {};
  for (const node of nodes) if (Number.isFinite(node.x) && Number.isFinite(node.y)) out[node.id] = { x: node.x!, y: node.y!, ...sizeOf(node) };
  assignLayers(out);
  return out;
}

/**
 * "Auto-arrange" on the whiteboard page: ELK's picture of the map's nodes anchored on where they are now (rule 4), pinned
 * nodes exactly where they are (rule 5), and any node that would touch a pinned one stepped out of its way. New places
 * for the nodes that are not pinned; pinned nodes are not in the result.
 */
export async function arrangeLevel(elk: ElkLike, nodes: LevelNode[], edges: LevelEdge[]): Promise<Record<string, { x: number; y: number }>> {
  const placed = await layoutLevel(elk, { nodes, edges }, hintsOfPicture(nodes), { hints: false });
  const fixed: Box[] = nodes.filter((node) => node.locked && Number.isFinite(node.x) && Number.isFinite(node.y)).map((node) => ({ x: node.x!, y: node.y!, ...sizeOf(node) }));
  const result: Record<string, { x: number; y: number }> = {};
  const done: Box[] = [];
  for (const node of nodes) {
    if (node.locked && Number.isFinite(node.x) && Number.isFinite(node.y)) continue;
    const box: Box = { x: placed[node.id]!.x, y: placed[node.id]!.y, ...sizeOf(node) };
    for (let tries = 0; tries < 400 && [...fixed, ...done].some((other) => overlaps(box, other, GAP / 2)); tries++) {
      box.y += NODE_HEIGHT / 2;
      if (tries % 12 === 11) {
        box.y -= (NODE_HEIGHT / 2) * 12;
        box.x += box.width / 2;
      }
    }
    done.push(box);
    result[node.id] = { x: Math.round(box.x), y: Math.round(box.y) };
  }
  return result;
}
