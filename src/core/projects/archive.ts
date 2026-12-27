import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ApiError, conflict, notFound } from '../errors.ts';

// Archived projects. Removing a project without ticking "also delete" first copies what it learned into a file of its
// own, state/archive/<project id>.sqlite, and only then removes the project as before: nothing archived stays in the
// database, so no screen or brief can show it. The file is read back and every table counted before the project goes;
// any difference and nothing is removed. Adding the same folder again (same path, or the same first git commit) offers
// to bring it back into the new project.
//
// What is kept: lessons with their versions, doubts and uses (each use with how its quest stood then, since the quests
// do not stay), the wiki, the system maps, topics, synonyms, the lesson map and graph places, knowledge marks, which
// quests used which knowledge. Not kept, as before: members, quests, schedules and the rest of the project. Never kept:
// what the boss said (boss_words).

/** The newest form of an archive this LUDYN writes; an archive of a newer form is not read. */
export const ARCHIVE_FORM = 1;
const UNFINISHED = '.unfinished';
const LESSONS = 'SELECT id FROM lessons WHERE project_id = :p';
const PAGES = 'SELECT id FROM wiki_pages WHERE project_id = :p';
const MAPS = 'SELECT id FROM system_maps WHERE project_id = :p';
const NODES = `SELECT id FROM map_nodes WHERE map_id IN (${MAPS})`;

/** Each table kept, and which of its rows belong to project :p. */
export const ARCHIVED_TABLES: ReadonlyArray<readonly [string, string]> = [
  ['lessons', 'project_id = :p'],
  ['lesson_doubts', `lesson_id IN (${LESSONS})`],
  [
    'revisions',
    `(entity = 'lesson' AND entity_id IN (${LESSONS})) OR (entity = 'wiki_page' AND entity_id IN (${PAGES}))
     OR (entity = 'wiki_block' AND entity_id IN (SELECT id FROM wiki_blocks WHERE page_id IN (${PAGES})))
     OR (entity = 'system_map' AND entity_id IN (${MAPS}))`,
  ],
  ['lesson_uses', 'project_id = :p'],
  ['knowledge_marks', 'project_id = :p'],
  ['knowledge_uses', 'project_id = :p'],
  ['topics', 'project_id = :p'],
  ['synonyms', 'project_id = :p'],
  ['lesson_map_places', 'project_id = :p'],
  ['graph_positions', 'project_id = :p'],
  ['wiki_pages', 'project_id = :p'],
  ['wiki_blocks', `page_id IN (${PAGES})`],
  ['system_maps', 'project_id = :p'],
  ['map_nodes', `map_id IN (${MAPS})`],
  ['map_edges', `map_id IN (${MAPS})`],
  ['map_changes', `map_id IN (${MAPS})`],
  ['map_groups', `map_id IN (${MAPS})`],
  ['map_terms', `map_id IN (${MAPS})`],
  ['map_node_talk', `node_id IN (${NODES})`],
  ['map_node_votes', `node_id IN (${NODES})`],
];

export interface ArchiveSummary {
  /** The removed project's id; the file's name. */
  id: string;
  name: string;
  folderPath: string;
  removedAt: string;
  lessons: number;
  wikiPages: number;
  maps: number;
}

interface Meta extends ArchiveSummary {
  form: number;
  /** The database's migration version when written. */
  schemaVersion: number;
  folderKey: string;
  firstCommit: string;
  engine: string;
}

/** How a use's quest stood when archived (LessonRecord.standing). */
export type Standing = Map<number, { quest: string | null; title: string; outcome: string | null; reason: string }>;

export interface ProjectArchiveOptions {
  db: DatabaseSync;
  /** state/archive */
  folder: string;
  standing(projectId: string): Standing;
  now?: () => string;
  /** Tests only: called once the file is written and closed, before it is read back. */
  afterWrite?: (file: string) => void;
}

const failed = (reason: string) => new ApiError(500, 'archive_failed', `The project was not removed: its archive could not be written (${reason}).`, { reason });

export class ProjectArchive {
  #o: ProjectArchiveOptions;

  constructor(options: ProjectArchiveOptions) {
    this.#o = options;
  }

  #file(id: string): string {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw notFound('archive_not_found', 'No archive has this ID.');
    return path.join(this.#o.folder, `${id}.sqlite`);
  }

  #schemaVersion(): number {
    return (this.#o.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0;
  }

