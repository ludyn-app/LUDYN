import type { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { STORE_ITEMS, type StoreItemId, type StoreState } from '../../shared/store-items.ts';
import { ALL_AGES_NEEDED, SHOTS_NEEDED, shotProblem } from '../../shared/store-shots.ts';

// Store preparation. Batch 1: the checklist that goes with the project and each item's state. Only the user marks an
// item done or back to draft; an item not read from Steam's documentation is 待查 and cannot be marked. LUDYN never signs
// in to Steamworks, presses "Mark as ready for review" or pays the fee: those are the user's, on the Steam site
// (requirement 6).

export interface StoreView {
  items: Array<{ id: StoreItemId; state: StoreState }>;
  counts: { total: number; done: number; tbc: number };
  /** Batch 2: the screenshots picked, and how many are usable and ticked for all ages. */
  shots: { picked: StoreShot[]; usable: number; allAges: number; ready: boolean };
}

export interface StoreShot {
  id: string;
  source: 'play' | 'turnin';
  sourceId: string;
  width: number;
  height: number;
  allAges: boolean;
  problem: 'small' | 'ratio' | null;
}

/** A picture that can be picked: a play window shot of the project, or a picture handed in with one of its quests. */
export interface ShotCandidate {
  source: 'play' | 'turnin';
  sourceId: string;
  width: number;
  height: number;
  at: string;
  picked: boolean;
}

export interface StoreDeps {
  /** The file of a play window shot (members' play_screenshot), or undefined. */
  playShotFile?(shotId: string): string | undefined;
  /** A handed-in picture's bytes. */
  turnInPicture?(pictureId: string): { contentType: string; bytes: Buffer };
}

export class StorePrep {
  #db: DatabaseSync;
  #projectExists: (projectId: string) => boolean;
  #clock: () => number;

  #deps: StoreDeps;

  constructor(db: DatabaseSync, projectExists: (projectId: string) => boolean, clock: () => number = Date.now, deps: StoreDeps = {}) {
    this.#db = db;
    this.#projectExists = projectExists;
    this.#clock = clock;
    this.#deps = deps;
  }

  view(projectId: string): StoreView {
    if (!this.#projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    const rows = new Map((this.#db.prepare('SELECT item_id, state FROM store_items WHERE project_id = ?').all(projectId) as Array<{ item_id: string; state: 'draft' | 'done' }>).map((row) => [row.item_id, row.state]));
    const items = STORE_ITEMS.map((def) => ({ id: def.id, state: (def.tbc ? 'tbc' : (rows.get(def.id) ?? 'none')) as StoreState }));
    const picked = (this.#db.prepare('SELECT * FROM store_shots WHERE project_id = ? ORDER BY position, added_at').all(projectId) as Array<Record<string, unknown>>).map((row) => ({
      id: row['id'] as string,
      source: row['source'] as 'play' | 'turnin',
      sourceId: row['source_id'] as string,
      width: row['width'] as number,
      height: row['height'] as number,
      allAges: row['all_ages'] === 1,
      problem: shotProblem(row['width'] as number, row['height'] as number),
    }));
    const usable = picked.filter((one) => one.problem === null).length;
    const allAges = picked.filter((one) => one.problem === null && one.allAges).length;
    const shotsState = items.find((one) => one.id === 'shots')!.state;
    return {
      items,
      counts: { total: items.length, done: items.filter((one) => one.state === 'done').length, tbc: items.filter((one) => one.state === 'tbc').length },
      // Only a hint; the state never changes by itself.
      shots: { picked, usable, allAges, ready: usable >= SHOTS_NEEDED && allAges >= ALL_AGES_NEEDED && shotsState !== 'done' },
    };
  }

  // ---- batch 2: screenshots (picked from the play window or handed-in pictures; not cropped) ----

  /** What can be picked from one source, newest first. */
  candidates(projectId: string, from: unknown): ShotCandidate[] {
    if (!this.#projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    const picked = new Set((this.#db.prepare('SELECT source, source_id FROM store_shots WHERE project_id = ?').all(projectId) as Array<{ source: string; source_id: string }>).map((row) => `${row.source}:${row.source_id}`));
    if (from === 'play') {
      const rows = this.#db.prepare('SELECT id, width, height, at FROM play_shots WHERE project_id = ? ORDER BY at DESC LIMIT 200').all(projectId) as Array<{ id: string; width: number; height: number; at: string }>;
      return rows.map((row) => ({ source: 'play', sourceId: row.id, width: row.width, height: row.height, at: row.at, picked: picked.has(`play:${row.id}`) }));
    }
    if (from === 'turnin') {
      const rows = this.#db
        .prepare('SELECT p.id, p.width, p.height, p.created_at AS at FROM handover_pictures p JOIN quests q ON q.id = p.quest_id WHERE q.project_id = ? ORDER BY p.created_at DESC LIMIT 200')
        .all(projectId) as Array<{ id: string; width: number; height: number; at: string }>;
      return rows.map((row) => ({ source: 'turnin', sourceId: row.id, width: row.width, height: row.height, at: row.at, picked: picked.has(`turnin:${row.id}`) }));
    }
    throw unprocessable('invalid_source', 'from is "play" or "turnin".');
  }

  /** One picture of this project by its source, looked up directly (not through the newest 200 candidates). */
  #source(projectId: string, from: unknown, sourceId: string): ShotCandidate | undefined {
    if (!this.#projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    if (from !== 'play' && from !== 'turnin') throw unprocessable('invalid_source', 'from is "play" or "turnin".');
    const row = (from === 'play'
      ? this.#db.prepare('SELECT id, width, height, at FROM play_shots WHERE project_id = ? AND id = ?').get(projectId, sourceId)
      : this.#db.prepare('SELECT p.id, p.width, p.height, p.created_at AS at FROM handover_pictures p JOIN quests q ON q.id = p.quest_id WHERE q.project_id = ? AND p.id = ?').get(projectId, sourceId)) as { id: string; width: number; height: number; at: string } | undefined;
    if (!row) return undefined;
    const picked = this.#db.prepare('SELECT 1 FROM store_shots WHERE project_id = ? AND source = ? AND source_id = ?').get(projectId, from, sourceId) !== undefined;
    return { source: from, sourceId: row.id, width: row.width, height: row.height, at: row.at, picked };
  }

  /** Picks a picture: kept as it is, with its size; the screenshots item becomes a draft if it was not started. */
  pickShot(projectId: string, input: Record<string, unknown>): StoreView {
    const from = input['source'];
    const sourceId = typeof input['sourceId'] === 'string' ? input['sourceId'] : '';
    const found = this.#source(projectId, from, sourceId);
    if (!found) throw notFound('picture_not_found', 'No such picture in this project.');
    if (found.picked) throw conflict('already_picked', 'This picture is already picked.');
    const position = (this.#db.prepare('SELECT COALESCE(MAX(position), 0) AS n FROM store_shots WHERE project_id = ?').get(projectId) as { n: number }).n + 1;
    const now = new Date(this.#clock()).toISOString();
    this.#db.prepare('INSERT INTO store_shots (id, project_id, source, source_id, width, height, all_ages, position, added_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)').run(newId('sshot'), projectId, found.source, found.sourceId, found.width, found.height, position, now);
    this.#db.prepare("INSERT INTO store_items (project_id, item_id, state, updated_at) VALUES (?, 'shots', 'draft', ?) ON CONFLICT (project_id, item_id) DO NOTHING").run(projectId, now);
    return this.view(projectId);
  }

  /** 適合全年齡: only a note for the user. */
  setShotAllAges(projectId: string, shotId: string, allAges: unknown): StoreView {
    if (typeof allAges !== 'boolean') throw unprocessable('invalid_all_ages', 'allAges is true or false.');
    const changed = this.#db.prepare('UPDATE store_shots SET all_ages = ? WHERE id = ? AND project_id = ?').run(allAges ? 1 : 0, shotId, projectId).changes;
    if (Number(changed) === 0) throw notFound('store_shot_not_found', 'No such picked screenshot.');
    return this.view(projectId);
  }

  removeShot(projectId: string, shotId: string): StoreView {
    const changed = this.#db.prepare('DELETE FROM store_shots WHERE id = ? AND project_id = ?').run(shotId, projectId).changes;
    if (Number(changed) === 0) throw notFound('store_shot_not_found', 'No such picked screenshot.');
    return this.view(projectId);
  }

  /** A candidate's or picked picture's bytes, for the window to show (never changed). */
  picture(projectId: string, source: string, sourceId: string): { contentType: string; bytes: Buffer } {
    const found = this.#source(projectId, source, sourceId);
    if (!found) throw notFound('picture_not_found', 'No such picture in this project.');
    // The file may have been removed since (a play window shot deleted, a turn-in's picture gone): said as it is.
    const gone = () => notFound('picture_not_found', 'The picture is gone.');
    if (source === 'play') {
      const file = this.#deps.playShotFile?.(sourceId);
      if (!file) throw gone();
      try {
        return { contentType: 'image/png', bytes: readFileSync(file) };
      } catch {
        throw gone();
      }
    }
    if (!this.#deps.turnInPicture) throw gone();
    try {
      return this.#deps.turnInPicture(sourceId);
    } catch {
      throw gone();
    }
  }

  /** 標成好了 / 改回草稿: the user's own act; never for an item still to look up. */
  setState(projectId: string, itemId: string, state: unknown): StoreView {
    if (!this.#projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    const def = STORE_ITEMS.find((one) => one.id === itemId);
    if (!def) throw notFound('store_item_not_found', 'No such checklist item.');
    if (def.tbc) throw unprocessable('store_item_tbc', 'This item is still to look up in Steam\'s documentation.');
    if (state !== 'done' && state !== 'draft') throw unprocessable('invalid_state', 'state is "done" or "draft".');
    this.#db
      .prepare('INSERT INTO store_items (project_id, item_id, state, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, item_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at')
      .run(projectId, itemId, state, new Date(this.#clock()).toISOString());
    return this.view(projectId);
  }
}
