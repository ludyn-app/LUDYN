import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { Project } from '../../shared/api-types.ts';
import { checkView, evenView, type CrewView } from '../../shared/crew-view.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import type { StatusTracker } from '../status/status-tracker.ts';
import { validEngine } from './engine.ts';
import { defaultProjectName, resolveProjectFolder } from './folder.ts';

const NAME_MAX_LENGTH = 120;

interface ProjectRow {
  sequence: number;
  id: string;
  name: string;
  folder_path: string;
  last_opened_at: string | null;
  is_open: number;
  focused_member_id: string | null;
  crew_view: string | null;
  engine: string;
  engine_chosen: number;
  first_commit: string;
  created_at: string;
  updated_at: string;
}

const COLUMNS =
  'sequence, id, name, folder_path, last_opened_at, is_open, focused_member_id, crew_view, engine, engine_chosen, first_commit, created_at, updated_at';

function folderIsThere(folderPath: string): boolean {
  try {
    return statSync(folderPath).isDirectory();
  } catch {
    return false;
  }
}

function validateName(input: unknown): string {
  if (typeof input !== 'string') {
    throw unprocessable('invalid_name', 'name must be a string.');
  }
  const name = input.trim();
  if (name === '') throw unprocessable('invalid_name', 'name must not be empty.');
  if (name.length > NAME_MAX_LENGTH) {
    throw unprocessable('invalid_name', `name must be at most ${NAME_MAX_LENGTH} characters.`);
  }
  return name;
}

export class ProjectStore {
  #db: DatabaseSync;
  #events: EventHub;
  #status: StatusTracker;

  constructor(db: DatabaseSync, events: EventHub, status: StatusTracker) {
    this.#db = db;
    this.#events = events;
    this.#status = status;
  }

  #present(row: ProjectRow): Project {
    const members = this.#db.prepare('SELECT id FROM members WHERE project_id = ? ORDER BY position').all(row.id) as Array<{ id: string }>;
    return {
      id: row.id,
      name: row.name,
      folderPath: row.folder_path,
      folderMissing: !folderIsThere(row.folder_path),
      memberCount: members.length,
      isOpen: row.is_open === 1,
      lastOpenedAt: row.last_opened_at,
      focusedMemberId: row.focused_member_id,
      view: this.#viewOf(row, members.map((member) => member.id)),
      engine: row.engine,
      engineChosen: row.engine_chosen === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** The stored view without members that no longer exist; null when nothing usable is left. */
  #viewOf(row: ProjectRow, memberIds: string[]): CrewView | null {
    if (row.crew_view === null) return null;
    let view: CrewView;
    try {
      view = JSON.parse(row.crew_view) as CrewView;
    } catch {
      return null;
    }
    if (checkView(view, memberIds) === null) return view;
    // A shown member was removed: keep the others on screen, with the space divided evenly again.
    const shown = Array.isArray(view.shownMemberIds) ? view.shownMemberIds.filter((id) => memberIds.includes(id)) : [];
    return shown.length > 1 ? evenView(shown) : null;
  }

