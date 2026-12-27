import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { serializeChapter } from '../../src/core/design/format.ts';
import { DesignStore, diffLines } from '../../src/core/design/store.ts';

// This computer's side of the design doc: accepted versions, writing only over the accepted version, changes made
// outside LUDYN. Core only.

let dir: string;
let projectFolder: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
const user = { kind: 'user' as const, id: '' };
const chapter = (body: string) => serializeChapter({ id: 'k7m2q9', ready: false, numbers: false, title: '核心循環', body });
const onDisk = () => readFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), 'utf8');

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-store-'));
  projectFolder = path.join(dir, 'game');
  mkdirSync(projectFolder);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  for (const id of ['prj_a', 'prj_b']) db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, projectFolder, `${id}-key`, at, at);
  store = new DesignStore(db, () => projectFolder);
  store.register('prj_a', 'design-doc');
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('writing only over the accepted version', () => {
  test('a new chapter is written and accepted; each later write is a new revision with its source', () => {
    const first = store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    assert.deepEqual(first, { written: true, revision: 1 });
    assert.equal(onDisk(), chapter('採集。'));
    const second = store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集、合成。'), 'member_redraft', { kind: 'member', id: 'mbr_x' });
    assert.deepEqual(second, { written: true, revision: 2 });
    const accepted = store.accepted('prj_a', 'k7m2q9')!;
    assert.equal(accepted.revision, 2);
    assert.equal(accepted.source, 'member_redraft');
    assert.deepEqual(store.history('prj_a', 'k7m2q9').map((r) => [r.revision, r.source, r.keptOnly]), [[1, 'user', false], [2, 'member_redraft', false]]);
  });

  test('changed outside: nothing is written, and the answer carries the disk text', () => {
    store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), chapter('別人改的。'));
    const tried = store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('我打的。'), 'user', user);
    assert.deepEqual(tried, { written: false, outside: { state: 'changed', text: chapter('別人改的。') } });
    assert.equal(onDisk(), chapter('別人改的。'), 'the outside change was not overwritten');
    assert.equal(store.accepted('prj_a', 'k7m2q9')!.revision, 1, 'and it does not count yet');
  });

  test('only newlines (CRLF/LF) or a BOM differing is not a change outside', () => {
    store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), chapter('採集。').replace(/\n/g, '\r\n'));
    assert.equal(store.diskState('prj_a', 'k7m2q9').state, 'same', 'CRLF');
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), `﻿${chapter('採集。')}`);
    assert.equal(store.diskState('prj_a', 'k7m2q9').state, 'same', 'BOM');
  });

  test('one character of content differing is a change outside', () => {
    store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), chapter('採集!').replace(/\n/g, '\r\n'));
    assert.equal(store.diskState('prj_a', 'k7m2q9').state, 'changed');
  });

  test('writing follows the disk\'s current newlines and BOM, so git\'s conversion is never undone', () => {
    store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), `﻿${chapter('採集。').replace(/\n/g, '\r\n')}`);
    const wrote = store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集、合成。'), 'user', user);
    assert.deepEqual(wrote, { written: true, revision: 2 });
    assert.equal(onDisk(), `﻿${chapter('採集、合成。').replace(/\n/g, '\r\n')}`);
    assert.equal(store.accepted('prj_a', 'k7m2q9')!.text, onDisk(), 'the accepted version is what was written');
  });

  test('a new chapter never overwrites a file that is already there', () => {
    mkdirSync(path.join(projectFolder, 'design-doc'));
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), 'someone else');
    assert.throws(() => store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('x'), 'user', user), (error: unknown) => (error as { code?: string }).code === 'file_exists');
  });
});

describe('changes made outside LUDYN', () => {
  test('use the outside version: it becomes the accepted version, from outside or from git', () => {
    store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), chapter('從 git 來的。'));
    assert.equal(store.adoptOutside('prj_a', 'k7m2q9', 'git'), 2);
    assert.equal(store.accepted('prj_a', 'k7m2q9')!.source, 'git');
    assert.equal(store.diskState('prj_a', 'k7m2q9').state, 'same');
  });

  test('go back to LUDYN\'s version: the disk text is kept first (never lost), the accepted one is written back', () => {
    store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    writeFileSync(path.join(projectFolder, 'design-doc', '核心循環.md'), chapter('隊員自己改的。'));
    const kept = store.revertOutside('prj_a', 'k7m2q9');
    assert.equal(onDisk(), chapter('採集。'));
    assert.equal(store.accepted('prj_a', 'k7m2q9')!.revision, 1, 'the accepted version did not move');
    const keptOne = store.history('prj_a', 'k7m2q9').find((r) => r.revision === kept)!;
    assert.equal(keptOne.text, chapter('隊員自己改的。'));
    assert.equal(keptOne.keptOnly, true);
  });

  test('a deleted file is "missing"; going back writes it again', () => {
    store.write('prj_a', 'k7m2q9', '核心循環.md', chapter('採集。'), 'user', user);
    unlinkSync(path.join(projectFolder, 'design-doc', '核心循環.md'));
    assert.deepEqual(store.diskState('prj_a', 'k7m2q9'), { state: 'missing' });
    store.revertOutside('prj_a', 'k7m2q9');
    assert.equal(onDisk(), chapter('採集。'));
  });

  test('two projects (two checkouts of one repo) with the same chapter id keep separate versions', () => {
    store.register('prj_b', 'design-doc');
    store.adopt('prj_a', 'k7m2q9', '核心循環.md', 'A', 'user', user);
    store.adopt('prj_b', 'k7m2q9', '核心循環.md', 'B', 'user', user);
    assert.equal(store.accepted('prj_a', 'k7m2q9')!.text, 'A');
    assert.equal(store.accepted('prj_b', 'k7m2q9')!.text, 'B');
    assert.equal(store.accepted('prj_b', 'k7m2q9')!.revision, 1);
  });

  test('the folder must stay inside the project; confirming once is recorded', () => {
    for (const bad of ['..', '../x', 'C:\\x', '/x', 'a//b', '']) assert.throws(() => store.register('prj_a', bad), (error: unknown) => (error as { code?: string }).code === 'invalid_folder', bad);
    assert.equal(store.doc('prj_a')!.confirmedAt, null);
    store.confirm('prj_a');
    assert.notEqual(store.doc('prj_a')!.confirmedAt, null);
  });
});

describe('line diff', () => {
  test('removed, added and kept lines in order; CRLF against LF is not a change', () => {
    assert.deepEqual(diffLines('a\nb\nc', 'a\nx\nc\nd'), [
      { op: 'same', line: 'a' },
      { op: 'del', line: 'b' },
      { op: 'add', line: 'x' },
      { op: 'same', line: 'c' },
      { op: 'add', line: 'd' },
    ]);
    assert.ok(diffLines('a\r\nb', 'a\nb').every((line) => line.op === 'same'));
  });
});
