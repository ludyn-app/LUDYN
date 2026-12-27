// What the system map's "Check" lists, and what lights up with a node (priority 3-1, batch 2; SystemMapPanel.tsx).
// Only nodes take part: sticky notes and texts are notes beside the flow, not steps in it.

export interface CheckNode {
  id: string;
  kind: 'node' | 'sticky' | 'text' | 'ref' | 'napkin';
}

export interface CheckEdge {
  from: string;
  to: string;
  kind: 'flow' | 'influence';
}

export interface MapGaps {
  /** The one node no flow comes into: where the flow starts. Shown, not a gap. */
  start: string[];
  /** The one node no flow leaves: where the flow ends. Shown, not a gap. */
  end: string[];
  /** Nodes no flow comes into, when there is more than one: a gap. */
  manyStarts: string[];
  /** Nodes no flow leaves, when there is more than one: a gap. */
  manyEnds: string[];
  /** Nodes with no line at all, of either kind: a gap. */
  alone: string[];
}

/** How many gaps (a single start and a single end are not gaps). */
export const gapCount = (gaps: MapGaps): number => gaps.manyStarts.length + gaps.manyEnds.length + gaps.alone.length;

/**
 * The flow's starts, ends and gaps. A flow has one start and one end: those are listed for the reader to see, not
 * counted. More than one start or end, and a node with no line at all, are gaps. A map with fewer than two nodes has
 * none to show (one node is a start and an end).
 */
export function mapGaps(nodes: CheckNode[], edges: CheckEdge[]): MapGaps {
  const steps = nodes.filter((node) => node.kind === 'node').map((node) => node.id);
  const gaps: MapGaps = { start: [], end: [], manyStarts: [], manyEnds: [], alone: [] };
  if (steps.length < 2) return gaps;
  const flow = edges.filter((edge) => edge.kind === 'flow' && edge.from !== edge.to);
  const noWayIn: string[] = [];
  const noWayOut: string[] = [];
  for (const id of steps) {
    if (!edges.some((edge) => edge.from === id || edge.to === id)) {
      gaps.alone.push(id);
      continue;
    }
    if (!flow.some((edge) => edge.to === id)) noWayIn.push(id);
    if (!flow.some((edge) => edge.from === id)) noWayOut.push(id);
  }
  if (noWayIn.length === 1) gaps.start = noWayIn;
  else gaps.manyStarts = noWayIn;
  if (noWayOut.length === 1) gaps.end = noWayOut;
  else gaps.manyEnds = noWayOut;
  return gaps;
}

/** A node and those one line away from it, either way, any kind of line. */
export function withNeighbours(id: string, edges: Array<{ from: string; to: string }>): Set<string> {
  const near = new Set([id]);
  for (const edge of edges) {
    if (edge.from === id) near.add(edge.to);
    if (edge.to === id) near.add(edge.from);
  }
  return near;
}
