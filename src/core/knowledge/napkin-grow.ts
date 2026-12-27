import { randomBytes } from 'node:crypto';
import type { CliId } from '../../shared/api-types.ts';
import { arrange } from '../../shared/system-map-layout.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { JsonSchema, SideSeatRun } from './side-seat.ts';

// A system map grown from a napkin: a side seat reads the napkin as text and proposes a map; the person looks at it and
// makes it or not. The proposal is kept only in memory (closing LUDYN loses it, as the draft says). The seat is given
// the writing, the shapes and the arrows, never the members' notes that are not adopted. Its answer is checked before
// it is shown: lengths, keys, and edges that join keys.

/** At most this much in a grown map (the draft's numbers); the lengths are the map's own (system-maps.ts). */
export const GROW_LIMITS = { nodes: 40, edges: 80, name: 80, label: 80, note: 1000 };
const GROW_TIMEOUT_MS = 5 * 60_000;
const GROW_CLIS: CliId[] = ['claude-code', 'codex'];

export interface Grown {
  name: string;
  nodes: Array<{ key: string; label: string; note: string | null }>;
  edges: Array<{ from: string; to: string; kind: string; sign: string | null }>;
}

export const GROW_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'nodes', 'edges'],
  properties: {
    name: { type: 'string' },
    nodes: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['key', 'label', 'note'], properties: { key: { type: 'string' }, label: { type: 'string' }, note: { type: ['string', 'null'] } } },
    },
    edges: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['from', 'to', 'kind', 'sign'], properties: { from: { type: 'string' }, to: { type: 'string' }, kind: { type: 'string' }, sign: { type: ['string', 'null'] } } },
    },
  },
};

const length = (text: string) => [...text].length;

/** What is wrong with an answer that fits the shape, asked again like a shape problem; null when it can be made. */
export function growProblem(output: unknown): string | null {
  const grown = output as Grown;
  const name = grown.name.trim();
  if (name === '' || length(name) > GROW_LIMITS.name) return `name must be 1 to ${GROW_LIMITS.name} characters`;
  if (grown.nodes.length === 0 || grown.nodes.length > GROW_LIMITS.nodes) return `nodes must be 1 to ${GROW_LIMITS.nodes}`;
  if (grown.edges.length > GROW_LIMITS.edges) return `edges must be at most ${GROW_LIMITS.edges}`;
  const keys = new Set<string>();
  for (const node of grown.nodes) {
    if (keys.has(node.key)) return `the key "${node.key}" is used twice`;
    keys.add(node.key);
    if (node.label.trim() === '' || length(node.label.trim()) > GROW_LIMITS.label) return `the label of "${node.key}" must be 1 to ${GROW_LIMITS.label} characters`;
    if (node.note !== null && length(node.note) > GROW_LIMITS.note) return `the note of "${node.key}" must be at most ${GROW_LIMITS.note} characters`;
  }
  for (const edge of grown.edges) {
    if (!keys.has(edge.from) || !keys.has(edge.to)) return `the edge ${edge.from} → ${edge.to} must join two keys of your nodes`;
    if (edge.kind !== 'flow' && edge.kind !== 'influence') return `kind is "flow" or "influence", not "${edge.kind}"`;
    if (edge.sign !== null && edge.sign !== '+' && edge.sign !== '-') return `sign is "+", "-" or null, not "${edge.sign}"`;
  }
  return null;
}

/** The prompt: the napkin as text, the rules of the answer. */
export function growPrompt(input: { title: string; texts: unknown[]; shapes: unknown[]; arrows: unknown[] }): string {
  return [
    'You are reading a napkin (a quick drawing the person made in LUDYN), given as text, and proposing a system map from it: the boxes and their words become nodes, the arrows become edges. Propose only; you change nothing yourself and you must not edit any file.',
    `The answer: "name" is the map's name (at most ${GROW_LIMITS.name} characters); "nodes" are 1 to ${GROW_LIMITS.nodes}, each with a "key" no other node has, a "label" of at most ${GROW_LIMITS.label} characters and a "note" of at most ${GROW_LIMITS.note} characters or null; "edges" are at most ${GROW_LIMITS.edges}, each joining two keys of your nodes ("from", "to"), with "kind" "flow" (what comes next) or "influence" (what affects what), and "sign" "+" or "-" for an influence, else null.`,
    'Write the name, the labels and the notes in the language of the napkin.',
    '[[LUDYN side seat: napkin.grow]]',
    '<<<INPUT',
    JSON.stringify(input),
    'INPUT>>>',
  ].join('\n\n');
}

interface Grow {
  id: string;
  napkinId: string;
  projectId: string;
  cli: CliId;
  state: 'running' | 'ready' | 'failed' | 'stopped' | 'built';
  error: string | null;
  grown: Grown | null;
  mapId: string | null;
  stop: AbortController;
}

