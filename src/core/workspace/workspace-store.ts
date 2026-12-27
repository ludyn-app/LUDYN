import type { DatabaseSync } from 'node:sqlite';
import type { DeskPetSpot, LastWindowSpot, Workspace } from '../../shared/api-types.ts';
import { unprocessable } from '../errors.ts';

interface WorkspaceRow {
  active_project_id: string | null;
  window_x: number | null;
  window_y: number | null;
  window_width: number | null;
  window_height: number | null;
  window_maximized: number;
  desk_pet_x: number | null;
  desk_pet_y: number | null;
  desk_pet_width: number | null;
  desk_pet_height: number | null;
  desk_pet_light: number;
}

const whole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

function placement(input: unknown): LastWindowSpot {
  const value = input as Partial<LastWindowSpot> | null;
  if (
    typeof value !== 'object' ||
    value === null ||
    !whole(value.x) ||
    !whole(value.y) ||
    !whole(value.width) ||
    !whole(value.height) ||
    value.width < 200 ||
    value.height < 150 ||
    typeof value.maximized !== 'boolean'
  ) {
    throw unprocessable(
      'invalid_window',
      'window needs whole numbers x, y, width (≥ 200), height (≥ 150) and a boolean maximized.',
    );
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height, maximized: value.maximized };
}

/** The desk pet's place (#48): whole numbers, a size it can be drawn in, and whether it was a light. */
function deskPetSpot(input: unknown): DeskPetSpot {
  const value = input as Partial<DeskPetSpot> | null;
  if (typeof value !== 'object' || value === null || !whole(value.x) || !whole(value.y) || !whole(value.width) || !whole(value.height) || value.width < 120 || value.height < 60 || typeof value.light !== 'boolean') {
    throw unprocessable('invalid_desk_pet', 'deskPet needs whole numbers x, y, width (≥ 120), height (≥ 60) and a boolean light.');
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height, light: value.light };
}

/** What the window looked like when LUDYN was last used. One row. */
export class WorkspaceStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db
      .prepare('INSERT OR IGNORE INTO workspace (singleton, updated_at) VALUES (1, ?)')
      .run(new Date().toISOString());
  }

  get(): Workspace {
    const row = this.#db.prepare('SELECT * FROM workspace WHERE singleton = 1').get() as unknown as WorkspaceRow;
    return {
      activeProjectId: row.active_project_id,
      window:
        row.window_x === null || row.window_y === null || row.window_width === null || row.window_height === null
          ? null
          : {
              x: row.window_x,
              y: row.window_y,
              width: row.window_width,
              height: row.window_height,
              maximized: row.window_maximized === 1,
            },
      deskPet:
        row.desk_pet_x === null || row.desk_pet_y === null || row.desk_pet_width === null || row.desk_pet_height === null
          ? null
          : { x: row.desk_pet_x, y: row.desk_pet_y, width: row.desk_pet_width, height: row.desk_pet_height, light: row.desk_pet_light === 1 },
    };
  }

  update(input: Record<string, unknown>, projectExists: (id: string) => boolean): Workspace {
    if ('activeProjectId' in input) {
      const id = input['activeProjectId'];
      if (id !== null && (typeof id !== 'string' || !projectExists(id))) {
        throw unprocessable('invalid_active_project', 'activeProjectId must be an existing project, or null.');
      }
      this.#db.prepare('UPDATE workspace SET active_project_id = ? WHERE singleton = 1').run(id);
    }
    if ('window' in input) {
      const window = placement(input['window']);
      this.#db
        .prepare(
          `UPDATE workspace SET window_x = ?, window_y = ?, window_width = ?, window_height = ?,
             window_maximized = ? WHERE singleton = 1`,
        )
        .run(window.x, window.y, window.width, window.height, window.maximized ? 1 : 0);
    }
    if ('deskPet' in input) {
      const spot = deskPetSpot(input['deskPet']);
      this.#db
        .prepare('UPDATE workspace SET desk_pet_x = ?, desk_pet_y = ?, desk_pet_width = ?, desk_pet_height = ?, desk_pet_light = ? WHERE singleton = 1')
        .run(spot.x, spot.y, spot.width, spot.height, spot.light ? 1 : 0);
    }
    this.#db.prepare('UPDATE workspace SET updated_at = ? WHERE singleton = 1').run(new Date().toISOString());
    return this.get();
  }
}
