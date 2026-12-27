import type { DatabaseSync } from 'node:sqlite';
import { runGit } from '../people/git.ts';
import type { LessonMapData } from '../../shared/lesson-map-layout.ts';
import type { Shelf, Topic } from './shelf.ts';

export type { LessonMapData };

// The lesson map's data (心得地圖). Core gives the window what to draw and keeps the places; the
// window lays out what has no place yet (in a Web Worker) and hands the new places back. A
// place, once kept, never moves.

/** Fog: many changed lines in a topic's paths over 30 days, few lessons. */
export const FOG_LINES = 500;
export const FOG_FEW = 2;
const FOG_CACHE_MS = 5 * 60_000;


export interface LessonMapOptions {
  db: DatabaseSync;
  shelf: () => Shelf | undefined;
  projectFolder(projectId: string): string | undefined;
}

export class LessonMap {
  #o: LessonMapOptions;
  #db: DatabaseSync;
  #fog = new Map<string, { at: number; lines: Record<string, number> }>();

  constructor(options: LessonMapOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  /** Lines added and removed in each topic's paths over the last 30 days (local git log only). */
  async #changedLines(projectId: string, topics: Topic[]): Promise<Record<string, number>> {
    const cached = this.#fog.get(projectId);
    if (cached && Date.now() - cached.at < FOG_CACHE_MS) return cached.lines;
    const folder = this.#o.projectFolder(projectId);
    const lines: Record<string, number> = {};
    for (const topic of topics) {
      if (!folder || topic.paths.length === 0) {
        lines[topic.id] = 0;
        continue;
      }
      const result = await runGit(folder, ['log', '--since=30.days', '--numstat', '--format=', '--', ...topic.paths.map((glob) => `:(glob)${glob.replace(/\\/g, '/')}`)]);
      let total = 0;
      if (result.code === 0) {
        for (const line of result.stdout.toString().split('\n')) {
          const [added, removed] = line.split('\t');
          if (added && removed && /^\d+$/.test(added) && /^\d+$/.test(removed)) total += Number(added) + Number(removed);
        }
      }
      lines[topic.id] = total;
    }
    this.#fog.set(projectId, { at: Date.now(), lines });
    return lines;
  }

  /** Forget the counted lines, so the next look counts again (after a commit, say). */
  forgetFog(projectId: string): void {
    this.#fog.delete(projectId);
  }

  async data(projectId: string): Promise<LessonMapData> {
    const shelf = this.#o.shelf();
    if (!shelf) return { topics: [], lessons: [], bridges: [], places: { islands: {}, houses: {} } };
    const topics = shelf.topics(projectId);
    const lessons = shelf.mapItems(projectId);
    const changed = await this.#changedLines(projectId, topics);
    const counts = new Map<string | null, number>();
    for (const lesson of lessons) counts.set(lesson.topicId, (counts.get(lesson.topicId) ?? 0) + 1);
    // Bridges: lessons that say they relate to a lesson on another island (the
    // meaning-based neighbours need the vector layer, which is not there).
    const topicOf = new Map(lessons.map((lesson) => [lesson.id, lesson.topicId]));
    const strength = new Map<string, number>();
    for (const lesson of lessons) {
      for (const other of lesson.relatesTo) {
        const a = lesson.topicId ?? '';
        const b = topicOf.get(other);
        if (b === undefined || a === (b ?? '')) continue;
        const key = [a, b ?? ''].sort().join('|');
        strength.set(key, (strength.get(key) ?? 0) + 1);
      }
    }
    const places = { islands: {} as Record<string, { x: number; y: number }>, houses: {} as Record<string, { x: number; y: number }> };
    for (const row of this.#db.prepare('SELECT kind, key, x, y FROM lesson_map_places WHERE project_id = ?').all(projectId) as Array<{ kind: string; key: string; x: number; y: number }>) {
      // (Places of the map by meaning are kept in the same table; see meaning-map.ts.)
      if (row.kind !== 'island' && row.kind !== 'house') continue;
      (row.kind === 'island' ? places.islands : places.houses)[row.key] = { x: row.x, y: row.y };
    }
    return {
      topics: topics.map((topic) => {
        const count = counts.get(topic.id) ?? 0;
        const lines = changed[topic.id] ?? 0;
        return { id: topic.id, name: topic.nameZh || topic.nameEn, color: topic.color, count, changedLines: lines, fog: lines >= FOG_LINES && count < FOG_FEW };
      }),
      lessons: lessons.map(({ relatesTo: _relates, ...lesson }) => lesson),
      bridges: [...strength].map(([key, value]) => {
        const [a, b] = key.split('|');
        return { a: a!, b: b!, strength: value };
      }),
      places,
    };
  }

  /** Keeps places for things that had none; a place already kept is never changed. */
  keepPlaces(projectId: string, input: Record<string, unknown>): number {
    let kept = 0;
    const insert = this.#db.prepare('INSERT OR IGNORE INTO lesson_map_places (project_id, kind, key, x, y) VALUES (?, ?, ?, ?, ?)');
    for (const kind of ['island', 'house'] as const) {
      const list = (input[kind === 'island' ? 'islands' : 'houses'] ?? {}) as Record<string, { x?: unknown; y?: unknown }>;
      for (const [key, place] of Object.entries(list)) {
        const x = Number(place?.x);
        const y = Number(place?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        kept += Number(insert.run(projectId, kind, key, x, y).changes);
      }
    }
    return kept;
  }
}
