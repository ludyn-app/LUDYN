import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { copyDatabase, NOT_COPIED_TABLES, openDatabase, UNFINISHED } from '../../src/core/db/database.ts';
import { migrations as shipped } from '../../src/core/db/migrations/index.ts';

// A paired browser's key hash is as good as its key, so no copy of the database carries it; pairings made before the
// challenge are removed.
describe('copies of the database and the browsers\' key hashes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-copies-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const HASH = 'ab'.repeat(32);
  const pair = (db: DatabaseSync, id: string, at: string, hash = HASH) => db.prepare('INSERT INTO browser_pairings (id, browser, key_hash, paired_at) VALUES (?, ?, ?, ?)').run(id, 'chrome', hash, at);

  test('a copy (a backup, the copy before a migration) has no browser pairings, not even in a freed page', () => {
    const db = openDatabase(path.join(dir, 'studio.sqlite'));
    pair(db, 'bpr_one', '2026-12-15T00:00:00.000Z');
    const copy = path.join(dir, 'copy.sqlite');
    copyDatabase(db, copy);
    db.close();
    assert.ok(NOT_COPIED_TABLES.includes('browser_pairings'));
    const copied = new DatabaseSync(copy);
    assert.equal((copied.prepare('SELECT COUNT(*) AS n FROM browser_pairings').get() as { n: number }).n, 0);
    copied.close();
    const bytes = readFileSync(copy);
    assert.equal(bytes.includes(Buffer.from(HASH, 'utf8')), false, 'the hash is nowhere in the copy\'s file');
    assert.equal(bytes.includes(Buffer.from('bpr_one', 'utf8')), false);
  });

  test('28-N1: the copy is made under an unfinished name and renamed once emptied; nothing unfinished is left', () => {
    const db = openDatabase(path.join(dir, 'studio.sqlite'));
    pair(db, 'bpr_one', '2026-12-15T00:00:00.000Z');
    copyDatabase(db, path.join(dir, 'copy.sqlite'));
    db.close();
    assert.equal(UNFINISHED, '.unfinished');
    assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('copy')), ['copy.sqlite']);
  });

  test('28-N1: unfinished copies a crash left (beside the database and in backups) are deleted at the next start', () => {
    const state = path.join(dir, 'state');
    mkdirSync(path.join(state, 'backups'), { recursive: true });
    const left = [path.join(state, 'studio-before-90.sqlite.unfinished'), path.join(state, 'studio-before-90.sqlite.unfinished-journal'), path.join(state, 'backups', 'studio-2026-12-14T10-00-00-000Z.sqlite.unfinished')];
    for (const file of left) writeFileSync(file, HASH);
    const kept = path.join(state, 'backups', 'studio-2026-12-13T10-00-00-000Z.sqlite');
    writeFileSync(kept, 'a finished copy');
    openDatabase(path.join(state, 'studio.sqlite')).close();
    for (const file of left) assert.equal(existsSync(file), false, file);
    assert.equal(existsSync(kept), true, 'a finished copy stays');
  });

  test('the copy made before a migration that asks for one carries no pairing either', () => {
    const file = path.join(dir, 'studio.sqlite');
    const before = openDatabase(file, shipped.slice(0, 90));
    pair(before, 'bpr_two', '2026-12-15T00:00:00.000Z');
    before.close();
    const later = [...shipped.slice(0, 90), { version: 91, name: 'needs-a-copy', backup: true, sql: 'SELECT 1;' }];
    openDatabase(file, later).close();
    const bytes = readFileSync(path.join(dir, 'studio-before-91.sqlite'));
    assert.equal(bytes.includes(Buffer.from(HASH, 'utf8')), false);
  });

  test('migration 91 removes the pairings made before the challenge, and keeps the later ones', () => {
    const file = path.join(dir, 'studio.sqlite');
    const before = openDatabase(file, shipped.slice(0, 90));
    pair(before, 'bpr_old', '2026-12-14T09:00:00.000Z', 'cd'.repeat(32));
    pair(before, 'bpr_new', '2026-12-14T11:00:00.000Z', 'ef'.repeat(32));
    before.close();
    const db = openDatabase(file);
    assert.deepEqual((db.prepare('SELECT id FROM browser_pairings ORDER BY id').all() as Array<{ id: string }>).map((one) => one.id), ['bpr_new']);
    db.close();
  });
});

// One list of 3D formats for the art page, the whiteboard page and core.
describe('the 3D formats art references know', () => {
  test('one list; a name or a path, any case', async () => {
    const { ART_MODEL_EXTENSIONS, isArtModel } = await import('../../src/shared/art-paste.ts');
    assert.deepEqual([...ART_MODEL_EXTENSIONS], ['.obj']);
    assert.equal(isArtModel('house.OBJ'), true);
    assert.equal(isArtModel('C:/models/house.obj'), true);
    assert.equal(isArtModel('house.obj.png'), false);
    assert.equal(isArtModel('house.png'), false);
  });
});
