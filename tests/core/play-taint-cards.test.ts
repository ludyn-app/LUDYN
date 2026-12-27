import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { PlayLog } from '../../src/core/play/log.ts';
import { Worksheet } from '../../src/core/worksheet/worksheet.ts';

// Every heavy card of a turn that read external sites before it says so.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let now: number;
let log: PlayLog;
let sheet: Worksheet;
const T0 = Date.parse('2026-11-29T03:00:00.000Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-taint-cards-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', dir, 'k', 'x', 'x');
  now = T0;
  log = new PlayLog(db, path.join(dir, 'shots'), () => now);
  sheet = new Worksheet(db, new EventHub());
  sheet.readSites = (memberId, turnId, before) => log.taintsBefore(memberId, turnId, before);
  db.prepare("INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at) VALUES ('trn_1', 'ses_1', 'mbr_x', 'claude-code', ?), ('trn_2', 'ses_1', 'mbr_x', 'claude-code', ?)").run(iso(0), iso(500));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const read = (s: number, url: string, turnId = 'trn_1', action: 'read' | 'open' = 'read', result: 'ok' | 'blocked' = 'ok') => {
  now = T0 + s * 1000;
  log.record({ projectId: 'prj_a', tabId: 'tab_1', memberId: 'mbr_x', turnId, action, url, result });
};
const card = (id: string, s: number, heavy: boolean, turnId = 'trn_1') =>
  db.prepare("INSERT INTO sheet_items (id, turn_id, member_id, kind, state, data, created_at) VALUES (?, ?, 'mbr_x', 'permission', 'answered', ?, ?)").run(id, turnId, JSON.stringify({ source: 'hook', tool: 'Bash', command: 'rm -rf build', heavy: heavy ? { reasons: ['delete'] } : null }), iso(s));
const items = (turnId: string) => sheet.turnsOf('mbr_x').find((turn) => turn.id === turnId)!.items;

describe('the "read this round" line on heavy cards', () => {
  test('a heavy card made after external reads in its turn carries them, in the order first read; one made before does not', () => {
    card('itm_before', 5, true);
    read(10, 'https://商店.example/頁?token=秘密');
    read(20, 'https://b.example/x');
    read(30, 'https://商店.example/別頁'); // read again: still listed once, at its first place
    card('itm_after', 40, true);
    card('itm_light', 41, false);
    read(50, 'https://c.example/'); // after the card: not on it
    const byId = new Map(items('trn_1').map((item) => [item.id, item]));
    assert.equal(byId.get('itm_before')!.taint, undefined, 'nothing read yet');
    assert.deepEqual(byId.get('itm_after')!.taint, [new URL('https://商店.example/').origin, 'https://b.example']);
    assert.equal(byId.get('itm_light')!.taint, undefined, 'not heavy: no line');
  });

  test('local pages, blocked opens and another turn\'s reads do not count', () => {
    read(10, 'http://localhost:5173/');
    read(11, 'http://127.0.0.1:8080/');
    read(12, 'https://blocked.example/', 'trn_1', 'open', 'blocked');
    read(13, 'https://other-turn.example/', 'trn_2');
    card('itm_1', 20, true);
    assert.equal(items('trn_1')[0]!.taint, undefined);
    card('itm_2', 600, true, 'trn_2');
    assert.deepEqual(items('trn_2')[0]!.taint, ['https://other-turn.example']);
  });

  test('an own tool\'s heavy card, still waiting, carries it too (the tray presents cards the same way)', () => {
    read(10, 'https://a.example/');
    db.prepare("INSERT INTO sheet_items (id, turn_id, member_id, kind, state, data, created_at) VALUES ('itm_w', 'trn_1', 'mbr_x', 'permission', 'waiting', ?, ?)").run(JSON.stringify({ source: 'hook', tool: 'own / tool', heavy: { reasons: ['own-tool'] } }), iso(20));
    assert.deepEqual(items('trn_1').find((item) => item.id === 'itm_w')!.taint, ['https://a.example']);
  });
});
