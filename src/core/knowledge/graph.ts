import type { DatabaseSync } from 'node:sqlite';
import type { LessonUses } from '../../shared/lesson-map-layout.ts';
import { FIRST_VIEW, type GraphEdge, type GraphNode, type GraphNodeKind, type KnowledgeGraph } from '../../shared/graph.ts';
import type { CodeFile } from './code-read.ts';
import { cosine, type Embeddings } from './embeddings.ts';
import { meanNormalized, pca } from './vector-math.ts';

// The knowledge graph (知識圖譜): what connects to what. Nodes are lessons, wiki pages, system-map
// nodes, topics and scraps; edges are "same topic", "said to be related", "used in the same
// work" and "close in meaning". Positions are laid out once in 3D and kept, so the graph looks
// the same each time it opens.

export const MEANING_MIN = 0.55;
export const MEANING_TOP = 2;
/** More program files than this and each folder is one mark until it is opened. */
export const CODE_FOLD = 200;

export interface GraphSources {
  lessons(projectId: string): Array<{ id: string; claim: string; detail: string; topicId: string | null; relatesTo: string[]; uses?: LessonUses | null }>;
  wikiPages(projectId: string): Array<{ id: string; title: string; text: string; topicId: string | null; blockIds: string[] }>;
  mapNodes(projectId: string): Array<{ id: string; label: string; note: string; mapName: string; topicId: string | null }>;
  mapEdges(projectId: string): Array<{ from: string; to: string }>;
  topics(projectId: string): Array<{ id: string; name: string }>;
  scraps(projectId: string): Array<{ id: string; title: string; body: string; topics: string[] }>;
  /** Quests started from scraps: quest id → scrap ids. */
  launches(projectId: string): Map<string, string[]>;
  /** The titles of these quests; one that is gone is left out. */
  quests(questIds: string[]): Map<string, string>;
}

export interface GraphOptions {
  db: DatabaseSync;
  sources: GraphSources;
  embeddings: Embeddings | null;
  now?: () => number;
}

type Point = { x: number; y: number; z: number };

/** The sphere the graph sits in: max(140, ∛N × 70). */
export const sphereRadius = (count: number) => Math.max(140, Math.cbrt(Math.max(1, count)) * 70);

/** Point `index` of `count` spread evenly over a sphere: a Fibonacci sphere, turning by the golden angle each step. */
export function fibonacciSphere(index: number, count: number, radius: number): Point {
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const y = count <= 1 ? 0 : 1 - (index / (count - 1)) * 2;
  const ring = Math.sqrt(Math.max(0, 1 - y * y));
  const turn = index * goldenAngle;
  return { x: Math.cos(turn) * ring * radius, y: y * radius, z: Math.sin(turn) * ring * radius };
}

/** Each kind gathers in its own region: four kinds at the corners of a tetrahedron, topics in the middle. */
const KIND_CORNERS: Record<string, Point> = {
  lesson: { x: 1, y: 1, z: 1 },
  wiki: { x: -1, y: -1, z: 1 },
  mapnode: { x: -1, y: 1, z: -1 },
  scrap: { x: 1, y: -1, z: -1 },
  quest: { x: 0, y: -1.2, z: 0 },
  code: { x: 0, y: 1.6, z: 0 },
  topic: { x: 0, y: 0, z: 0 },
};
const kindOf = (id: string) => id.slice(0, id.indexOf(':'));

/**
 * Force-directed layout in 3D. `fixed` nodes do not move: nodes kept from before, and nodes placed
 * by their vectors. The others start on a Fibonacci sphere, drawn toward their kind's corner,
 * pushed apart by every node and pulled together by their edges.
 */
