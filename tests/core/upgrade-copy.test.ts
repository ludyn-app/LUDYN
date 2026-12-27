import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test } from 'node:test';
import { CopyFailedError, NOT_COPIED_TABLES, openDatabase } from '../../src/core/db/database.ts';
import { MigrationMismatchError, SchemaTooNewError, type Migration } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { StartFailure, startFailureWords } from '../../src/main/start-failure.ts';

// Going back after an upgrade: whichever version it starts from, the copy made first is the whole database as the
// LUDYN from before left it, and that LUDYN opens it.

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const version = (db: DatabaseSync) => (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
const copiesIn = (folder: string) => readdirSync(folder).filter((name) => name.includes('-before-')).sort();
const MARKED = migrations.filter((one) => one.backup).map((one) => one.version);

/** Everything in a database that a copy carries: each table's definition and rows. */
function contents(db: DatabaseSync): Record<string, unknown> {
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string; sql: string }>;
  return Object.fromEntries(tables.filter(({ name }) => !(NOT_COPIED_TABLES as readonly string[]).includes(name)).map(({ name, sql }) => [name, { sql, rows: db.prepare(`SELECT * FROM "${name}"`).all().map((row) => ({ ...row })) }]));
}

/** A database the LUDYN of schema `at` left, with a few made-up rows. */
function oldDatabase(at: number, extra = ''): { file: string; folder: string; db: DatabaseSync } {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-upgrade-copy-'));
  folders.push(folder);
  const file = path.join(folder, 'studio.sqlite');
  const db = openDatabase(file, migrations.slice(0, at));
  db.exec(`
    INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', '城堡', 'C:/a', 'c:/a', 't', 't');
    INSERT INTO own_tool_servers (id, code, name, scope, kind, connection, origin, created_at) VALUES ('t1', 't1', 'Tool', 'personal', 'command', '{"command":"a.exe"}', 'registered', 't');
    INSERT INTO service_members (id, project_id, name, role, server_id, call_tool, cost_mode, terms_agreed_at, out_folder, position, created_at)
      VALUES ('s1', 'p1', '小模', 'modeler', 't1', 'make', 'own', 't', 'art', 1, 't');
    INSERT INTO quests (id, project_id, title, origin, held_since, created_at) VALUES ('q1', 'p1', '做城門', 'user', 't', 't');
    INSERT INTO run_sheet_entries (id, project_id, name, command, position, created_at, updated_at) VALUES ('r1', 'p1', 'Build', 'npm run build', 1, 't', 't');
    INSERT INTO lessons (id, project_id, version, trust, state, author_kind, author_id, created_at) VALUES ('l1', 'p1', 1, 'confirmed', 'active', 'member', 'm1', 't');
    ${extra}
  `);
  return { file, folder, db };
}

