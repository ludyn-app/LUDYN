import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { WindowPasses } from '../../src/core/play/passes.ts';

// The window hears whenever a member's passes change (asked, stamped, taken back, sent, dried, revoked, stopped,
// ended with the quest), so the waiting tray and the work area read them again. Refusals tell nothing.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let passes: WindowPasses;
let heard: string[];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-pass-changed-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', dir, 'k', 'x', 'x');
  passes = new WindowPasses(db);
  heard = [];
  passes.onChanged = (memberId) => heard.push(memberId);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const ask = (memberId = 'mbr_x', questId: string | null = null) => passes.ask({ projectId: 'prj_a', memberId, questId, sites: ['https://商店.example'], level: 'operate' });

test('asked, stamped, taken back, stamped again and sent: each tells the member', () => {
  const pass = ask();
  assert.deepEqual(heard, ['mbr_x'], 'asked');
  passes.stampGrant(pass.id, { heldMs: 800 });
  passes.withdraw(pass.id);
  passes.stampRefuse(pass.id);
  passes.sendNow(pass.id);
  assert.deepEqual(heard, ['mbr_x', 'mbr_x', 'mbr_x', 'mbr_x', 'mbr_x']);
  assert.equal(passes.get(pass.id).state, 'refused');
});

test('granted then revoked; a stop and the quest end tell the members whose passes they ended; nothing ended, nothing told', () => {
  const one = ask('mbr_x', 'qst_1');
  passes.grant(one.id);
  heard = [];
  passes.revoke(one.id);
  assert.deepEqual(heard, ['mbr_x']);
  const two = ask('mbr_y', 'qst_2');
  passes.grant(two.id);
  ask('mbr_y', 'qst_2');
  heard = [];
  assert.equal(passes.revokeOnStop('mbr_y', 'qst_2'), 2);
  assert.deepEqual(heard, ['mbr_y']);
  heard = [];
  assert.equal(passes.revokeOnStop('mbr_y', 'qst_2'), 0);
  assert.deepEqual(heard, [], 'nothing left to stop');
  const three = ask('mbr_z', 'qst_3');
  passes.grant(three.id);
  heard = [];
  assert.equal(passes.endWithQuest('qst_3'), 1);
  assert.deepEqual(heard, ['mbr_z']);
  heard = [];
  assert.equal(passes.endWithQuest('qst_3'), 0);
  assert.deepEqual(heard, []);
});

test('refused calls tell nothing: too short a hold, answered twice, an unknown pass', () => {
  const pass = ask();
  heard = [];
  assert.throws(() => passes.stampGrant(pass.id, { heldMs: 799 }), (error: unknown) => (error as { code?: string }).code === 'hold_to_allow');
  passes.stampRefuse(pass.id);
  heard = [];
  assert.throws(() => passes.stampGrant(pass.id, { heldMs: 900 }), (error: unknown) => (error as { code?: string }).code === 'window_pass_answered');
  assert.throws(() => passes.withdraw('wps_nope'), (error: unknown) => (error as { code?: string }).code === 'window_pass_not_found');
  assert.deepEqual(heard, []);
});
