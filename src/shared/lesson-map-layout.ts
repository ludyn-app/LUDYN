// Where new islands and houses go on the lesson map. Runs in a Web Worker in the window, and in
// tests. Places already kept never move: only what has no place gets one. Deterministic: the same
// input always gives the same places.

/** The quests a lesson was used in that were accepted or sent back, and how many of them are accepted (priority 10). */
export interface LessonUses {
  used: number;
  accepted: number;
}

/** Both edges count: two thirds is mostly accepted, one third mostly sent back. null: not used yet. */
export function shareOf(uses: LessonUses | null | undefined): 'most' | 'half' | 'few' | null {
  if (!uses || uses.used === 0) return null;
  return uses.accepted * 3 >= uses.used * 2 ? 'most' : uses.accepted * 3 <= uses.used ? 'few' : 'half';
}

export interface LessonMapData {
  topics: Array<{ id: string; name: string; color: string; count: number; changedLines: number; fog: boolean }>;
  lessons: Array<{ id: string; claim: string; trust: string; topicId: string | null; createdAt: string; uses?: LessonUses | null }>;
  bridges: Array<{ a: string; b: string; strength: number }>;
  places: { islands: Record<string, Point>; houses: Record<string, Point> };
}

/** The map by meaning. */
export interface MeaningMapData {
  /** There are vectors, or a model to make them. */
  ready: boolean;
  /** Lessons whose vector is not there yet: not drawn. */
  waiting: number;
  points: Record<string, Point>;
}

export interface Point {
  x: number;
  y: number;
}

export interface LayoutInput {
  topics: Array<{ id: string; count: number }>;
  lessons: Array<{ id: string; topicId: string | null; createdAt: string }>;
  places: { islands: Record<string, Point>; houses: Record<string, Point> };
}

const HOUSE_SPACING = 13;
/**
 * An island's radius: the same curve the houses are laid on, so its area grows with its lessons
 * and every house is on its island.
 */
export const islandRadius = (count: number) => 16 + HOUSE_SPACING * Math.sqrt(count + 0.5);
/**
 * The room every island gets when it is placed: enough for 300 lessons. Places never move, so an
 * island placed small must still have room to grow.
 */
export const ISLAND_ROOM = islandRadius(300);
/** The sea of drifting bottles (lessons with no topic) sits apart from the islands. */
export const SEA = '';
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** The i-th spot of a sunflower spiral around a centre. */
const spiral = (centre: Point, index: number, spacing: number): Point => ({
  x: centre.x + Math.cos(index * GOLDEN) * spacing * Math.sqrt(index + 0.5),
  y: centre.y + Math.sin(index * GOLDEN) * spacing * Math.sqrt(index + 0.5),
});

export function layout(input: LayoutInput): { islands: Record<string, Point>; houses: Record<string, Point> } {
  const islands: Record<string, Point> = {};
  const houses: Record<string, Point> = {};
  const placed: Array<{ centre: Point; radius: number }> = Object.values(input.places.islands).map((centre) => ({ centre, radius: ISLAND_ROOM }));
  // Islands: the next free spot on a wide spiral, each with room for 300 lessons.
  const wanted = [...input.topics.map((topic) => topic.id), ...(input.lessons.some((lesson) => lesson.topicId === null) ? [SEA] : [])];
  for (const key of wanted) {
    if (input.places.islands[key]) continue;
    const radius = ISLAND_ROOM;
    for (let index = 0; index < 20000; index++) {
      const centre = spiral({ x: 0, y: 0 }, index, 40);
      if (placed.every((other) => Math.hypot(other.centre.x - centre.x, other.centre.y - centre.y) > other.radius + radius + 20)) {
        islands[key] = { x: Math.round(centre.x), y: Math.round(centre.y) };
        placed.push({ centre, radius });
        break;
      }
    }
  }
  const centreOf = (key: string) => input.places.islands[key] ?? islands[key]!;
  // Houses: on their island's spiral, in the order they were made; a spot already taken is skipped.
  const byIsland = new Map<string, typeof input.lessons>();
  for (const lesson of [...input.lessons].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1))) {
    const key = lesson.topicId ?? SEA;
    byIsland.set(key, [...(byIsland.get(key) ?? []), lesson]);
  }
  for (const [key, list] of byIsland) {
    const centre = centreOf(key);
    if (!centre) continue;
    const taken = list.map((lesson) => input.places.houses[lesson.id]).filter((point): point is Point => !!point);
    let slot = 0;
    for (const lesson of list) {
      if (input.places.houses[lesson.id]) continue;
      for (; ; slot++) {
        const spot = spiral(centre, slot, HOUSE_SPACING);
        if (taken.every((other) => Math.hypot(other.x - spot.x, other.y - spot.y) > HOUSE_SPACING * 0.8)) {
          const point = { x: Math.round(spot.x * 10) / 10, y: Math.round(spot.y * 10) / 10 };
          houses[lesson.id] = point;
          taken.push(point);
          slot++;
          break;
        }
      }
    }
  }
  return { islands, houses };
}
