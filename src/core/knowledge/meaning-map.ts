import type { DatabaseSync } from 'node:sqlite';
import type { MeaningMapData, Point } from '../../shared/lesson-map-layout.ts';
import { cosine, SPACE, type Embeddings } from './embeddings.ts';
import { pca } from './vector-math.ts';

// The lesson map laid out by meaning: each lesson's vector brought down to the plane. A place once kept never moves;
// a new lesson goes beside the ones it is closest to. The closest are worked out from the vectors themselves, never
// from distances on the plane.

const KIND = 'meaning';
/** Which vectors the kept places came from: other vectors (another model) are laid out anew. */
const SPACE_KIND = 'meaning-space';
const SPACING = 26;
const NEIGHBOURS = 4;
const STEPS = 120;
const SETTLE_UP_TO = 800;

const round = (point: Point): Point => ({ x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 });

/** A free spot near a point: the next one on a spiral no other point is too close to. */
function freeSpot(at: Point, taken: Point[]): Point {
  for (let index = 0; index < 5000; index++) {
    const turn = index * Math.PI * (3 - Math.sqrt(5));
    const reach = SPACING * 0.6 * Math.sqrt(index);
    const spot = { x: at.x + Math.cos(turn) * reach, y: at.y + Math.sin(turn) * reach };
    if (taken.every((other) => Math.hypot(other.x - spot.x, other.y - spot.y) >= SPACING * 0.8)) return spot;
  }
  return at;
}

