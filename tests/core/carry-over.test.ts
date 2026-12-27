import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CarryOver } from '../../src/core/carry-over/carry-over.ts';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { EventHub } from '../../src/core/events.ts';

// Carry-over notes (own ideas 2.4): LUDYN asks when the user says so or by itself at 90% once a round ends, once a
// conversation; nothing switches until the note is in and the user has pressed "New conversation, carry on"; what was
// queued waits until then, or until the user stops waiting.

const setUp = (options: { percent?: number | null; canHandIn?: boolean } = {}) => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db, migrations);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'game', 'C:/game', 'c:/game', 'x', 'x')").run();
  db.prepare("INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES ('mbr_a', 'prj_a', 'engineer', 'claude-code', '阿澈', 0, 'x', 'x')").run();
  db.prepare("INSERT INTO quests (id, project_id, title, origin, held_since, created_at) VALUES ('qst_a', 'prj_a', '存檔系統', 'boss', 'x', 'x')").run();
  const state = { session: 'ses_1' as string | null, percent: options.percent ?? 78, turn: false, canHandIn: options.canHandIn ?? true };
  const told: string[] = [];
  const released: string[] = [];
  const box: string[] = [];
  const carryOver = new CarryOver({
    db,
    events: new EventHub(),
    member: (id) => (id === 'mbr_a' ? { id, name: '阿澈', projectId: 'prj_a' } : undefined),
    running: () => state.session,
    contextPercent: () => state.percent,
    inTurn: () => state.turn,
    canHandIn: () => state.canHandIn,
    languageOf: () => 'zh-TW',
    questOf: () => ({ id: 'qst_a', title: '存檔系統' }),
    tell: (_member, text) => told.push(text),
    release: (member) => released.push(member),
    leaveInBox: (_member, text) => box.push(text),
  });
  return { db, carryOver, state, told, released, box };
};
const parts = { doing: '做存檔系統', progress: 'SaveSlot.ts 寫好了\n測試還沒過', next: '修 load 的測試', watch: '不要動 v1 的存檔格式' };

test('asked during a round, it goes in when the round ends; what is queued waits meanwhile', () => {
  const { carryOver, state, told } = setUp();
  state.turn = true;
  const note = carryOver.ask('mbr_a');
  assert.deepEqual([note.state, note.sent, note.auto, note.questTitle], ['asking', false, false, '存檔系統']);
  assert.equal(told.length, 0, 'not in the middle of the round');
  assert.equal(carryOver.holds('mbr_a'), true);
  state.turn = false;
  carryOver.turnFinished('mbr_a');
  assert.equal(told.length, 1);
  assert.match(told[0]!, /^［LUDYN］context 快滿了。請先寫一張接續單.*用 hand_in_carry_over 工具交回來。寫完先停下，不要繼續做。$/);
  assert.equal(carryOver.status('mbr_a').note?.sent, true);
  assert.throws(() => carryOver.ask('mbr_a'), /already being written/);
});

