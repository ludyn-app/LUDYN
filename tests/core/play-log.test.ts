import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { PlayLog, taintSummary, withoutQuery } from '../../src/core/play/log.ts';

// The play window's operation log, taint marks and screenshots. Core only, no window.

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4d60000000049454e44ae426082', 'hex');

let dir: string;
let db: ReturnType<typeof openDatabase>;
let now: number;
let log: PlayLog;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-play-log-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', 'C:\\game', 'c:\\game', at, at);
  now = Date.parse('2026-11-28T08:00:00.000Z');
  log = new PlayLog(db, path.join(dir, 'play-shots'), () => now);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the operation log', () => {
  test('one row per action, blocked and refused too; the address loses its query and fragment; the target is cut to 200', () => {
    log.record({ projectId: 'prj_a', tabId: 'tab1', memberId: 'mbr_x', questId: 'qst_1', turnId: 'trn_1', action: 'open', url: 'http://localhost:5173/play?token=abc#s=1', result: 'ok' });
    now += 1000;
    log.record({ projectId: 'prj_a', tabId: 'tab1', memberId: 'mbr_x', action: 'click', target: 'x'.repeat(500), url: 'http://localhost:5173/play', result: 'ok' });
    now += 1000;
    log.record({ projectId: 'prj_a', tabId: 'tab1', memberId: 'mbr_x', action: 'open', url: 'https://other.example/?q=1', result: 'refused', reason: 'play_pass_refused' });
    const rows = log.list('prj_a', { tabId: 'tab1' });
    assert.deepEqual(rows.map((row) => [row.action, row.result]), [['open', 'ok'], ['click', 'ok'], ['open', 'refused']]);
    assert.equal(rows[0]!.url, 'http://localhost:5173/play');
    assert.equal(rows[0]!.questId, 'qst_1');
    assert.equal(rows[1]!.target.length, 200);
    assert.equal(rows[2]!.url, 'https://other.example/');
    assert.equal(rows[2]!.reason, 'play_pass_refused');
  });

  test('a navigation the page started itself is a row with no member, and so are the boss switches', () => {
    log.record({ projectId: 'prj_a', tabId: 'tab1', memberId: null, action: 'page-navigate', url: 'https://site-b.test/x?y', result: 'blocked', reason: 'pass_needed' });
    log.record({ projectId: 'prj_a', tabId: 'tab1', memberId: null, action: 'take-over', result: 'ok' });
    const rows = log.list('prj_a');
    assert.deepEqual(rows.map((row) => [row.memberId, row.action, row.result, row.url]), [[null, 'page-navigate', 'blocked', 'https://site-b.test/x'], [null, 'take-over', 'ok', '']]);
  });

  test('unknown actions and results are refused; list keeps the newest rows, oldest first', () => {
    assert.throws(() => log.record({ projectId: 'prj_a', memberId: 'mbr_x', action: 'drag' as never, result: 'ok' }), /Unknown play action/);
    assert.throws(() => log.record({ projectId: 'prj_a', memberId: 'mbr_x', action: 'click', result: 'maybe' as never }), /Unknown play result/);
    for (let i = 0; i < 5; i += 1) {
      log.record({ projectId: 'prj_a', memberId: 'mbr_x', action: 'key', target: `k${i}`, result: 'ok' });
    }
    assert.deepEqual(log.list('prj_a', { limit: 2 }).map((row) => row.target), ['k3', 'k4']);
  });

  test('withoutQuery keeps something readable for what is not a URL', () => {
    assert.equal(withoutQuery('https://a.example/p?q#h'), 'https://a.example/p');
    assert.equal(withoutQuery('not a url?secret=1'), 'not a url');
  });
});

