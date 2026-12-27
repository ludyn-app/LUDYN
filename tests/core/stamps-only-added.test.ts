import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';

// The stamps are only ever added to, and the database itself refuses a change (the two tests).

const fresh = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db, migrations);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'game', 'C:/game', 'c:/game', 'x', 'x')").run();
  db.prepare("INSERT INTO quests (id, project_id, title, origin, held_since, created_at) VALUES ('q_a', 'prj_a', 'jump', 'boss', 'x', 'x')").run();
  db.prepare("INSERT INTO stamps (quest_id, at, kind, actor, actor_name, via) VALUES ('q_a', '2026-12-12T00:00:00Z', 'opened', 'boss', 'you', 'page')").run();
  return db;
};
const count = (db: DatabaseSync) => (db.prepare('SELECT COUNT(*) AS n FROM stamps').get() as { n: number }).n;

test('a stamp cannot be changed: the database refuses it and the stamp stays as it was', () => {
  const db = fresh();
  assert.throws(() => db.prepare("UPDATE stamps SET note = 'changed afterwards'").run(), /stamps are only ever added to/);
  assert.throws(() => db.prepare("UPDATE stamps SET kind = 'accepted', actor_name = 'someone else'").run(), /stamps are only ever added to/);
  assert.deepEqual({ ...(db.prepare('SELECT kind, actor_name, note FROM stamps').get() as object) }, { kind: 'opened', actor_name: 'you', note: '' });
  // Adding still works.
  db.prepare("INSERT INTO stamps (quest_id, at, kind, actor, actor_name, via) VALUES ('q_a', '2026-12-12T00:01:00Z', 'handed', 'boss', 'you', 'page')").run();
  assert.equal(count(db), 2);
});

test('deleting a project with stamps still works, and its stamps go with it', () => {
  const db = fresh();
  db.prepare("DELETE FROM projects WHERE id = 'prj_a'").run();
  assert.equal(count(db), 0);
  const again = fresh();
  again.prepare("DELETE FROM quests WHERE id = 'q_a'").run();
  assert.equal(count(again), 0);
});

test('a stamp cannot be deleted on its own or replaced by one with the same number', () => {
  const db = fresh();
  assert.throws(() => db.prepare('DELETE FROM stamps').run(), /stamps are only ever added to/);
  const sequence = (db.prepare('SELECT sequence FROM stamps').get() as { sequence: number }).sequence;
  assert.throws(
    () => db.prepare("INSERT OR REPLACE INTO stamps (sequence, quest_id, at, kind, actor, actor_name, via) VALUES (?, 'q_a', 'x', 'accepted', 'boss', 'someone else', 'page')").run(sequence),
    /stamps are only ever added to/,
  );
  assert.equal(count(db), 1);
  assert.deepEqual({ ...(db.prepare('SELECT kind, actor_name FROM stamps').get() as object) }, { kind: 'opened', actor_name: 'you' });
});