test('at 90% LUDYN asks by itself when a round ends, once a conversation; not at 89%, not for a CLI without the tools', () => {
  const low = setUp({ percent: 89 });
  low.carryOver.turnFinished('mbr_a');
  assert.equal(low.told.length, 0);
  const none = setUp({ percent: 95, canHandIn: false });
  none.carryOver.turnFinished('mbr_a');
  assert.equal(none.told.length, 0);
  assert.throws(() => none.carryOver.ask('mbr_a'), /cannot use LUDYN's tools/);

  const { carryOver, state, told, released } = setUp({ percent: 92 });
  carryOver.decline('mbr_a');
  assert.equal(carryOver.status('mbr_a').declined, true);
  carryOver.turnFinished('mbr_a');
  const note = carryOver.status('mbr_a').note!;
  assert.deepEqual([note.state, note.auto, told.length], ['asking', true, 1], '"Not now" at 75% does not stop the one at 90%');
  // Stopped waiting: not asked again in this conversation; what waited is let go.
  carryOver.stopWaiting(note.id);
  assert.deepEqual(released, ['mbr_a']);
  assert.equal(carryOver.holds('mbr_a'), false);
  carryOver.turnFinished('mbr_a');
  assert.equal(told.length, 1);
  // A new conversation asks again.
  state.session = 'ses_2';
  carryOver.turnFinished('mbr_a');
  assert.equal(told.length, 2);
});

test('handed in: the user reads it, may change a part (the member\'s words kept), ask again; the first message is one line', () => {
  const { carryOver, told } = setUp();
  assert.throws(() => carryOver.handIn('mbr_a', parts), /has not asked/);
  const asked = carryOver.ask('mbr_a');
  assert.throws(() => carryOver.handIn('mbr_a', { ...parts, next: '' }), /next must be text/);
  assert.throws(() => carryOver.handIn('mbr_a', { ...parts, watch: 'x'.repeat(1001) }), /watch must be text of 1-1000/);
  carryOver.handIn('mbr_a', parts);
  const ready = carryOver.status('mbr_a').note!;
  assert.deepEqual([ready.id, ready.state, ready.written.progress], [asked.id, 'ready', 'SaveSlot.ts 寫好了\n測試還沒過']);
  assert.equal(carryOver.holds('mbr_a'), true, 'still waits for the user');

  const changed = carryOver.edit(ready.id, { next: '先修 load 的測試，再跑一次', doing: '做存檔系統' });
  assert.deepEqual(changed.edited, { next: '先修 load 的測試，再跑一次' }, 'an unchanged part is not marked');
  assert.equal(changed.written.next, '修 load 的測試');
  const first = carryOver.firstMessage(ready.id);
  assert.equal(first, '［LUDYN］這是你上一段對話留下的接續單，照它接著做： 目前在做什麼：做存檔系統 做到哪：SaveSlot.ts 寫好了 測試還沒過 下一步：先修 load 的測試，再跑一次 要注意什麼：不要動 v1 的存檔格式');
  assert.ok(!/[\r\n]/.test(first));

  const again = carryOver.askAgain(ready.id, { why: '把沒過的測試名字寫上' });
  assert.deepEqual([again.state, again.sent], ['asking', true]);
  assert.match(told.at(-1)!, /^［LUDYN］請重寫接續單。把沒過的測試名字寫上\n［LUDYN］context 快滿了。/);
  carryOver.handIn('mbr_a', { ...parts, progress: 'load 的測試 test_load_slot3 沒過' });
  const rewritten = carryOver.status('mbr_a').note!;
  assert.deepEqual([rewritten.state, rewritten.written.progress, rewritten.edited], ['ready', 'load 的測試 test_load_slot3 沒過', {}]);
});

test('"New conversation, carry on": only with the new conversation running; kept in the quest and the member\'s earlier notes', () => {
  const { carryOver, state, box, released } = setUp();
  const note = carryOver.ask('mbr_a');
  carryOver.handIn('mbr_a', parts);
  assert.throws(() => carryOver.handed(note.id, { sessionId: 'ses_1', taken: true }), /new conversation/);
  state.session = 'ses_2';
  const handed = carryOver.handed(note.id, { sessionId: 'ses_2', taken: true });
  assert.equal(handed.state, 'handed');
  assert.deepEqual(box, []);
  assert.deepEqual(released, ['mbr_a']);
  assert.equal(carryOver.holds('mbr_a'), false);
  assert.deepEqual(carryOver.notesOfQuest('qst_a').map((one) => one.id), [note.id]);
  assert.deepEqual(carryOver.status('mbr_a').earlier.map((one) => one.id), [note.id]);
  assert.equal(carryOver.status('mbr_a').note, null);

  // A CLI that could not take it on its command line: it is left in the message box.
  const other = setUp();
  const second = other.carryOver.ask('mbr_a');
  other.carryOver.handIn('mbr_a', parts);
  other.state.session = 'ses_9';
  other.carryOver.handed(second.id, { sessionId: 'ses_9', taken: false });
  assert.equal(other.box.length, 1);
  assert.match(other.box[0]!, /^［LUDYN］這是你上一段對話留下的接續單/);
});

test('handed in after the user stopped waiting: kept, nothing switched; the CLI compacting by itself is said only before a note', () => {
  const { carryOver } = setUp();
  carryOver.compacted('mbr_a');
  assert.ok(carryOver.status('mbr_a').compactedAt);
  const note = carryOver.ask('mbr_a');
  carryOver.stopWaiting(note.id);
  carryOver.handIn('mbr_a', parts);
  const status = carryOver.status('mbr_a');
  assert.equal(status.note, null);
  assert.deepEqual(status.earlier.map((one) => [one.id, one.state]), [[note.id, 'kept']]);
  // A note was written in this conversation: compacting later is not reported.
  const again = setUp();
  const asked = again.carryOver.ask('mbr_a');
  again.carryOver.handIn('mbr_a', parts);
  again.carryOver.compacted('mbr_a');
  assert.equal(again.carryOver.status('mbr_a').compactedAt, null);
  assert.equal(again.carryOver.status('mbr_a').note?.id, asked.id);
});

test('the message box: what is queued waits while a note is open, sending now is refused, stopping waiting lets it go', async () => {
  const { Drafts } = await import('../../src/core/messages/drafts.ts');
  const { mock } = await import('node:test');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE drafts (member_id TEXT PRIMARY KEY, text TEXT NOT NULL, send_after_turn INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, ludyn_parts TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE draft_pictures (member_id TEXT NOT NULL, position INTEGER NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (member_id, position));
    `);
    const state = { held: true };
    const delivered: string[] = [];
    const drafts = new Drafts({ db, events: new EventHub(), pictureFolders: () => ({ known: [], to: () => 'C:\\pictures' }), isRunning: () => true, canTake: () => true, canReceive: () => true, deliver: (_m, text) => delivered.push(text), held: () => state.held });
    assert.throws(() => drafts.send('m1', { text: 'now' }), /carry-over note is being written/);
    drafts.save('m1', { text: 'after the note', sendAfterTurn: true });
    drafts.turnFinished('m1');
    mock.timers.tick(10_000);
    assert.deepEqual(delivered, [], 'waits for the note');
    state.held = false;
    drafts.release('m1');
    mock.timers.tick(10_000);
    assert.deepEqual(delivered, ['after the note']);
  } finally {
    mock.timers.reset();
  }
});

test('a note left asking by a CLI that stopped is cancelled with that conversation; a later one cannot fill it', () => {
  const { db, carryOver, state, released } = setUp();
  const note = carryOver.ask('mbr_a');
  assert.equal(carryOver.status('mbr_a').note?.sent, true);
  // The CLI stops mid-request; a new conversation begins without being asked.
  carryOver.sessionEnded('ses_1');
  assert.equal((db.prepare('SELECT state FROM carry_over_notes WHERE id = ?').get(note.id) as { state: string }).state, 'cancelled');
  assert.deepEqual(released, ['mbr_a'], 'what was queued is let go');
  state.session = 'ses_2';
  assert.throws(() => carryOver.handIn('mbr_a', parts), (error: unknown) => (error as { code?: string }).code === 'carry_over_not_asked');
  assert.equal(carryOver.status('mbr_a').note, null);
  // Even without the end being seen: an asking note of another conversation is not taken.
  const other = setUp();
  other.carryOver.ask('mbr_a');
  other.state.session = 'ses_2';
  assert.throws(() => other.carryOver.handIn('mbr_a', parts), (error: unknown) => (error as { code?: string }).code === 'carry_over_not_asked');
});
