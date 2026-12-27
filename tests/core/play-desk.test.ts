import assert from 'node:assert/strict';
import { NOTHING_AROUND } from '../../src/core/play/fence.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { OPERATOR_HOLD_MS, PlayDesk, type GateInput } from '../../src/core/play/desk.ts';
import { PlayLog } from '../../src/core/play/log.ts';
import { WindowPasses } from '../../src/core/play/passes.ts';

// The gate every member tool call passes before anything reaches the page. Core only, no window.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let now: number;
let passes: WindowPasses;
let log: PlayLog;
let desk: PlayDesk;
const fresh = () => new PlayDesk(db, passes, log, () => now);
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-play-desk-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  for (const id of ['prj_a', 'prj_b']) db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `C:\\${id}`, `c:\\${id}`, at, at);
  now = Date.parse('2026-11-28T08:00:00.000Z');
  passes = new WindowPasses(db, () => now);
  log = new PlayLog(db, path.join(dir, 'play-shots'), () => now);
  desk = fresh();
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = (tabId: string, tool: GateInput['tool'], more: Partial<GateInput> = {}): ReturnType<PlayDesk['gate']> =>
  desk.gate({ projectId: 'prj_a', tabId, memberId: 'mbr_x', questId: 'qst_1', turnId: 'trn_1', tool, around: NOTHING_AROUND, ...more });

describe('the fence at the gate', () => {
  test('local addresses open and can be operated by default; an external site needs a window pass, then stops at "operate"', () => {
    const tab = desk.openTab('prj_a');
    assert.deepEqual(call(tab.id, 'play_open', { url: 'http://localhost:5173/' }), { ok: true });
    desk.pageAt(tab.id, 'http://localhost:5173/', 'Game');
    assert.deepEqual(call(tab.id, 'play_click'), { ok: true });
    assert.deepEqual(call(tab.id, 'play_open', { url: 'https://other.example/' }), { ok: false, code: 'play_pass_needed' });
    const pass = passes.ask({ projectId: 'prj_a', memberId: 'mbr_x', questId: 'qst_1', sites: ['https://other.example'], level: 'operate' });
    passes.grant(pass.id, { level: 'view', expires: '30m' });
    assert.deepEqual(call(tab.id, 'play_open', { url: 'https://other.example/' }), { ok: true });
    desk.pageAt(tab.id, 'https://other.example/', 'Other');
    assert.deepEqual(call(tab.id, 'play_read'), { ok: true });
    assert.deepEqual(call(tab.id, 'play_click'), { ok: false, code: 'play_level_too_low', level: 'view' }, 'the boss lowered it to view');
  });

  test('scripts only on local pages; never-allowed addresses answer play_address_blocked', () => {
    const tab = desk.openTab('prj_a');
    desk.pageAt(tab.id, 'https://other.example/', '');
    assert.deepEqual(call(tab.id, 'play_script'), { ok: false, code: 'play_script_not_local' });
    assert.deepEqual(call(tab.id, 'play_open', { url: 'javascript:alert(1)' }), { ok: false, code: 'play_address_blocked' });
    desk.pageAt(tab.id, 'http://localhost:5173/', '');
    assert.deepEqual(call(tab.id, 'play_script'), { ok: false, code: 'play_level_too_low', level: 'operate' }, 'local is "operate" by default; scripts need the allowed list');
    passes.allow('prj_a', { origin: 'http://localhost:5173', level: 'script' });
    assert.deepEqual(call(tab.id, 'play_script'), { ok: true });
  });

  test('a tab of another project, or one that does not exist, is not found', () => {
    const other = desk.openTab('prj_b');
    assert.deepEqual(call(other.id, 'play_read'), { ok: false, code: 'play_tab_not_found' });
    assert.deepEqual(call('tab_nothing', 'play_read'), { ok: false, code: 'play_tab_not_found' });
  });

  test('every refusal is logged as an action row with its code', () => {
    const tab = desk.openTab('prj_a');
    call(tab.id, 'play_open', { url: 'https://other.example/?secret=1' });
    const rows = log.list('prj_a');
    assert.deepEqual(rows.map((row) => [row.memberId, row.action, row.result, row.reason, row.url]), [['mbr_x', 'open', 'blocked', 'play_pass_needed', 'https://other.example/']]);
  });
});

