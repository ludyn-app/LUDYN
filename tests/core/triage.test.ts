import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { DecisionWall } from '../../src/core/decisions/decision-wall.ts';
import { EventHub } from '../../src/core/events.ts';
import { Triage, type TriageOptions } from '../../src/core/triage/triage.ts';

// The assistant's triage: nothing takes effect until the user takes it; she can neither take a rule nor answer a slip.

const folder = mkdtempSync(path.join(os.tmpdir(), 'triage-'));
mkdirSync(path.join(folder, 'art'), { recursive: true });
writeFileSync(path.join(folder, 'art', 'hero.png'), 'x');

const setUp = (more: Partial<TriageOptions> = {}) => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db, migrations);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'game', 'C:/game', 'c:/game', 'x', 'x')").run();
  const people = [
    { id: 'mbr_w', name: '霧莉', projectId: 'prj_a', roleId: 'assistant', cli: 'claude-code' as const },
    { id: 'mbr_a', name: '小薰', projectId: 'prj_a', roleId: 'artist', cli: 'claude-code' as const },
    { id: 'mbr_p', name: '阿澈', projectId: 'prj_a', roleId: 'engineer', cli: 'claude-code' as const },
  ];
  for (const [index, one] of people.entries()) db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(one.id, 'prj_a', one.roleId, one.cli, one.name, index, 'x', 'x');
  db.prepare("INSERT INTO quests (id, project_id, title, origin, held_since, created_at) VALUES ('qst_1', 'prj_a', '角色立繪', 'boss', 'x', 'x')").run();
  const events = new EventHub();
  const wall = new DecisionWall(db, events);
  const told: Array<{ to: string; text: string }> = [];
  const answered: Array<{ itemId: string; answers: Record<string, string>; note: string }> = [];
  const lessons: Array<{ claim: string; detail: string; id: string }> = [];
  const slips = new Map([['itm_1', { memberId: 'mbr_a', questions: [{ question: '立繪要不要統一 2048px？', options: ['統一 2048px', '照原尺寸'] }], waiting: true }]]);
  const running = new Set(['mbr_w']);
  const triage = new Triage({
    db,
    events,
    member: (id) => people.find((one) => one.id === id),
    membersOf: () => people,
    projectFolder: () => folder,
    running: (id) => running.has(id),
    canHandIn: () => true,
    languageOf: () => 'zh-TW',
    slip: (id) => slips.get(id) ?? null,
    answerSlip: (itemId, answers, note) => {
      answered.push({ itemId, answers, note });
      slips.get(itemId)!.waiting = false;
    },
    scrap: (id) => (id === 'scp_1' ? { projectId: 'prj_a', title: '存檔要不要雲端', body: '想把存檔放到雲端。' } : null),
    questOf: () => ({ id: 'qst_1', title: '角色立繪' }),
    putLesson: async (_projectId, claim, detail, id) => {
      lessons.push({ claim, detail, id });
      return 'lsn_1';
    },
    record: (input) => wall.record(input),
    tell: (to, text) => told.push({ to, text }),
    ...more,
  });
  return { db, triage, wall, told, answered, lessons, slips, running };
};

const letter = (matterId: string, more: Record<string, unknown> = {}) => ({
  matter_id: matterId,
  impact: 'small',
  title: '立繪尺寸統一',
  body: '小薰問立繪尺寸。統一成 2048px 比較好管。',
  points: { files: { paths: ['art/hero.png', '../outside.txt', 'C:/Windows/win.ini', 'art/none.png'], note: 'art 底下' }, members: { names: ['小薰'], note: '只有美術' }, undo: { easy: true, note: '可以重新輸出' }, cost: { note: '沒有' } },
  rule: '角色立繪一律輸出 2048px。',
  scope: '角色立繪',
  answers: { '立繪要不要統一 2048px？': '統一 2048px' },
  ...more,
});