describe('an upgrade starts with a copy', () => {
  for (const at of [81, 92, 94, 102]) {
    test(`from schema ${at}: the first copy is at ${at}, holds everything, and opens in the LUDYN from before`, () => {
      const { file, folder, db: old } = oldDatabase(at);
      const held = contents(old);
      old.close();
      const db = openDatabase(file);
      assert.equal(version(db), migrations.length);
      assert.equal((db.prepare("SELECT title FROM quests WHERE id = 'q1'").get() as { title: string }).title, '做城門');
      db.close();

      // The one from before anything changed, then those the marked steps ask for; one only when the first step is marked.
      const expected = [...new Set([at + 1, ...MARKED.filter((one) => one > at)])].map((one) => `studio-before-${one}.sqlite`).sort();
      assert.deepEqual(copiesIn(folder), expected);
      const copy = openDatabase(path.join(folder, `studio-before-${at + 1}.sqlite`), migrations.slice(0, at));
      assert.equal(version(copy), at);
      assert.deepEqual(contents(copy), held);
      assert.equal((copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
      copy.close();

      openDatabase(file).close();
      assert.deepEqual(copiesIn(folder), expected, 'up to date now: opening it again makes no copy');
    });
  }

  test('what is still only in the write-ahead log is in the copy', () => {
    // Left open, so that nothing is written back; the rows below are then not in the database file itself.
    const { file, folder, db: old } = oldDatabase(81);
    old.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint = 0; INSERT INTO quests (id, project_id, title, origin, held_since, created_at) VALUES ('q2', 'p1', '最後一件', 'user', 't', 't');");
    assert.ok(statSync(`${file}-wal`).size > 0);
    const db = openDatabase(file);
    db.close();
    old.close();
    const copy = new DatabaseSync(path.join(folder, 'studio-before-82.sqlite'), { readOnly: true });
    assert.deepEqual((copy.prepare('SELECT id FROM quests ORDER BY id').all() as Array<{ id: string }>).map((one) => one.id), ['q1', 'q2']);
    copy.close();
  });

  test('a new database is not copied, and neither is one that is up to date', () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-upgrade-copy-'));
    folders.push(folder);
    openDatabase(path.join(folder, 'studio.sqlite')).close();
    openDatabase(path.join(folder, 'studio.sqlite')).close();
    assert.deepEqual(copiesIn(folder), []);
  });

  test('a database this build refuses (too new, or other steps under the same numbers) is refused before any copy', () => {
    const { file, folder, db } = oldDatabase(81);
    db.close();
    const other: Migration[] = migrations.map((one) => (one.version === 80 ? { ...one, name: 'another-step' } : one));
    for (let start = 0; start < 2; start++) {
      assert.throws(() => openDatabase(file, migrations.slice(0, 80)), SchemaTooNewError);
      assert.throws(() => openDatabase(file, other), MigrationMismatchError);
    }
    assert.deepEqual(copiesIn(folder), []);
  });

  for (const at of [81, 102]) {
    test(`from schema ${at}: when the copy cannot be made, no step runs; it goes on at a later start once it can`, () => {
      // Making the copy fails halfway: the copy's browser pairings cannot be emptied (a full disk stops in the same place).
      const table = at >= 90 ? 'browser_pairings' : 'boss_words';
      const exists = (db: DatabaseSync) => db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table) !== undefined;
      const { file, folder, db: old } = oldDatabase(at);
      // A schema from before these tables: a table of that name stands in, only to make the copy fail.
      if (!exists(old)) old.exec(`CREATE TABLE ${table} (id TEXT);`);
      const columns = (old.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number }>).filter((one) => one.notnull || one.name === 'id').map((one) => one.name);
      old.exec(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => "'x'").join(', ')}); CREATE TRIGGER no_copy BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
      const held = contents(old);
      old.close();
      assert.throws(() => openDatabase(file), (error: unknown) => error instanceof CopyFailedError && error.folder === folder && error.reason === 'disk full');
      assert.deepEqual(copiesIn(folder), [], 'no half copy, finished or not');
      const db = new DatabaseSync(file);
      assert.equal(version(db), at);
      assert.deepEqual(contents(db), held);
      db.exec('DROP TRIGGER no_copy');
      if (at < 90) db.exec(`DROP TABLE ${table}`);
      db.close();

      const later = openDatabase(file);
      assert.equal(version(later), migrations.length);
      later.close();
      assert.ok(existsSync(path.join(folder, `studio-before-${at + 1}.sqlite`)));
    });
  }

  test('what the user reads when the copy could not be made, in both languages; other failures read as before', () => {
    const failure = new StartFailure('The database could not be copied before the upgrade: disk full', { folder: 'C:\\x\\state', reason: 'disk full' });
    for (const [language, sentence] of [['zh-TW', '這次備份沒有存成，所以沒有繼續升級。你的資料都還在。'], ['en', 'The copy could not be saved, so the upgrade did not go on. Your data is still there.']] as const) {
      const words = startFailureWords(failure, language);
      for (const piece of [sentence, 'C:\\x\\state', 'disk full']) assert.ok(words.includes(piece), piece);
    }
    assert.equal(startFailureWords(new StartFailure('x'), 'zh-TW'), 'The local service could not start.\n\nx');
  });
});