describe('one operator per tab; the boss first', () => {
  test('another member is answered play_taken_over with who, until the first has been idle for the hold time', () => {
    const tab = desk.openTab('prj_a');
    desk.pageAt(tab.id, 'http://localhost:5173/', '');
    assert.deepEqual(call(tab.id, 'play_click'), { ok: true });
    assert.deepEqual(call(tab.id, 'play_click', { memberId: 'mbr_y', questId: 'qst_2' }), { ok: false, code: 'play_taken_over', by: 'mbr_x' });
    now += OPERATOR_HOLD_MS - 1;
    assert.equal(call(tab.id, 'play_click', { memberId: 'mbr_y', questId: 'qst_2' }).ok, false);
    now += 1;
    assert.deepEqual(call(tab.id, 'play_click', { memberId: 'mbr_y', questId: 'qst_2' }), { ok: true });
    assert.equal(desk.tab('prj_a', tab.id)!.operator, 'mbr_y');
  });

  test('take-over: members are answered play_taken_over until hand-back; the switches are logged without a member', () => {
    const tab = desk.openTab('prj_a');
    desk.pageAt(tab.id, 'http://localhost:5173/', '');
    assert.deepEqual(call(tab.id, 'play_click'), { ok: true });
    desk.takeOver('prj_a', tab.id);
    assert.deepEqual(call(tab.id, 'play_click'), { ok: false, code: 'play_taken_over', by: 'boss' });
    desk.handBack('prj_a', tab.id);
    assert.deepEqual(call(tab.id, 'play_click'), { ok: true }, 'the first action after hand-back goes through');
    const switches = log.list('prj_a').filter((row) => row.memberId === null).map((row) => row.action);
    assert.deepEqual(switches, ['take-over', 'hand-back']);
  });

  test('stop: the quest\'s window passes are taken back, the next call answers play_stopped once, then external needs a new pass', () => {
    const tab = desk.openTab('prj_a');
    const pass = passes.ask({ projectId: 'prj_a', memberId: 'mbr_x', questId: 'qst_1', sites: ['https://other.example'], level: 'operate' });
    passes.grant(pass.id, { expires: 'quest_end' });
    desk.pageAt(tab.id, 'https://other.example/', '');
    assert.deepEqual(call(tab.id, 'play_click'), { ok: true });
    now += OPERATOR_HOLD_MS * 2; // the operator hold has run out; stop still knows who acted last
    assert.equal(desk.stop('prj_a', tab.id, null), 1);
    assert.equal(passes.get(pass.id).state, 'revoked');
    assert.deepEqual(call(tab.id, 'play_click'), { ok: false, code: 'play_stopped' });
    assert.deepEqual(call(tab.id, 'play_click'), { ok: false, code: 'play_pass_needed' });
    desk.pageAt(tab.id, 'http://localhost:5173/', '');
    assert.deepEqual(call(tab.id, 'play_click'), { ok: true }, 'local by default is not a pass and is not taken back');
  });
});

describe('tabs across a restart', () => {
  test('tabs open at close come back not loaded; closed ones do not', () => {
    const kept = desk.openTab('prj_a');
    desk.pageAt(kept.id, 'http://localhost:5173/level/2', 'Level 2');
    const closed = desk.openTab('prj_a');
    desk.closeTab('prj_a', closed.id);
    desk = fresh();
    const tabs = desk.tabs('prj_a');
    assert.deepEqual(tabs.map((tab) => [tab.id, tab.url, tab.title, tab.waitingToLoad, tab.operator, tab.takenOver]), [[kept.id, 'http://localhost:5173/level/2', 'Level 2', true, null, false]]);
  });
});