export interface NapkinGrowsOptions {
  run(input: { cli: CliId; folder: string; prompt: string; schema: JsonSchema; timeoutMs: number; signal?: AbortSignal; check?: (output: unknown) => string | null }): Promise<SideSeatRun>;
  /** The napkin as text, without the members' notes; throws when there is no such napkin. */
  napkin(napkinId: string): { projectId: string; title: string; texts: unknown[]; shapes: unknown[]; arrows: unknown[] };
  projectFolder(projectId: string): string | undefined;
  /** A new map, made by the person, with these operations as its first change; its id. Nothing is left when it fails. */
  makeMap(projectId: string, name: string, ops: Array<Record<string, unknown>>): string;
}

export class NapkinGrows {
  #o: NapkinGrowsOptions;
  #grows = new Map<string, Grow>();

  constructor(options: NapkinGrowsOptions) {
    this.#o = options;
  }

  #view(grow: Grow) {
    return { id: grow.id, napkinId: grow.napkinId, cli: grow.cli, state: grow.state, error: grow.error, grown: grow.grown, mapId: grow.mapId };
  }

  #grow(growId: string): Grow {
    const grow = this.#grows.get(growId);
    if (!grow) throw notFound('grow_not_found', 'No such proposal (it is kept only until LUDYN closes).');
    return grow;
  }

  /** Starts a side seat on the napkin: { cli: 'claude-code' | 'codex' }. One at a time per napkin. */
  start(napkinId: string, input: Record<string, unknown>) {
    const cli = String(input['cli'] ?? '') as CliId;
    if (!GROW_CLIS.includes(cli)) throw unprocessable('invalid_cli', 'cli is claude-code or codex.');
    const napkin = this.#o.napkin(napkinId);
    if ([...this.#grows.values()].some((one) => one.napkinId === napkinId && one.state === 'running')) throw conflict('already_growing', 'A map is already being grown from this napkin.');
    // Checked before the proposal is kept: a refusal must not leave one "running" that blocks the napkin.
    const folder = this.#o.projectFolder(napkin.projectId);
    if (!folder) throw notFound('project_not_found', 'No such project.');
    const grow: Grow = { id: `ngr_${randomBytes(8).toString('hex')}`, napkinId, projectId: napkin.projectId, cli, state: 'running', error: null, grown: null, mapId: null, stop: new AbortController() };
    this.#grows.set(grow.id, grow);
    const prompt = growPrompt({ title: napkin.title, texts: napkin.texts, shapes: napkin.shapes, arrows: napkin.arrows });
    void this.#o
      .run({ cli, folder, prompt, schema: GROW_SCHEMA, timeoutMs: GROW_TIMEOUT_MS, signal: grow.stop.signal, check: growProblem })
      .catch((error): SideSeatRun => ({ ok: false, output: null, prompts: [prompt], attempts: 1, error: error instanceof Error ? error.message : String(error), touchedProject: false, engine: cli, ms: 0 }))
      .then((run) => {
        if (grow.state !== 'running') return;
        if (run.ok) {
          grow.grown = run.output as Grown;
          grow.state = 'ready';
        } else {
          grow.error = run.error ?? 'failed';
          grow.state = 'failed';
        }
      });
    return this.#view(grow);
  }

  get(growId: string) {
    return this.#view(this.#grow(growId));
  }

  stop(growId: string) {
    const grow = this.#grow(growId);
    if (grow.state === 'running') {
      grow.state = 'stopped';
      grow.stop.abort();
    }
    return this.#view(grow);
  }

  /** "Make the system map": a new map with every node and edge in one change by the person, arranged; its id. */
  build(growId: string): { mapId: string } {
    const grow = this.#grow(growId);
    if (grow.state !== 'ready' || !grow.grown) throw conflict('grow_not_ready', 'There is no proposal to make yet.');
    const grown = grow.grown;
    const edges = grown.edges.map((edge) => ({ from: edge.from, to: edge.to }));
    const places = arrange(grown.nodes.map((node) => ({ id: node.key, label: node.label.trim(), pinned: false, x: null, y: null })), edges);
    const ops = [
      ...grown.nodes.map((node) => ({ op: 'add_node', ref: `n:${node.key}`, label: node.label.trim(), note: node.note ?? '', x: places[node.key]!.x, y: places[node.key]!.y })),
      ...grown.edges.map((edge) => ({ op: 'add_edge', from: `n:${edge.from}`, to: `n:${edge.to}`, kind: edge.kind, sign: edge.kind === 'influence' ? (edge.sign ?? '') : '' })),
    ];
    grow.mapId = this.#o.makeMap(grow.projectId, grown.name.trim(), ops);
    grow.state = 'built';
    return { mapId: grow.mapId };
  }

  /** "No thanks": the proposal is dropped (a run still going is stopped). */
  discard(growId: string): void {
    const grow = this.#grow(growId);
    grow.stop.abort();
    this.#grows.delete(growId);
  }
}