  /** How a table is made, without its comments and spacing, to compare an archive's with the database's. */
  static #shape(sql: string): string {
    return sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').trim();
  }

  /** How many rows of each kept table belong to the project, read from the database. */
  #expected(projectId: string): Map<string, number> {
    return new Map(ARCHIVED_TABLES.map(([table, where]) => [table, (this.#o.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get({ p: projectId }) as { n: number }).n]));
  }

  /**
   * Writes the project's archive and reads it back. Throws archive_failed (and leaves no file) when anything could not be
   * written or a table's rows do not all come back: the caller then must not remove the project. A project that learned
   * nothing has nothing to keep: no file, null.
   */
  write(projectId: string): ArchiveSummary | null {
    const db = this.#o.db;
    const project = db.prepare('SELECT id, name, folder_path, folder_key, engine, first_commit FROM projects WHERE id = ?').get(projectId) as
      | { id: string; name: string; folder_path: string; folder_key: string; engine: string; first_commit: string }
      | undefined;
    if (!project) throw notFound('project_not_found', 'No project has this ID.');
    const file = this.#file(projectId);
    const unfinished = file + UNFINISHED;
    const expected = this.#expected(projectId);
    if ([...expected.values()].every((n) => n === 0)) return null;
    const meta: Meta = {
      form: ARCHIVE_FORM,
      schemaVersion: this.#schemaVersion(),
      id: project.id,
      name: project.name,
      folderPath: project.folder_path,
      folderKey: project.folder_key,
      firstCommit: project.first_commit,
      engine: project.engine,
      removedAt: this.#o.now?.() ?? new Date().toISOString(),
      lessons: expected.get('lessons') ?? 0,
      wikiPages: expected.get('wiki_pages') ?? 0,
      maps: expected.get('system_maps') ?? 0,
    };
    try {
      mkdirSync(this.#o.folder, { recursive: true });
      rmSync(unfinished, { force: true });
      const out = new DatabaseSync(unfinished, { enableForeignKeyConstraints: false });
      try {
        out.exec('BEGIN');
        out.exec('CREATE TABLE archive_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT');
        out.exec('CREATE TABLE archive_counts (name TEXT PRIMARY KEY, n INTEGER NOT NULL) STRICT');
        out.exec('CREATE TABLE archive_search (entity TEXT NOT NULL, entity_id TEXT NOT NULL, PRIMARY KEY (entity, entity_id)) STRICT');
        const standing = this.#o.standing(projectId);
        for (const [table, where] of ARCHIVED_TABLES) {
          const create = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined;
          if (!create) throw new Error(`table ${table} is missing`);
          out.exec(create.sql);
          const rows = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all({ p: projectId }) as Array<Record<string, unknown>>;
          for (const row of rows) {
            if (table === 'lesson_uses' && row['kept_outcome'] === null) {
              const kept = standing.get(Number(row['id']));
              if (kept) Object.assign(row, { kept_quest: kept.quest, kept_title: kept.title, kept_outcome: kept.outcome, kept_reason: kept.reason });
            }
            const columns = Object.keys(row);
            out.prepare(`INSERT INTO ${table} (${columns.map((name) => `"${name}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...(columns.map((name) => row[name]) as Array<string | number | null | Uint8Array>));
          }
          out.prepare('INSERT INTO archive_counts (name, n) VALUES (?, ?)').run(table, expected.get(table) ?? 0);
        }
        for (const one of this.searched(projectId)) out.prepare('INSERT OR IGNORE INTO archive_search (entity, entity_id) VALUES (?, ?)').run(one.entity, one.entityId);
        for (const [key, value] of Object.entries(meta)) out.prepare('INSERT INTO archive_meta (key, value) VALUES (?, ?)').run(key, String(value));
        out.exec('COMMIT');
      } finally {
        out.close();
      }
      this.#o.afterWrite?.(unfinished);
      // Read back: every table holds exactly what the database has.
      const back = new DatabaseSync(unfinished, { readOnly: true });
      try {
        for (const [table] of ARCHIVED_TABLES) {
          const n = (back.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
          if (n !== expected.get(table)) throw new Error(`${table}: ${n} rows written, ${expected.get(table)} in the database`);
        }
      } finally {
        back.close();
      }
      if (existsSync(file)) rmSync(file, { force: true });
      renameSync(unfinished, file);
    } catch (error) {
      try {
        rmSync(unfinished, { force: true });
      } catch {
        // nothing was made there
      }
      throw failed(error instanceof Error ? error.message : String(error));
    }
    return this.#summary(meta);
  }

  #summary(meta: Meta): ArchiveSummary {
    return { id: meta.id, name: meta.name, folderPath: meta.folderPath, removedAt: meta.removedAt, lessons: meta.lessons, wikiPages: meta.wikiPages, maps: meta.maps };
  }

  #meta(file: string): Meta | null {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const values = Object.fromEntries((db.prepare('SELECT key, value FROM archive_meta').all() as Array<{ key: string; value: string }>).map((row) => [row.key, row.value]));
      const meta: Meta = {
        form: Number(values['form']),
        schemaVersion: Number(values['schemaVersion'] ?? 0),
        id: values['id'] ?? '',
        name: values['name'] ?? '',
        folderPath: values['folderPath'] ?? '',
        folderKey: values['folderKey'] ?? '',
        firstCommit: values['firstCommit'] ?? '',
        engine: values['engine'] ?? '',
        removedAt: values['removedAt'] ?? '',
        lessons: Number(values['lessons'] ?? 0),
        wikiPages: Number(values['wikiPages'] ?? 0),
        maps: Number(values['maps'] ?? 0),
      };
      return meta.form >= 1 && meta.form <= ARCHIVE_FORM && meta.id !== '' ? meta : null;
    } catch {
      return null;
    } finally {
      db?.close();
    }
  }

  #names(): string[] {
    try {
      return readdirSync(this.#o.folder);
    } catch {
      return [];
    }
  }

  #all(): Meta[] {
    return this.#names()
      .filter((name) => /^[A-Za-z0-9_-]{1,80}\.sqlite$/.test(name))
      .map((name) => this.#meta(path.join(this.#o.folder, name)))
      .filter((meta): meta is Meta => meta !== null)
      .sort((a, b) => b.removedAt.localeCompare(a.removedAt));
  }

  /**
   * The archived projects, newest removal first (設定 → 封存的專案). Given the projects there are now, each says which one
   * it can be brought back into: the project of the same folder, while it has no lessons, wiki or maps.
   */
  list(current: Array<{ id: string; folderKey: string; firstCommit: string }> = []): Array<ArchiveSummary & { restoreInto: string | null; restoreBlocked: 'no_project' | 'project_not_empty' | null }> {
    return this.#all().map((meta) => {
      const same = current.find((one) => one.folderKey === meta.folderKey || (meta.firstCommit !== '' && one.firstCommit === meta.firstCommit));
      if (!same) return { ...this.#summary(meta), restoreInto: null, restoreBlocked: 'no_project' as const };
      if (this.#hasKnowledge(same.id)) return { ...this.#summary(meta), restoreInto: null, restoreBlocked: 'project_not_empty' as const };
      return { ...this.#summary(meta), restoreInto: same.id, restoreBlocked: null };
    });
  }

  /** Whether the project has lessons, a wiki or maps: an archive comes back only into one that has none. */
  #hasKnowledge(projectId: string): boolean {
    const has = (sql: string) => this.#o.db.prepare(sql).get(projectId) !== undefined;
    return has('SELECT 1 FROM lessons WHERE project_id = ?') || has('SELECT 1 FROM wiki_pages WHERE project_id = ?') || has('SELECT 1 FROM system_maps WHERE project_id = ?');
  }

  /** An archive of the same folder: the same path, or the same first git commit (the folder may have moved). */
  matchFor(folderKey: string, firstCommit: string): ArchiveSummary | null {
    const meta = this.#all().find((one) => one.folderKey === folderKey || (firstCommit !== '' && one.firstCommit === firstCommit));
    return meta ? this.#summary(meta) : null;
  }

  /**
   * Brings an archive back into a project that has no knowledge yet: every row as it was (ids, versions, uses), under the
   * new project's id. The rows are counted again after; the file is deleted only once all are in. Returns the objects to
   * put back into search.
   */
  restore(archiveId: string, projectId: string): { search: Array<{ entity: string; entityId: string }>; summary: ArchiveSummary } {
    const file = this.#file(archiveId);
    const meta = existsSync(file) ? this.#meta(file) : null;
    if (!meta) throw notFound('archive_not_found', 'No archive has this ID.');
    const db = this.#o.db;
    if (this.#hasKnowledge(projectId)) {
      throw conflict('project_not_empty', 'This project already has lessons, a wiki or maps; an archive is brought back only into an empty one.');
    }
    const source = new DatabaseSync(file, { readOnly: true });
    let search: Array<{ entity: string; entityId: string }>;
    try {
      // An archive from another version of LUDYN: brought back only when every table it keeps is made exactly as
      // in this database; otherwise nothing is moved and the archive stays.
      const now = this.#schemaVersion();
      if (meta.schemaVersion > now) throw conflict('archive_too_new', 'This archive was written by a newer LUDYN; it cannot be brought back here.');
      if (meta.schemaVersion < now) {
        const made = (db: DatabaseSync, table: string) => (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;
        const changed = ARCHIVED_TABLES.map(([table]) => table).filter((table) => {
          const there = made(source, table);
          const here = made(db, table);
          return !there || !here || ProjectArchive.#shape(there) !== ProjectArchive.#shape(here);
        });
        if (changed.length > 0) throw conflict('archive_too_old', `This archive is from an older version of LUDYN and cannot be brought back yet (changed since: ${changed.join(', ')}).`);
      }
      const counts = new Map((source.prepare('SELECT name, n FROM archive_counts').all() as Array<{ name: string; n: number }>).map((row) => [row.name, row.n]));
      db.exec('BEGIN');
      try {
        for (const [table] of ARCHIVED_TABLES) {
          if (!counts.has(table)) continue;
          const here = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name));
          for (const row of source.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>) {
            if ('project_id' in row) row['project_id'] = projectId;
            if (table === 'lessons' && row['origin_project_id'] === meta.id) row['origin_project_id'] = projectId;
            const columns = Object.keys(row).filter((name) => here.has(name));
            db.prepare(`INSERT INTO ${table} (${columns.map((name) => `"${name}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...(columns.map((name) => row[name]) as Array<string | number | null | Uint8Array>));
          }
        }
        // Counted once everything is in: which versions belong to the project depends on the pages and maps.
        for (const [table, where] of ARCHIVED_TABLES) {
          if (!counts.has(table)) continue;
          const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get({ p: projectId }) as { n: number }).n;
          if (n !== counts.get(table)) throw new Error(`${table}: ${n} rows back, ${counts.get(table)} archived`);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw new ApiError(500, 'archive_restore_failed', `The archive could not be brought back: ${error instanceof Error ? error.message : String(error)}.`, { reason: error instanceof Error ? error.message : String(error) });
      }
      search = (source.prepare('SELECT entity, entity_id FROM archive_search').all() as Array<{ entity: string; entity_id: string }>).map((row) => ({ entity: row.entity, entityId: row.entity_id }));
    } finally {
      source.close();
    }
    rmSync(file, { force: true });
    return { search, summary: this.#summary(meta) };
  }

  /**
   * Deletes the project's kept rows from the database, children first. Some of these tables do not go with the project
   * by themselves (revisions, lesson_uses, knowledge_uses, graph_positions have no link to it): without this a removed
   * project's lesson texts stayed in revisions, and bringing the archive back would meet its own rows.
   */
  purge(projectId: string): void {
    const order = [ARCHIVED_TABLES.find(([table]) => table === 'revisions')!, ...ARCHIVED_TABLES.filter(([table]) => table !== 'revisions').reverse()];
    for (const [table, where] of order) this.#o.db.prepare(`DELETE FROM ${table} WHERE ${where}`).run({ p: projectId });
  }

  /** The project's lessons and wiki blocks in search or with vectors: taken out of both when it is removed. */
  searched(projectId: string): Array<{ entity: string; entityId: string }> {
    const rows = this.#o.db
      .prepare(
        `SELECT entity, entity_id FROM search_index WHERE project_id = :p AND entity IN ('lesson', 'wiki_block')
         UNION SELECT entity, entity_id FROM embeddings WHERE project_id = :p AND entity IN ('lesson', 'wiki_block')
         UNION SELECT entity, entity_id FROM embedding_queue WHERE project_id = :p AND entity IN ('lesson', 'wiki_block')`,
      )
      .all({ p: projectId }) as Array<{ entity: string; entity_id: string }>;
    return rows.map((row) => ({ entity: row.entity, entityId: row.entity_id }));
  }

  /** Deletes an archive for good (封存的專案 → 永久刪除). */
  remove(archiveId: string): void {
    const file = this.#file(archiveId);
    if (!existsSync(file)) throw notFound('archive_not_found', 'No archive has this ID.');
    rmSync(file, { force: true });
  }

  /** What a crash in the middle of write leaves (run at start). */
  removeUnfinished(): void {
    for (const name of this.#names()) if (name.endsWith(UNFINISHED) || name.endsWith(`${UNFINISHED}-journal`)) rmSync(path.join(this.#o.folder, name), { force: true });
  }
}