test('a slip goes to her only when asked; she hands back a letter; the paths are checked inside the project only', () => {
  const { triage, told } = setUp();
  const matter = triage.ask({ source: 'slip', ref: 'itm_1' });
  assert.equal(matter.state, 'asking');
  assert.equal(told.length, 1);
  assert.equal(told[0]!.to, 'mbr_w');
  assert.match(told[0]!.text, /^［LUDYN］有一件事要決定：小薰的請示單：「立繪要不要統一 2048px？」（選項：統一 2048px／照原尺寸）。請先判斷影響大小/);
  assert.match(told[0]!.text, new RegExp(`\\nmatter_id: ${matter.id}$`));
  assert.throws(() => triage.ask({ source: 'slip', ref: 'itm_1' }), /with the assistant already/);
  // Only her, only while asked.
  assert.throws(() => triage.handIn('mbr_a', letter(matter.id)), /not asking you/);
  assert.throws(() => triage.handIn('mbr_w', letter(matter.id, { answers: { '立繪要不要統一 2048px？': '4096px' } })), /must be one of its options/);
  assert.equal(triage.handIn('mbr_w', letter(matter.id)).result, 'handed-in');
  const card = triage.waitingCards()[0]!;
  assert.equal(card.memberId, 'mbr_w');
  assert.equal(card.triage!.state, 'letter');
  assert.deepEqual(card.triage!.points!.files.missing, ['../outside.txt', 'C:/Windows/win.ini', 'art/none.png']);
  assert.throws(() => triage.handIn('mbr_w', letter(matter.id)), /not asking you/);
});

test('nothing takes effect until taken: taking answers the slip with her pick and the rule, puts a lesson, and the wall gets it', async () => {
  const { triage, answered, lessons, wall } = setUp();
  const matter = triage.ask({ source: 'slip', ref: 'itm_1' });
  triage.handIn('mbr_w', letter(matter.id));
  assert.equal(answered.length, 0);
  assert.equal(lessons.length, 0);
  assert.equal(wall.list('prj_a').length, 0);
  const taken = await triage.take(matter.id, { rule: '角色立繪一律輸出 2048px（含表情）。' });
  assert.equal(taken.state, 'taken');
  assert.equal(taken.ruleEdited, '角色立繪一律輸出 2048px（含表情）。');
  assert.deepEqual(answered, [{ itemId: 'itm_1', answers: { '立繪要不要統一 2048px？': '統一 2048px' }, note: '角色立繪一律輸出 2048px（含表情）。' }]);
  assert.deepEqual(lessons, [{ claim: '角色立繪一律輸出 2048px（含表情）。', detail: '角色立繪', id: matter.id }]);
  assert.equal(taken.lessonId, 'lsn_1');
  const [entry] = wall.list('prj_a');
  assert.equal(entry!.source, 'rule');
  assert.equal(entry!.kind, 'rule');
  assert.equal(entry!.chosen, 0);
  assert.equal(entry!.raisedName, '霧莉');
  assert.equal(entry!.questTitle, '角色立繪');
  await assert.rejects(triage.take(matter.id, {}), /not waiting/);
});

test('left: nothing changes, the slip still waits, the wall says Left; answered first: put away; she cannot be asked when not running', async () => {
  const { triage, answered, lessons, wall, slips, running } = setUp();
  const one = triage.ask({ source: 'slip', ref: 'itm_1' });
  triage.handIn('mbr_w', letter(one.id));
  assert.equal(triage.leave(one.id).state, 'left');
  assert.equal(answered.length + lessons.length, 0);
  assert.equal(slips.get('itm_1')!.waiting, true);
  assert.equal(wall.list('prj_a')[0]!.chosen, -1);
  // The user answers the slip first: the letter is put away and taking it does nothing.
  const two = triage.ask({ source: 'slip', ref: 'itm_1' });
  triage.handIn('mbr_w', letter(two.id));
  slips.get('itm_1')!.waiting = false;
  await assert.rejects(triage.take(two.id, {}), /put away/);
  assert.equal(triage.get(two.id).state, 'answered');
  assert.equal(answered.length + lessons.length, 0);
  running.delete('mbr_w');
  slips.get('itm_1')!.waiting = true;
  assert.equal(triage.ready('prj_a').why, 'not_running');
  assert.throws(() => triage.ask({ source: 'slip', ref: 'itm_1' }), /not running/);
});