export function layout3d(ids: string[], edges: Array<{ from: string; to: string }>, start: Map<string, Point>, fixed: Set<string>, iterations = 220): Map<string, Point> {
  const radius = sphereRadius(ids.length);
  const points = new Map<string, Point>();
  const neighbours = new Map<string, string[]>();
  const present = new Set(ids);
  for (const edge of edges) {
    if (!present.has(edge.from) || !present.has(edge.to)) continue;
    neighbours.set(edge.from, [...(neighbours.get(edge.from) ?? []), edge.to]);
    neighbours.set(edge.to, [...(neighbours.get(edge.to) ?? []), edge.from]);
  }
  ids.forEach((id, index) => {
    const known = start.get(id);
    if (known) {
      points.set(id, { ...known });
      return;
    }
    // A new node among kept ones starts beside a neighbour that has a place; else on the sphere.
    const near = start.size > 0 ? (neighbours.get(id) ?? []).map((other) => start.get(other)).find(Boolean) : undefined;
    const base = fibonacciSphere(index, ids.length, near ? 30 : radius);
    points.set(id, near ? { x: near.x + base.x, y: near.y + base.y, z: near.z + base.z } : base);
  });
  const moving = ids.filter((id) => !fixed.has(id));
  if (moving.length === 0) return points;
  const ideal = Math.max(30, radius / Math.cbrt(Math.max(1, ids.length)));
  const list = ids.map((id) => points.get(id)!);
  const corner = (id: string) => {
    const unit = KIND_CORNERS[kindOf(id)] ?? KIND_CORNERS['topic']!;
    const scale = (radius * 0.55) / Math.sqrt(3);
    return { x: unit.x * scale, y: unit.y * scale, z: unit.z * scale };
  };
  for (let step = 0; step < iterations; step++) {
    const heat = 1 - step / iterations;
    const force = new Map<string, Point>(moving.map((id) => [id, { x: 0, y: 0, z: 0 }]));
    for (const id of moving) {
      const a = points.get(id)!;
      const f = force.get(id)!;
      // Every node pushes away; a far one hardly at all.
      for (const b of list) {
        if (b === a) continue;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dz = a.z - b.z;
        const d2 = dx * dx + dy * dy + dz * dz + 0.01;
        if (d2 > ideal * ideal * 36) continue;
        const push = (ideal * ideal) / d2;
        f.x += dx * push * 0.05;
        f.y += dy * push * 0.05;
        f.z += dz * push * 0.05;
      }
      // Neighbours pull together.
      for (const other of neighbours.get(id) ?? []) {
        const b = points.get(other)!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.01;
        const pull = (d - ideal) / d;
        f.x += dx * pull * 0.08;
        f.y += dy * pull * 0.08;
        f.z += dz * pull * 0.08;
      }
      // Each kind drifts toward its own corner.
      const home = corner(id);
      f.x += (home.x - a.x) * 0.01;
      f.y += (home.y - a.y) * 0.01;
      f.z += (home.z - a.z) * 0.01;
    }
    const limit = ideal * 0.5 * heat + 1;
    for (const id of moving) {
      const a = points.get(id)!;
      const f = force.get(id)!;
      const length = Math.sqrt(f.x * f.x + f.y * f.y + f.z * f.z);
      const scale = length > limit ? limit / length : 1;
      a.x += f.x * scale;
      a.y += f.y * scale;
      a.z += f.z * scale;
    }
  }
  return points;
}

/** How far apart two nodes are at the least, as seen when the graph is opened. */
export const APART = 42;

/**
 * Moves nodes that would lie over one another, as seen when the graph is opened, away from each other. Only `movable`
 * ones move, only across the view. Deterministic.
 */
export function pushApart(points: Map<string, Point>, movable: ReadonlySet<string>): void {
  const [cy, sy, cp, sp] = [Math.cos(FIRST_VIEW.yaw), Math.sin(FIRST_VIEW.yaw), Math.cos(FIRST_VIEW.pitch), Math.sin(FIRST_VIEW.pitch)];
  const ids = [...points.keys()];
  const flat = ids.map((id) => {
    const p = points.get(id)!;
    return { u: p.x * cy - p.z * sy, v: p.y * cp - (p.x * sy + p.z * cy) * sp, du: 0, dv: 0, free: movable.has(id) };
  });
  for (let round = 0; round < 300; round++) {
    // Only the ones in the squares around a node can be too close to it.
    const squares = new Map<string, number[]>();
    flat.forEach((one, at) => {
      const key = `${Math.floor(one.u / APART)},${Math.floor(one.v / APART)}`;
      squares.set(key, [...(squares.get(key) ?? []), at]);
    });
    let moved = false;
    flat.forEach((a, at) => {
      const [cu, cv] = [Math.floor(a.u / APART), Math.floor(a.v / APART)];
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const other of squares.get(`${cu + i},${cv + j}`) ?? []) {
            const b = flat[other]!;
            if (other <= at || (!a.free && !b.free)) continue;
            let u = b.u - a.u;
            let v = b.v - a.v;
            let far = Math.hypot(u, v);
            if (far >= APART) continue;
            if (far < 0.01) {
              // On the very same spot: each pair its own way out.
              u = Math.cos(other * 2.4) * 0.01;
              v = Math.sin(other * 2.4) * 0.01;
              far = 0.01;
            }
            const push = ((APART + 0.5 - far) / far) * (a.free && b.free ? 0.5 : 1);
            if (a.free) [a.u, a.v, a.du, a.dv] = [a.u - u * push, a.v - v * push, a.du - u * push, a.dv - v * push];
            if (b.free) [b.u, b.v, b.du, b.dv] = [b.u + u * push, b.v + v * push, b.du + u * push, b.dv + v * push];
            moved = true;
          }
        }
      }
    });
    if (!moved) break;
  }
  flat.forEach(({ du, dv }, at) => {
    const p = points.get(ids[at]!)!;
    if (du !== 0 || dv !== 0) points.set(ids[at]!, { x: p.x + du * cy - dv * sy * sp, y: p.y + dv * cp, z: p.z - du * sy - dv * cy * sp });
  });
}

