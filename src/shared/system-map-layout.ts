import { Graph, layout as dagreLayout } from '@dagrejs/dagre';
import { GAP, NODE_HEIGHT, nodeWidth, overlaps, type Box } from './system-map-geometry.ts';

export { NODE_HEIGHT, nodeWidth, spotBeside, type Box } from './system-map-geometry.ts';

// "Auto-arrange" for a system map. dagre (MIT) lays out every node in layers. dagre cannot hold a
// node at a fixed place, so pinned nodes are handled this way: lay out everything, put the pinned
// nodes back exactly where they were, move the rest so they sit near the same pinned nodes as in
// dagre's picture, then push any node that touches a pinned one out of its way.

export interface MapNodeBox {
  id: string;
  label: string;
  pinned: boolean;
  x: number | null;
  y: number | null;
}

/**
 * New positions (top-left corners) for every node that is not pinned. Pinned nodes are not in
 * the result: they do not move, not even by a pixel.
 */
export function arrange(nodes: MapNodeBox[], edges: Array<{ from: string; to: string }>, onlyIds?: Set<string>): Record<string, { x: number; y: number }> {
  const graph = new Graph();
  graph.setGraph({ rankdir: 'LR', nodesep: 30, ranksep: 70, marginx: 0, marginy: 0 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: nodeWidth(node.label), height: NODE_HEIGHT });
  for (const edge of edges) if (graph.hasNode(edge.from) && graph.hasNode(edge.to) && edge.from !== edge.to) graph.setEdge(edge.from, edge.to);
  dagreLayout(graph);
  // dagre gives centres; LUDYN keeps top-left corners.
  const laid = new Map(nodes.map((node) => {
    const point = graph.node(node.id) as { x: number; y: number };
    return [node.id, { x: point.x - nodeWidth(node.label) / 2, y: point.y - NODE_HEIGHT / 2 }];
  }));
  const pinned = nodes.filter((node) => node.pinned && node.x !== null && node.y !== null);
  const movable = nodes.filter((node) => !node.pinned && (!onlyIds || onlyIds.has(node.id)));
  // Keep the picture where the pinned nodes are: shift by their mean offset from dagre's places.
  let dx = 0;
  let dy = 0;
  if (pinned.length > 0) {
    for (const node of pinned) {
      dx += node.x! - laid.get(node.id)!.x;
      dy += node.y! - laid.get(node.id)!.y;
    }
    dx /= pinned.length;
    dy /= pinned.length;
  } else if (onlyIds) {
    // Arranging a part only: keep that part about where it was.
    const before = movable.filter((node) => node.x !== null && node.y !== null);
    if (before.length > 0) {
      dx = before.reduce((sum, node) => sum + node.x! - laid.get(node.id)!.x, 0) / before.length;
      dy = before.reduce((sum, node) => sum + node.y! - laid.get(node.id)!.y, 0) / before.length;
    }
  }
  const fixed: Box[] = [
    ...pinned.map((node) => ({ x: node.x!, y: node.y!, width: nodeWidth(node.label), height: NODE_HEIGHT })),
    // Nodes outside a partial arrange stay put too.
    ...(onlyIds ? nodes.filter((node) => !node.pinned && !onlyIds.has(node.id) && node.x !== null && node.y !== null).map((node) => ({ x: node.x!, y: node.y!, width: nodeWidth(node.label), height: NODE_HEIGHT })) : []),
  ];
  const result: Record<string, { x: number; y: number }> = {};
  const placed: Box[] = [];
  for (const node of movable) {
    const box: Box = { x: laid.get(node.id)!.x + dx, y: laid.get(node.id)!.y + dy, width: nodeWidth(node.label), height: NODE_HEIGHT };
    // Out of the way of fixed nodes and of the ones moved before it: step down (then right) until free.
    for (let tries = 0; tries < 400 && [...fixed, ...placed].some((other) => overlaps(box, other, GAP / 2)); tries++) {
      box.y += NODE_HEIGHT / 2;
      if (tries % 12 === 11) {
        box.y -= (NODE_HEIGHT / 2) * 12;
        box.x += box.width / 2;
      }
    }
    placed.push(box);
    result[node.id] = { x: Math.round(box.x), y: Math.round(box.y) };
  }
  return result;
}

/**
 * The columns dagre lays the nodes out in (left to right), each a list of node ids: what "a column" means when the
 * board offers to fold a crowded one. Nodes in one column share dagre's centre x.
 */
export function layers(nodes: Array<{ id: string; label: string }>, edges: Array<{ from: string; to: string }>): string[][] {
  if (nodes.length === 0) return [];
  const graph = new Graph();
  graph.setGraph({ rankdir: 'LR', nodesep: 30, ranksep: 70, marginx: 0, marginy: 0 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: nodeWidth(node.label), height: NODE_HEIGHT });
  for (const edge of edges) if (graph.hasNode(edge.from) && graph.hasNode(edge.to) && edge.from !== edge.to) graph.setEdge(edge.from, edge.to);
  dagreLayout(graph);
  const columns = new Map<number, string[]>();
  for (const node of nodes) {
    const x = Math.round((graph.node(node.id) as { x: number }).x);
    columns.set(x, [...(columns.get(x) ?? []), node.id]);
  }
  return [...columns.entries()].sort((a, b) => a[0] - b[0]).map(([, ids]) => ids);
}