describe('taint: "read this turn: <site>"', () => {
  test('only reading tools that went through on an external site mark the turn; local, project files and clicks do not', () => {
    const base = { projectId: 'prj_a', memberId: 'mbr_x', turnId: 'trn_1' } as const;
    log.record({ ...base, action: 'read', url: 'http://localhost:5173/', result: 'ok' });
    log.record({ ...base, action: 'read', url: 'http://127.0.0.1:8080/', result: 'ok' });
    log.record({ ...base, action: 'read', url: 'file:///C:/game/index.html', result: 'ok' });
    log.record({ ...base, action: 'click', url: 'https://clicked.example/', result: 'ok' });
    log.record({ ...base, action: 'read', url: 'https://refused.example/', result: 'refused' });
    assert.deepEqual(log.taints('mbr_x', 'trn_1'), []);
    log.record({ ...base, action: 'read', url: 'https://docs.example/a?b', result: 'ok' });
    now += 1;
    log.record({ ...base, action: 'console', url: 'http://192.168.1.20:3000/', result: 'ok' });
    now += 1;
    log.record({ ...base, action: 'network', url: 'https://docs.example/other', result: 'ok' });
    log.record({ ...base, action: 'screenshot', url: 'https://shots.example/', result: 'ok' });
    assert.deepEqual(log.taints('mbr_x', 'trn_1'), ['https://docs.example', 'http://192.168.1.20:3000', 'https://shots.example']);
    assert.deepEqual(log.taints('mbr_x', 'trn_2'), [], 'another turn is clean');
    assert.deepEqual(log.taints('mbr_y', 'trn_1'), [], 'another member is clean');
  });

  test('a taint line names three sites, then "and N more"', () => {
    assert.deepEqual(taintSummary(['a', 'b']), { sites: ['a', 'b'], more: 0 });
    assert.deepEqual(taintSummary(['a', 'b', 'c', 'd', 'e']), { sites: ['a', 'b', 'c'], more: 2 });
  });
});

describe('the ticket\'s "sites visited" row', () => {
  test('every origin opened or blocked this turn, opened winning over blocked', () => {
    const base = { projectId: 'prj_a', memberId: 'mbr_x', turnId: 'trn_1', action: 'open' } as const;
    log.record({ ...base, url: 'https://b.example/one', result: 'refused' });
    log.record({ ...base, url: 'http://localhost:5173/', result: 'ok' });
    log.record({ ...base, url: 'https://b.example/two', result: 'ok' });
    log.record({ ...base, url: 'https://c.example/', result: 'blocked' });
    log.record({ ...base, url: 'file:///C:/game/index.html', result: 'ok' });
    log.record({ ...base, turnId: 'trn_2', url: 'https://d.example/', result: 'ok' });
    log.record({ projectId: 'prj_a', memberId: 'mbr_x', turnId: 'trn_1', action: 'read', url: 'https://e.example/', result: 'ok' });
    assert.deepEqual(log.sitesTouched('mbr_x', 'trn_1'), [
      { origin: 'https://b.example', result: 'opened' },
      { origin: 'http://localhost:5173', result: 'opened' },
      { origin: 'https://c.example', result: 'blocked' },
      { origin: 'file:project', result: 'opened' },
    ]);
  });
});

describe('screenshots LUDYN took', () => {
  test('stored under the project folder with its sha256, one row, the address without its query', () => {
    const shot = log.storeShot({ projectId: 'prj_a', tabId: 'tab1', memberId: 'mbr_x', png: PNG, width: 1, height: 1, url: 'http://localhost:5173/?a=1' });
    assert.equal(path.dirname(shot.file), path.join(dir, 'play-shots', 'prj_a'));
    assert.ok(existsSync(shot.file));
    assert.deepEqual(readFileSync(shot.file), PNG);
    assert.equal(shot.sha256, createHash('sha256').update(PNG).digest('hex'));
    assert.equal(shot.url, 'http://localhost:5173/');
    assert.deepEqual(log.shot(shot.id), shot);
  });

  test('only PNG bytes with a positive size; a project id cannot leave the folder', () => {
    assert.throws(() => log.storeShot({ projectId: 'prj_a', memberId: 'mbr_x', png: Buffer.from('GIF89a........'), width: 1, height: 1 }), /must be a PNG/);
    assert.throws(() => log.storeShot({ projectId: 'prj_a', memberId: 'mbr_x', png: PNG, width: 0, height: 1 }), /positive width/);
    assert.throws(() => log.storeShot({ projectId: '..\\elsewhere', memberId: 'mbr_x', png: PNG, width: 1, height: 1 }), /Unexpected project id/);
  });
});