/** Nodes with vectors: their first three principal components, scaled to the sphere. */
export function vectorPlaces(vectors: Map<string, Float32Array>, radius: number): Map<string, Point> {
  const ids = [...vectors.keys()];
  const places = new Map<string, Point>();
  if (ids.length < 4) return places;
  const { coords } = pca(ids.map((id) => vectors.get(id)!), vectors.get(ids[0]!)!.length, 3);
  const reach = Math.max(...coords.flat().map(Math.abs)) || 1;
  ids.forEach((id, index) => {
    const [x = 0, y = 0, z = 0] = coords[index]!;
    places.set(id, { x: (x / reach) * radius, y: (y / reach) * radius, z: (z / reach) * radius });
  });
  return places;
}

export class Graph {
  #o: GraphOptions;
  #db: DatabaseSync;

  constructor(options: GraphOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  /** "Used in work": a member pulled this while holding a quest. */
  recordUse(questId: string, projectId: string, entity: string, entityId: string): void {
    this.#db
      .prepare('INSERT INTO knowledge_uses (quest_id, project_id, entity, entity_id, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(questId, projectId, entity, entityId, new Date(this.#o.now?.() ?? Date.now()).toISOString());
  }

  /** Nodes and edges as they are now, with kept positions; new nodes get places and are kept too. */
  graph(projectId: string, options: { relayout?: boolean; code?: CodeFile[]; openFolders?: ReadonlySet<string> } = {}): KnowledgeGraph {
    const s = this.#o.sources;
    const nodes: GraphNode[] = [];
    const add = (id: string, kind: GraphNodeKind, label: string, text: string) => nodes.push({ id, kind, label: label.slice(0, 120) || '…', text, x: 0, y: 0, z: 0 });
    const topics = s.topics(projectId);
    const topicByName = new Map(topics.map((topic) => [topic.name.toLowerCase(), topic.id]));
    for (const topic of topics) add(`topic:${topic.id}`, 'topic', topic.name, '');
    const lessons = s.lessons(projectId);
    for (const lesson of lessons) {
      add(`lesson:${lesson.id}`, 'lesson', lesson.claim, lesson.detail);
      if (lesson.uses) nodes.at(-1)!.uses = lesson.uses;
    }
    const pages = s.wikiPages(projectId);
    for (const page of pages) add(`wiki:${page.id}`, 'wiki', page.title, page.text);
    const mapNodes = s.mapNodes(projectId);
    for (const node of mapNodes) add(`mapnode:${node.id}`, 'mapnode', node.label, [node.mapName, node.note].filter(Boolean).join('\n'));
    const scraps = s.scraps(projectId);
    for (const scrap of scraps) add(`scrap:${scrap.id}`, 'scrap', scrap.title, scrap.body);
    // Quests that used something kept (5-2): the scraps they started from, and what was pulled while doing them.
    const uses = this.#db.prepare('SELECT quest_id, entity, entity_id FROM knowledge_uses WHERE project_id = ? ORDER BY at').all(projectId) as Array<{ quest_id: string; entity: string; entity_id: string }>;
    const byQuest = new Map<string, string[]>();
    for (const use of uses) byQuest.set(use.quest_id, [...(byQuest.get(use.quest_id) ?? []), `${use.entity === 'wiki_page' ? 'wiki' : use.entity}:${use.entity_id}`]);
    const titles = s.quests([...byQuest.keys()]);
    const things = new Set(nodes.map((node) => node.id));
    for (const [questId, used] of byQuest) {
      if (!titles.has(questId) || !used.some((id) => things.has(id))) byQuest.delete(questId);
      else add(`quest:${questId}`, 'quest', titles.get(questId)!, '');
    }
    // The code layer (priority 9): a mark for each file, or, when there are many, for each folder not opened.
    const codeNode = new Map<string, string>();
    for (const [id, files] of codeMarks(options.code ?? [], options.openFolders ?? new Set())) {
      const one = files.length === 1 && !id.startsWith('code:/') ? files[0]! : null;
      const label = one ? one.path.split('/').at(-1)! : id.slice('code:/'.length);
      nodes.push({
        id,
        kind: 'code',
        label: label.slice(0, 120) || '/',
        text: '',
        x: 0,
        y: 0,
        z: 0,
        ...(one ? { code: { functions: one.functions, calls: one.uses.flatMap((use) => (use.names.length > 0 ? use.names.map((name) => ({ path: use.path, name })) : [{ path: use.path, name: use.path.split('/').at(-1)! }])) } } : { folder: { path: id.slice('code:/'.length), files: files.length } }),
      });
      for (const file of files) codeNode.set(file.path, id);
    }
    const known = new Set(nodes.map((node) => node.id));

    const edges: GraphEdge[] = [];
    const seen = new Set<string>();
    const link = (from: string, to: string, kind: GraphEdge['kind'], score?: number) => {
      if (from === to || !known.has(from) || !known.has(to)) return;
      const key = [from, to].sort().join('|') + kind;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ from, to, kind, ...(score === undefined ? {} : { score: Math.round(score * 1000) / 1000 }) });
    };
    // Same topic: the topic node to each thing on it.
    for (const lesson of lessons) if (lesson.topicId) link(`topic:${lesson.topicId}`, `lesson:${lesson.id}`, 'topic');
    for (const page of pages) if (page.topicId) link(`topic:${page.topicId}`, `wiki:${page.id}`, 'topic');
    for (const node of mapNodes) if (node.topicId) link(`topic:${node.topicId}`, `mapnode:${node.id}`, 'topic');
    for (const scrap of scraps) for (const name of scrap.topics) {
      const topicId = topicByName.get(name.toLowerCase());
      if (topicId) link(`topic:${topicId}`, `scrap:${scrap.id}`, 'topic');
    }
    // Said to be related.
    for (const lesson of lessons) for (const other of lesson.relatesTo) link(`lesson:${lesson.id}`, `lesson:${other}`, 'explicit');
    for (const edge of s.mapEdges(projectId)) link(`mapnode:${edge.from}`, `mapnode:${edge.to}`, 'explicit');
    // Used in the same work: the scraps a quest started from, and what was pulled while doing it.
    const launches = s.launches(projectId);
    for (const [questId, used] of byQuest) for (const id of [...(launches.get(questId) ?? []).map((scrapId) => `scrap:${scrapId}`), ...used]) link(`quest:${questId}`, id, 'work');
    // Files that call or use one another, and lessons that name a file.
    for (const file of options.code ?? []) for (const use of file.uses) if (codeNode.has(use.path)) link(codeNode.get(file.path)!, codeNode.get(use.path)!, 'code');
    if (codeNode.size > 0) {
      const byName = new Map<string, string[]>();
      for (const file of codeNode.keys()) byName.set(file.split('/').at(-1)!.toLowerCase(), [...(byName.get(file.split('/').at(-1)!.toLowerCase()) ?? []), file]);
      for (const lesson of lessons) {
        const said = `${lesson.claim}\n${lesson.detail}`.toLowerCase();
        for (const name of new Set(said.match(/[a-z0-9_.-]+\.(?:tsx?|jsx?|mjs|cjs|cs|py|gd)(?![a-z0-9])/g) ?? [])) {
          const files = byName.get(name) ?? [];
          // Several files with that name: the one whose path is written out, or it is not known which.
          const meant = files.length === 1 ? files : files.filter((file) => said.includes(file.toLowerCase()));
          for (const file of meant) link(`lesson:${lesson.id}`, codeNode.get(file)!, 'explicit');
        }
      }
    }
    // Close in meaning: each node's best 2 at cosine >= 0.55 (only with a model).
    const vectors = this.nodeVectors(projectId, lessons, pages, scraps);
    for (const edge of nearestPairs(vectors)) link(edge.from, edge.to, 'meaning', edge.score);

    // Places: kept ones stay; new ones settle among them.
    const kept = new Map<string, Point>();
    if (!options.relayout) {
      for (const row of this.#db.prepare('SELECT node_id, x, y, z FROM graph_positions WHERE project_id = ?').all(projectId) as Array<{ node_id: string; x: number; y: number; z: number }>) kept.set(row.node_id, { x: row.x, y: row.y, z: row.z });
    }
    const ids = nodes.map((node) => node.id);
    const fresh = ids.filter((id) => !kept.has(id));
    let points = new Map<string, Point>(ids.filter((id) => kept.has(id)).map((id) => [id, kept.get(id)!]));
    if (fresh.length > 0) {
      // Nodes with vectors are placed by them and do not move: on a first layout by their principal
      // components; later, beside the kept node they are closest to in meaning.
      const start = new Map(kept);
      const fixed = new Set(ids.filter((id) => kept.has(id)));
      if (kept.size === 0) {
        for (const [id, place] of vectorPlaces(vectors, sphereRadius(ids.length))) {
          start.set(id, place);
          fixed.add(id);
        }
      } else {
        for (const id of fresh) {
          const vector = vectors.get(id);
          if (!vector) continue;
          let best: { id: string; score: number } | null = null;
          for (const other of kept.keys()) {
            const otherVector = vectors.get(other);
            if (!otherVector) continue;
            const score = cosine(vector, otherVector);
            if (!best || score > best.score) best = { id: other, score };
          }
          if (!best) continue;
          const near = kept.get(best.id)!;
          const offset = fibonacciSphere(fresh.indexOf(id), fresh.length, 25);
          start.set(id, { x: near.x + offset.x, y: near.y + offset.y, z: near.z + offset.z });
          fixed.add(id);
        }
      }
      points = layout3d(ids, edges, start, fixed, kept.size === 0 ? 220 : 80);
      pushApart(points, new Set(fresh));
      const save = this.#db.prepare('INSERT INTO graph_positions (project_id, node_id, x, y, z) VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_id, node_id) DO UPDATE SET x = excluded.x, y = excluded.y, z = excluded.z');
      if (options.relayout) this.#db.prepare('DELETE FROM graph_positions WHERE project_id = ?').run(projectId);
      for (const id of fresh) {
        const point = points.get(id)!;
        save.run(projectId, id, point.x, point.y, point.z);
      }
    }
    for (const node of nodes) Object.assign(node, points.get(node.id));
    return { projectId, nodes, edges, meaningReady: this.#o.embeddings?.ready ?? false, meaningMin: MEANING_MIN, meaningTop: MEANING_TOP };
  }

  /** One vector per node that has any (lessons, scraps, and wiki pages as the mean of their blocks). */
  nodeVectors(projectId: string, lessons: Array<{ id: string }>, pages: Array<{ id: string; blockIds: string[] }>, scraps: Array<{ id: string }>): Map<string, Float32Array> {
    const embeddings = this.#o.embeddings;
    if (!embeddings) return new Map();
    const raw = embeddings.vectorsOf(projectId, ['lesson', 'scrap', 'wiki_block']);
    const vectors = new Map<string, Float32Array>();
    for (const lesson of lessons) if (raw.has(`lesson:${lesson.id}`)) vectors.set(`lesson:${lesson.id}`, raw.get(`lesson:${lesson.id}`)!);
    for (const scrap of scraps) if (raw.has(`scrap:${scrap.id}`)) vectors.set(`scrap:${scrap.id}`, raw.get(`scrap:${scrap.id}`)!);
    // A wiki page is the mean of its blocks.
    for (const page of pages) {
      const blocks = page.blockIds.map((blockId) => raw.get(`wiki_block:${blockId}`)).filter((vector): vector is Float32Array => vector !== undefined);
      if (blocks.length > 0) vectors.set(`wiki:${page.id}`, meanNormalized(blocks));
    }
    return vectors;
  }
}

/** The marks of the code layer: an ID each, and the files it stands for. A folder's ID is "code:/" and its path. */
export function codeMarks(files: CodeFile[], open: ReadonlySet<string>): Map<string, CodeFile[]> {
  const marks = new Map<string, CodeFile[]>();
  const fold = files.length > CODE_FOLD;
  for (const file of files) {
    const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    const id = fold && !open.has(folder) ? `code:/${folder}` : `code:${file.path}`;
    marks.set(id, [...(marks.get(id) ?? []), file]);
  }
  return marks;
}

/** For each vector, its best MEANING_TOP others at cosine >= MEANING_MIN (pairs, each once). */
export function nearestPairs(vectors: Map<string, Float32Array>): Array<{ from: string; to: string; score: number }> {
  const entries = [...vectors];
  const pairs = new Map<string, { from: string; to: string; score: number }>();
  for (const [id, vector] of entries) {
    const best = entries
      .filter(([other]) => other !== id)
      .map(([other, otherVector]) => ({ other, score: cosine(vector, otherVector) }))
      .filter((candidate) => candidate.score >= MEANING_MIN)
      .sort((a, b) => b.score - a.score || (a.other < b.other ? -1 : 1))
      .slice(0, MEANING_TOP);
    for (const { other, score } of best) {
      const key = [id, other].sort().join('|');
      if (!pairs.has(key)) pairs.set(key, { from: id, to: other, score });
    }
  }
  return [...pairs.values()];
}