test('change the call: a letter becomes a round table (the rule withdrawn); a suggestion goes back to her as a letter', () => {
  const { triage, told, lessons, wall } = setUp();
  const one = triage.ask({ source: 'slip', ref: 'itm_1' });
  triage.handIn('mbr_w', letter(one.id));
  const table = triage.rejudge(one.id, { why: '會動到整套美術流程' });
  assert.equal(table.state, 'table');
  assert.equal(table.tableTopic, '立繪尺寸統一');
  assert.deepEqual(table.tableSeats.map((seat) => seat.name), ['小薰']);
  assert.equal(table.rejudged, true);
  assert.equal(told.at(-1)!.text, '［LUDYN］⟦user⟧改判了：這件事改成開圓桌。會動到整套美術流程');
  assert.equal(lessons.length + wall.list('prj_a').length, 0);
  // A big one from a scrap, weighed back to a letter.
  const scrap = triage.ask({ source: 'scrap', ref: 'scp_1' });
  assert.match(told.at(-1)!.text, /紙片「存檔要不要雲端」：想把存檔放到雲端。/);
  assert.throws(() => triage.handIn('mbr_w', { matter_id: scrap.id, impact: 'big', title: '雲端存檔', points: letter('').points, table_members: ['阿澈', '路人'] }), /no member named 路人/);
  triage.handIn('mbr_w', { matter_id: scrap.id, impact: 'big', title: '雲端存檔', points: letter('').points, table_members: ['阿澈', '霧莉'] });
  assert.deepEqual(triage.get(scrap.id).tableSeats.map((seat) => seat.memberId), ['mbr_p', 'mbr_w']);
  const back = triage.rejudge(scrap.id, {});
  assert.equal(back.state, 'asking');
  assert.equal(told.at(-1)!.text, `［LUDYN］⟦user⟧改判了：這件事改成寫信。\nhand_in_triage: matter_id: ${scrap.id}`);
  assert.equal(triage.waitingCards().find((card) => card.triage!.id === scrap.id)!.triage!.state, 'asking');
  triage.handIn('mbr_w', letter(scrap.id, { answers: { 'x': 'y' } }));
  assert.deepEqual(triage.get(scrap.id).answers, {}, 'a scrap has no slip to answer');
  // Opened from a suggestion: settled.
  assert.equal(triage.opened(one.id, { tableId: 'rt_1' }).state, 'opened');
});

test("slips first: a new member's slip goes to her at once only where it is on; never her own; a settled slip puts it away", () => {
  const { triage, told } = setUp();
  triage.slipAsked('itm_1', 'mbr_a');
  assert.equal(told.length, 0, 'off unless set');
  triage.setSlipsFirst('prj_a', { slipsFirst: true });
  triage.slipAsked('itm_1', 'mbr_w');
  assert.equal(told.length, 0, 'not her own slip');
  triage.slipAsked('itm_1', 'mbr_a');
  assert.equal(told.length, 1);
  const [open] = triage.ready('prj_a').open;
  triage.slipSettled('itm_1');
  assert.equal(triage.get(open!.id).state, 'answered');
});

