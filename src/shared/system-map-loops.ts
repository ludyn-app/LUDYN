// Feedback loops on a system map. A loop is a strongly connected part of the map (every node in it reaches every other
// along the arrows). The map reads left to right, so in a loop the edges that point back (to a node not to the right of
// where they start) are drawn as arcs over the top. A loop with influence edges is reinforcing when the number of
// negative ones is even and balancing when it is odd (the usual way of reading causal loops); a loop of flow edges only
// is just a loop.

export interface LoopEdge {
  id: string;
  from: string;
  to: string;
  kind: 'flow' | 'influence';
  sign: '' | '+' | '-';
}

export interface Loop {
  /** The nodes in the loop. */
  nodes: string[];
  /** Every edge inside it. */
  edges: string[];
  /** The edges drawn over the top: those pointing back, right to left. */
  back: string[];
  kind: 'reinforcing' | 'balancing' | 'loop';
}

/** Tarjan's strongly connected components, iteratively (a long chain must not run out of stack). */
function components(nodes: string[], edges: LoopEdge[]): string[][] {
  const next = new Map<string, string[]>(nodes.map((node) => [node, []]));
  for (const edge of edges) if (next.has(edge.from) && next.has(edge.to)) next.get(edge.from)!.push(edge.to);
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  for (const start of nodes) {
    if (index.has(start)) continue;
    const work: Array<{ node: string; at: number }> = [{ node: start, at: 0 }];
    index.set(start, counter);
    low.set(start, counter++);
    stack.push(start);
    onStack.add(start);
    while (work.length > 0) {
      const top = work[work.length - 1]!;
      const targets = next.get(top.node)!;
      if (top.at < targets.length) {
        const target = targets[top.at++]!;
        if (!index.has(target)) {
          index.set(target, counter);
          low.set(target, counter++);
          stack.push(target);
          onStack.add(target);
          work.push({ node: target, at: 0 });
        } else if (onStack.has(target)) {
          low.set(top.node, Math.min(low.get(top.node)!, index.get(target)!));
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1]!.node;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.node)!));
      }
      if (low.get(top.node) === index.get(top.node)) {
        const part: string[] = [];
        let node: string;
        do {
          node = stack.pop()!;
          onStack.delete(node);
          part.push(node);
        } while (node !== top.node);
        out.push(part);
      }
    }
  }
  return out;
}

/**
 * The loops of a map. `x` is each node's left edge as drawn; an edge inside a loop that does not go to the right is a
 * back edge. If none does (nodes not arranged yet), the edge into the leftmost node is taken, so every loop has one.
 */
export function findLoops(nodes: Array<{ id: string; x: number }>, edges: LoopEdge[]): Loop[] {
  const xOf = new Map(nodes.map((node) => [node.id, node.x]));
  const loops: Loop[] = [];
  for (const part of components(nodes.map((node) => node.id), edges)) {
    const inside = new Set(part);
    const own = edges.filter((edge) => inside.has(edge.from) && inside.has(edge.to));
    if (part.length < 2 && !own.some((edge) => edge.from === edge.to)) continue;
    let back = own.filter((edge) => (xOf.get(edge.to) ?? 0) <= (xOf.get(edge.from) ?? 0)).map((edge) => edge.id);
    if (back.length === 0) {
      const leftmost = [...part].sort((a, b) => (xOf.get(a) ?? 0) - (xOf.get(b) ?? 0))[0];
      back = own.filter((edge) => edge.to === leftmost).map((edge) => edge.id).slice(0, 1);
    }
    const influence = own.filter((edge) => edge.kind === 'influence');
    const negatives = influence.filter((edge) => edge.sign === '-').length;
    loops.push({
      nodes: part,
      edges: own.map((edge) => edge.id),
      back,
      kind: influence.length === 0 ? 'loop' : negatives % 2 === 0 ? 'reinforcing' : 'balancing',
    });
  }
  return loops;
}
