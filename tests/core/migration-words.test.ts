import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { migrate, type Migration } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';

// The comments in the migrations' SQL may be reworded: SQLite keeps some of them in its own record of a table, so an old
// database and a new one can differ there, and in nothing else. A database made with other comments than today's
// comes to the same tables, indexes and triggers. Every tenth version is tried here (each takes a fifth of a second).

const other = migrations.map((one): Migration => ({ ...one, sql: one.sql.replace(/--[^\n]*/g, '-- worded otherwise once') }));

/** What a statement makes: without its comments and spacing. */
const shape = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').trim();
const rowsOf = (db: DatabaseSync) => db.prepare('SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name').all() as Array<{ type: string; name: string; sql: string }>;
const made = (db: DatabaseSync) => rowsOf(db).map((one) => [one.type, one.name, shape(one.sql)]);
const texts = (db: DatabaseSync) => rowsOf(db).map((one) => one.sql).join('\n');

describe('the words of the comments in the migrations do not matter to a database', () => {
  const now = new DatabaseSync(':memory:');
  migrate(now, migrations);
  const wanted = made(now);

  test('there is something to compare, and the comments really reach the database', () => {
    assert.ok(wanted.length > 200);
    const once = new DatabaseSync(':memory:');
    migrate(once, other);
    assert.ok(texts(once).includes('worded otherwise once'));
    assert.notEqual(texts(once), texts(now));
    once.close();
  });

  test('from versions along the way: the same tables, indexes and triggers, and a sound database', () => {
    const from = [...migrations.keys()].filter((at) => at % 10 === 1);
    for (const at of [...from, migrations.length - 1, migrations.length]) {
      const db = new DatabaseSync(':memory:');
      migrate(db, other.slice(0, at));
      const applied = migrate(db, migrations);
      assert.equal(applied.length, migrations.length - at, `from ${at}`);
      assert.deepEqual(made(db), wanted, `from ${at}`);
      assert.deepEqual({ ...db.prepare('PRAGMA integrity_check').get() }, { integrity_check: 'ok' }, `from ${at}`);
      db.close();
    }
  });
});
