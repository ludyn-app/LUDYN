import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { PASS_WAIT_MS, WindowPasses } from '../../src/core/play/passes.ts';

// An answer in wet ink is an answer. Neither the 10-minute sweep nor a member's waiting tool call counts the pass as
// "no answer" while the user's answer is drying.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let now: number;
let passes: WindowPasses;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-pass-ink-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', dir, 'k', 'x', 'x');
  now = Date.parse('2026-11-29T05:00:00.000Z');
  passes = new WindowPasses(db, () => now);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const ask = () => passes.ask({ projectId: 'prj_a', memberId: 'mbr_x', questId: null, sites: ['https://商店.example'], level: 'operate' });

test('stamped just before 10 minutes run out: the sweep leaves it waiting; when it dries it is granted', () => {
  const pass = ask();
  now += PASS_WAIT_MS - 1000;
  passes.stampGrant(pass.id, { heldMs: 800 });
  now += 2000; // past the 10 minutes while the ink is wet
  assert.equal(passes.get(pass.id).state, 'waiting', 'not "no answer"');
  assert.equal(passes.sendNow(pass.id).state, 'granted');
});

test('a waiting tool call whose wait ends during the wet ink gets the answer when it dries, not "no answer"', async () => {
  const pass = ask();
  const answered = passes.whenAnswered(pass.id, 50);
  passes.stampGrant(pass.id, { heldMs: 900 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(passes.get(pass.id).state, 'waiting');
  passes.sendNow(pass.id);
  const ended = await answered;
  assert.deepEqual([ended.state, ended.endedWhy], ['granted', null]);
});

test('taken back, the wait goes on as before and ends as "no answer"', async () => {
  const pass = ask();
  const answered = passes.whenAnswered(pass.id, 80);
  passes.stampRefuse(pass.id);
  passes.withdraw(pass.id);
  const ended = await answered;
  assert.deepEqual([ended.state, ended.endedWhy], ['refused', 'no_answer']);
});