/** Places for the vectors that have none. `kept` stay exactly where they are. Deterministic. */
export function meaningLayout(vectors: Map<string, Float32Array>, kept: Map<string, Point>): Map<string, Point> {
  const ids = [...vectors.keys()].sort();
  const fresh = ids.filter((id) => !kept.has(id));
  const places = new Map([...kept].map(([id, point]) => [id, { ...point }]));
  if (fresh.length === 0) return places;
  const anchors = ids.filter((id) => kept.has(id));
  if (anchors.length > 0) {
    for (const id of fresh) {
      // The middle of the three closest with a place, the closest counting most.
      const near = [...places.keys()].filter((other) => vectors.has(other)).map((other) => ({ other, score: cosine(vectors.get(id)!, vectors.get(other)!) })).sort((a, b) => b.score - a.score || (a.other < b.other ? -1 : 1)).slice(0, 3);
      const weights = near.map(({ score }, index) => Math.max(0.01, score) / (index + 1));
      const sum = weights.reduce((total, weight) => total + weight, 0);
      const middle = near.reduce((point, { other }, index) => ({ x: point.x + (places.get(other)!.x * weights[index]!) / sum, y: point.y + (places.get(other)!.y * weights[index]!) / sum }), { x: 0, y: 0 });
      places.set(id, round(freeSpot(middle, [...places.values()])));
    }
    return places;
  }
  // The first layout: the two directions the lessons differ most in, then close ones drawn together.
  const reach = SPACING * Math.sqrt(ids.length) * 1.6;
  const points: Point[] = [];
  if (ids.length < 4) ids.forEach((_, index) => points.push({ x: Math.cos((index * 2 * Math.PI) / ids.length) * reach * 0.5, y: Math.sin((index * 2 * Math.PI) / ids.length) * reach * 0.5 }));
  else {
    const { coords } = pca(ids.map((id) => vectors.get(id)!), vectors.get(ids[0]!)!.length, 2);
    const most = Math.max(...coords.flat().map(Math.abs)) || 1;
    for (const [x = 0, y = 0] of coords) points.push({ x: (x / most) * reach, y: (y / most) * reach });
  }
  if (ids.length >= 4 && ids.length <= SETTLE_UP_TO) {
    const near = ids.map((id, at) =>
      ids
        .map((other, index) => ({ index, score: index === at ? -2 : cosine(vectors.get(id)!, vectors.get(other)!) }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, NEIGHBOURS)
        .filter(({ score }) => score > 0),
    );
    for (let step = 0; step < STEPS; step++) {
      const heat = 1 - step / STEPS;
      const moves = points.map(() => ({ x: 0, y: 0 }));
      for (let a = 0; a < points.length; a++) {
        for (const { index, score } of near[a]!) {
          const pull = 0.06 * score;
          moves[a]!.x += (points[index]!.x - points[a]!.x) * pull;
          moves[a]!.y += (points[index]!.y - points[a]!.y) * pull;
        }
        for (let b = 0; b < points.length; b++) {
          if (a === b) continue;
          const dx = points[a]!.x - points[b]!.x;
          const dy = points[a]!.y - points[b]!.y;
          const d2 = dx * dx + dy * dy + 0.01;
          if (d2 > SPACING * SPACING * 9) continue;
          const push = (SPACING * SPACING) / d2;
          moves[a]!.x += dx * push * 0.08;
          moves[a]!.y += dy * push * 0.08;
        }
      }
      points.forEach((point, index) => {
        const { x, y } = moves[index]!;
        const length = Math.hypot(x, y);
        const limit = SPACING * heat + 0.5;
        const scale = length > limit ? limit / length : 1;
        point.x += x * scale;
        point.y += y * scale;
      });
    }
  }
  const taken: Point[] = [];
  ids.forEach((id, index) => {
    const spot = round(freeSpot(points[index]!, taken));
    taken.push(spot);
    places.set(id, spot);
  });
  return places;
}

export interface MeaningMapOptions {
  db: DatabaseSync;
  embeddings: Embeddings;
  /** The lessons the map shows. */
  lessons(projectId: string): Array<{ id: string }>;
}

export class MeaningMap {
  #o: MeaningMapOptions;

  constructor(options: MeaningMapOptions) {
    this.#o = options;
  }

  #vectors(projectId: string): Map<string, Float32Array> {
    const all = this.#o.embeddings.vectorsOf(projectId, ['lesson']);
    const vectors = new Map<string, Float32Array>();
    for (const { id } of this.#o.lessons(projectId)) {
      const vector = all.get(`lesson:${id}`);
      if (vector) vectors.set(id, vector);
    }
    return vectors;
  }

  data(projectId: string): MeaningMapData {
    const { db, embeddings } = this.#o;
    const vectors = this.#vectors(projectId);
    const ready = embeddings.ready || vectors.size > 0;
    const waiting = this.#o.lessons(projectId).length - vectors.size;
    const same = db.prepare('SELECT 1 FROM lesson_map_places WHERE project_id = ? AND kind = ? AND key = ?').get(projectId, SPACE_KIND, SPACE) !== undefined;
    const kept = new Map<string, Point>();
    if (same) {
      for (const row of db.prepare('SELECT key, x, y FROM lesson_map_places WHERE project_id = ? AND kind = ?').all(projectId, KIND) as Array<{ key: string; x: number; y: number }>) {
        // A lesson whose vector is being worked out anew (it was edited) keeps its place.
        kept.set(row.key, { x: row.x, y: row.y });
      }
    }
    const places = meaningLayout(vectors, kept);
    // The first layout is kept once every lesson has a vector: laid out from the first few only, the rest would be squeezed in
    // among them for ever. Until then it is worked out anew as they come.
    if (vectors.size > 0 && (kept.size > 0 || waiting === 0)) {
      if (!same) {
        db.prepare('DELETE FROM lesson_map_places WHERE project_id = ? AND kind IN (?, ?)').run(projectId, KIND, SPACE_KIND);
        db.prepare('INSERT INTO lesson_map_places (project_id, kind, key, x, y) VALUES (?, ?, ?, 0, 0)').run(projectId, SPACE_KIND, SPACE);
      }
      const keep = db.prepare('INSERT OR IGNORE INTO lesson_map_places (project_id, kind, key, x, y) VALUES (?, ?, ?, ?, ?)');
      for (const id of vectors.keys()) if (!kept.has(id)) keep.run(projectId, KIND, id, places.get(id)!.x, places.get(id)!.y);
    }
    return { ready, waiting: ready ? waiting : 0, points: Object.fromEntries([...vectors.keys()].map((id) => [id, places.get(id)!])) };
  }

  /** The lessons closest in meaning to one, by the vectors themselves. */
  nearest(projectId: string, lessonId: string, count = 8): Array<{ id: string; score: number }> {
    const vectors = this.#vectors(projectId);
    const own = vectors.get(lessonId);
    if (!own) return [];
    return [...vectors]
      .filter(([id]) => id !== lessonId)
      .map(([id, vector]) => ({ id, score: Math.round(cosine(own, vector) * 100) / 100, exact: cosine(own, vector) }))
      .sort((a, b) => b.exact - a.exact || (a.id < b.id ? -1 : 1))
      .slice(0, count)
      .map(({ id, score }) => ({ id, score }));
  }
}