  /** Every project, in the order they were added. */
  list(): Project[] {
    const rows = this.#db.prepare(`SELECT ${COLUMNS} FROM projects ORDER BY sequence`).all() as unknown as ProjectRow[];
    return rows.map((row) => this.#present(row));
  }

  /** Every project's folder fingerprint (to tell which archive belongs to which project now). */
  fingerprints(): Array<{ id: string; folderKey: string; firstCommit: string }> {
    const rows = this.#db.prepare('SELECT id, folder_key, first_commit FROM projects').all() as Array<{ id: string; folder_key: string; first_commit: string }>;
    return rows.map((row) => ({ id: row.id, folderKey: row.folder_key, firstCommit: row.first_commit }));
  }

  get(id: string): Project {
    return this.#present(this.#requireRow(id));
  }

  exists(id: string): boolean {
    return this.#db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id) !== undefined;
  }

  folderOf(id: string): string | undefined {
    const row = this.#db.prepare('SELECT folder_path FROM projects WHERE id = ?').get(id) as
      | { folder_path: string }
      | undefined;
    return row?.folder_path;
  }

  /**
   * Registers a folder. A folder that already is a project is not added again: the existing
   * project comes back with `created: false`, so the caller can simply open it.
   */
  create(input: { folderPath?: unknown; name?: unknown }): { project: Project; created: boolean } {
    const { folderPath, folderKey } = resolveProjectFolder(input.folderPath);
    const name =
      input.name === undefined ? defaultProjectName(folderPath) : validateName(input.name);

    const existing = this.#db
      .prepare(`SELECT ${COLUMNS} FROM projects WHERE folder_key = ?`)
      .get(folderKey) as ProjectRow | undefined;
    if (existing) return { project: this.#present(existing), created: false };

    const now = new Date().toISOString();
    const row = this.#db
      .prepare(
        `INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
      )
      .get(newId('prj'), name, folderPath, folderKey, now, now) as unknown as ProjectRow;

    const project = this.#present(row);
    this.#events.publish('project.created', project.id, project);
    return { project, created: true };
  }

  /**
   * Changes any of: name, folderPath (pointing the project at where its folder now is),
   * isOpen (true also records "last opened"), focusedMemberId, view (who is on screen).
   */
  update(id: string, input: Record<string, unknown>): Project {
    const row = this.#requireRow(id);
    let changed = false;

    if ('name' in input) {
      const name = validateName(input['name']);
      if (name !== row.name) {
        this.#db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, id);
        changed = true;
      }
    }

    if ('folderPath' in input) {
      const { folderPath, folderKey } = resolveProjectFolder(input['folderPath']);
      const owner = this.#db.prepare('SELECT id FROM projects WHERE folder_key = ?').get(folderKey) as
        | { id: string }
        | undefined;
      if (owner && owner.id !== id) {
        throw conflict('project_folder_in_use', 'Another project is already using this folder.');
      }
      if (folderPath !== row.folder_path) {
        this.#db
          .prepare('UPDATE projects SET folder_path = ?, folder_key = ? WHERE id = ?')
          .run(folderPath, folderKey, id);
        changed = true;
      }
    }

    if ('isOpen' in input) {
      if (typeof input['isOpen'] !== 'boolean') {
        throw unprocessable('invalid_is_open', 'isOpen must be true or false.');
      }
      if (input['isOpen']) {
        this.#db
          .prepare('UPDATE projects SET is_open = 1, last_opened_at = ? WHERE id = ?')
          .run(new Date().toISOString(), id);
        changed = true;
      } else if (row.is_open === 1) {
        this.#db.prepare('UPDATE projects SET is_open = 0 WHERE id = ?').run(id);
        changed = true;
      }
    }

    if ('focusedMemberId' in input) {
      const memberId = input['focusedMemberId'];
      if (memberId !== null) {
        const belongs =
          typeof memberId === 'string' &&
          this.#db.prepare('SELECT 1 FROM members WHERE id = ? AND project_id = ?').get(memberId, id);
        if (!belongs) {
          throw unprocessable('invalid_focused_member', 'focusedMemberId must be a member of this project, or null.');
        }
      }
      if (memberId !== row.focused_member_id) {
        this.#db.prepare('UPDATE projects SET focused_member_id = ? WHERE id = ?').run(memberId as string | null, id);
        changed = true;
      }
    }

    if ('view' in input) {
      const view = input['view'];
      let stored: string | null = null;
      if (view !== null) {
        const memberIds = (this.#db.prepare('SELECT id FROM members WHERE project_id = ?').all(id) as Array<{ id: string }>).map(
          (member) => member.id,
        );
        const problem = checkView(view, memberIds);
        if (problem) throw unprocessable('invalid_view', `The view cannot be used: ${problem}.`);
        const { shownMemberIds, rowShares, cellShares, soloMemberId } = view as CrewView;
        stored = JSON.stringify({ shownMemberIds, rowShares, cellShares, soloMemberId: soloMemberId ?? null });
      }
      if (stored !== row.crew_view) {
        this.#db.prepare('UPDATE projects SET crew_view = ? WHERE id = ?').run(stored, id);
        changed = true;
      }
    }

    if ('engine' in input) {
      // The user's choice; null goes back to what the folder says, read again on the next open.
      if (input['engine'] === null) {
        if (row.engine_chosen === 1) {
          this.#db.prepare('UPDATE projects SET engine_chosen = 0 WHERE id = ?').run(id);
          changed = true;
        }
      } else {
        const engine = validEngine(input['engine']);
        if (engine === null) throw unprocessable('invalid_engine', 'engine must be like unity-6, godot-4, unreal-5 or cocos-3, empty, or null.');
        if (engine !== row.engine || row.engine_chosen !== 1) {
          this.#db.prepare('UPDATE projects SET engine = ?, engine_chosen = 1 WHERE id = ?').run(engine, id);
          changed = true;
        }
      }
    }

    if (!changed) return this.#present(row);
    this.#db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    return this.announce(id);
  }

  /** The folder's fingerprint: its key (normalised path) and its git's first commit. */
  fingerprint(id: string): { folderPath: string; folderKey: string; firstCommit: string; engineChosen: boolean } {
    const row = this.#db.prepare('SELECT folder_path, folder_key, first_commit, engine_chosen FROM projects WHERE id = ?').get(id) as { folder_path: string; folder_key: string; first_commit: string; engine_chosen: number } | undefined;
    if (!row) throw notFound('project_not_found', 'No project has this ID.');
    return { folderPath: row.folder_path, folderKey: row.folder_key, firstCommit: row.first_commit, engineChosen: row.engine_chosen === 1 };
  }

  /** What was read in the folder: the engine (unless the user chose one) and the first commit. */
  noteFolder(id: string, read: { engine?: string; firstCommit: string }): void {
    const row = this.#db.prepare('SELECT engine, engine_chosen, first_commit FROM projects WHERE id = ?').get(id) as { engine: string; engine_chosen: number; first_commit: string } | undefined;
    if (!row) return;
    const engine = row.engine_chosen === 1 || read.engine === undefined ? row.engine : read.engine;
    if (engine === row.engine && read.firstCommit === row.first_commit) return;
    this.#db.prepare('UPDATE projects SET engine = ?, first_commit = ? WHERE id = ?').run(engine, read.firstCommit, id);
    this.announce(id);
  }

  /** Publishes the project's current shape (also used when its member counts change). */
  announce(id: string): Project {
    const project = this.get(id);
    this.#events.publish('project.updated', project.id, project);
    return project;
  }

  /**
   * Forgets the project and its members. The folder on disk is not touched.
   * The caller must have ended the members' sessions first.
   */
  remove(id: string): void {
    this.#requireRow(id);
    this.#db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    this.#db.prepare('UPDATE workspace SET active_project_id = NULL WHERE active_project_id = ?').run(id);
    this.#events.publish('project.removed', id, { id });
  }

  #requireRow(id: string): ProjectRow {
    const row = this.#db.prepare(`SELECT ${COLUMNS} FROM projects WHERE id = ?`).get(id) as
      | ProjectRow
      | undefined;
    if (!row) throw notFound('project_not_found', 'No project has this ID.');
    return row;
  }
}