test('migration 77 keeps every decision and overturn slip, and the wall stays insert-only', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db, migrations.slice(0, 76));
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'game', 'C:/game', 'c:/game', 'x', 'x')").run();
  const row = "INSERT INTO decision_wall (id, project_id, source, kind, ref, question, options, chosen, raised_by, raised_name, overturns, decided_at) VALUES (?, 'prj_a', 'slip', ?, ?, '{\"text\":\"q\"}', '[]', 0, '', '', ?, ?)";
  db.prepare(row).run('dwe_1', 'question', 'itm_1#0', null, '2026-12-01');
  db.prepare(row).run('dwe_2', 'overturn', 'ovs_1', 'dwe_1', '2026-12-02');
  db.prepare("INSERT INTO overturn_slips (id, project_id, entry_id, text, state, asked_at) VALUES ('ovs_2', 'prj_a', 'dwe_2', 'again', 'waiting', 'x')").run();
  migrate(db, migrations);
  assert.deepEqual(db.prepare('SELECT id, overturns FROM decision_wall ORDER BY id').all().map((one) => ({ ...one })), [{ id: 'dwe_1', overturns: null }, { id: 'dwe_2', overturns: 'dwe_1' }]);
  assert.deepEqual(db.prepare('SELECT id, entry_id FROM overturn_slips').all().map((one) => ({ ...one })), [{ id: 'ovs_2', entry_id: 'dwe_2' }]);
  assert.throws(() => db.prepare("UPDATE decision_wall SET chosen_text = 'changed'").run(), /only ever added to/);
  db.prepare("INSERT INTO decision_wall (id, project_id, source, kind, ref, question, options, chosen, raised_by, raised_name, decided_at) VALUES ('dwe_3', 'prj_a', 'rule', 'rule', 'tri_1', '{}', '[]', 0, '', '', 'x')").run();
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  // Deleting the project still takes them all.
  db.prepare("DELETE FROM projects WHERE id = 'prj_a'").run();
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM decision_wall').get() as { n: number }).n, 0);
});

test('taken back: by the user before she hands in, or by itself when her conversation ends; a hand-in afterwards is refused; nothing goes back to her when she cannot take it', () => {
  const { triage, running, told, wall } = setUp();
  const scrap = triage.ask({ source: 'scrap', ref: 'scp_1' });
  assert.equal(triage.withdraw(scrap.id).state, 'withdrawn');
  assert.deepEqual(triage.ready('prj_a').open, [], 'the scrap is no longer with her');
  assert.throws(() => triage.handIn('mbr_w', letter(scrap.id)), /not asking you/);
  assert.throws(() => triage.withdraw(scrap.id), /not looking at this/);
  // Asked again, then her conversation ends.
  const again = triage.ask({ source: 'scrap', ref: 'scp_1' });
  triage.assistantEnded('mbr_w');
  assert.equal(triage.get(again.id).state, 'withdrawn');
  assert.equal(wall.list('prj_a').length, 0, 'nothing took effect');
  // A suggestion is not sent back to her while she is not running.
  const third = triage.ask({ source: 'scrap', ref: 'scp_1' });
  triage.handIn('mbr_w', { matter_id: third.id, impact: 'big', title: '雲端存檔', points: letter('').points, table_members: ['阿澈'] });
  running.delete('mbr_w');
  const before = told.length;
  assert.throws(() => triage.rejudge(third.id, {}), (error: unknown) => (error as { code?: string }).code === 'triage_not_ready');
  assert.equal(triage.get(third.id).state, 'table');
  assert.equal(told.length, before, 'she was not told');
});

test('a file of the project whose name begins with ".." is not taken for one outside it', () => {
  mkdirSync(path.join(folder, 'art'), { recursive: true });
  writeFileSync(path.join(folder, '..notes.txt'), 'x');
  const { triage } = setUp();
  const one = triage.ask({ source: 'slip', ref: 'itm_1' });
  triage.handIn('mbr_w', letter(one.id, { points: { ...letter('').points, files: { paths: ['..notes.txt', '../outside.txt'], note: '' } } }));
  assert.deepEqual(triage.get(one.id).points!.files.missing, ['../outside.txt']);
});
