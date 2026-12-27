import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { Drawer } from '../../src/core/teamwork/drawer.ts';
import { Stops } from '../../src/core/teamwork/stops.ts';
import { Teamwork, type TeamMember } from '../../src/core/teamwork/teamwork.ts';
import type { MemberNow } from '../../src/shared/api-types.ts';

// My Desk's "stopped" items, the drawer and the journal (abilities two, three and five). No
// terminals: what a terminal shows is a string.

const idle: MemberNow = { running: true, crashedAt: null, fresh: false, turn: null, question: null, finished: null, onBreak: false, stoppedSince: null };
const at = (seconds: number) => new Date(Date.parse('2026-11-15T08:00:00.000Z') + seconds * 1000).toISOString();

describe('the desk, the drawer and the journal', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let team: Teamwork;
  let drawer: Drawer;
  let stops: Stops;
  let screen: Record<string, string>;
  let sent: Array<[string, string]>;
  let typed: Array<[string, string]>;
  let guess: boolean;
  let clock: number;
  const members: TeamMember[] = [
    { id: 'm_a', project_id: 'prj_a', name: '企劃', role_id: 'designer' },
    { id: 'm_b', project_id: 'prj_a', name: '程式', role_id: 'engineer' },
  ];

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-desk-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const stamp = at(0);
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(stamp);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'castle', 'C:\\a', 'c:\\a', stamp, stamp);
    members.forEach((member, position) =>
      db
        .prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(member.id, member.project_id, member.role_id, 'claude-code', member.name, position, stamp, stamp),
    );
    clock = Date.parse(at(0));
    screen = { m_a: '', m_b: '' };
    sent = [];
    typed = [];
    guess = true;
    const events = new EventHub();
    team = new Teamwork({
      db,
      events,
      member: (id) => members.find((member) => member.id === id),
      membersOf: () => members,
      membersNamed: (name) => members.filter((member) => member.name === name),
      roleTitle: (roleId) => roleId,
      canReceive: () => true,
      deliver: (id, text) => void sent.push([id, text]),
      defaultStaminaMs: () => null,
      // Nothing is turned in here; the picture check still needs its folders.
      pictures: { profileFolder: path.join(dir, 'profile'), projectFolder: () => path.join(dir, 'project'), languageOf: () => 'en' },
      clock: () => clock,
    });
    drawer = new Drawer({
      db,
      events,
      member: (id) => members.find((member) => member.id === id),
      projectExists: (id) => id === 'prj_a',
      memberNamed: (name) => members.find((member) => member.name === name),
      projectNamed: (name) => (name === 'castle' ? 'prj_a' : undefined),
      clock: () => clock,
    });
    stops = new Stops({
      teamwork: team,
      tail: async (id) => screen[id] ?? '',
      guessQuestions: () => guess,
      deliver: (id, text) => void sent.push([id, text]),
      type: (id, keys) => void typed.push([id, keys]),
      running: () => true,
      now: (id) => latest[id] ?? idle,
      clock: () => clock,
    });
    // As in LUDYN, how things stand now is what the last change said.
    const changed = stops.changed.bind(stops);
    stops.changed = (id, now, before) => {
      latest[id] = now;
      changed(id, now, before);
    };
  });
  afterEach(() => {
    stops.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const latest: Record<string, MemberNow> = {};
  const settle = () => new Promise((resolve) => setTimeout(resolve, 900));
  const stopped = () => team.desk().filter((item) => item.kind === 'stopped');
  const turn = (from: number) => ({ ...idle, turn: { startedAt: at(from), guessed: false } });
  const finished = (when: number) => ({ ...idle, finished: { at: at(when), tookMs: 1000, guessed: false }, stoppedSince: at(when) });

  test('2.1 a confirmation the CLI reports: on the desk with the last lines as they are on screen; answered there with keys', async () => {
    screen.m_b = 'Bash: rm -rf build\nDo you want to proceed?\n❯ 1. Yes\n  2. No';
    stops.changed('m_b', { ...turn(0), question: { since: at(1) }, stoppedSince: at(1) }, turn(0));
    await settle();
    assert.deepEqual(stopped().map((item) => [item.memberId, item.reason, item.snapshot]), [['m_b', 'confirm', screen.m_b]]);
    assert.throws(() => stops.restate(stopped()[0]!.id, {}), /answered with keys/, '"say it plainly" does not apply to it');
    stops.reply(stopped()[0]!.id, { text: '1' });
    assert.deepEqual(typed, [['m_b', '1\r']], 'the keys go in as typed');
    assert.equal(stopped().length, 0);
  });

  test('2.1b a confirmation is answered only by the user\'s own send: no timeout, no default, nothing on its own; the keys exactly as typed plus the Enter of sending', async () => {
    screen.m_b = 'Do you want to proceed?\n❯ 1. Yes\n  2. No';
    stops.changed('m_b', { ...turn(0), question: { since: at(1) }, stoppedSince: at(1) }, turn(0));
    await settle();
    assert.equal(stopped().length, 1);
    // A day passes and the screen changes nothing: LUDYN types nothing by itself.
    clock = Date.parse(at(0)) + 24 * 60 * 60_000;
    stops.changed('m_b', { ...turn(0), question: { since: at(1) }, stoppedSince: at(1) }, { ...turn(0), question: { since: at(1) }, stoppedSince: at(1) });
    await settle();
    assert.deepEqual(typed, [], 'nothing typed without the user sending');
    // An empty answer is refused: there is no default to fall back on.
    assert.throws(() => stops.reply(stopped()[0]!.id, { text: '   ' }), /nothing to send/);
    assert.deepEqual(typed, []);
    // What the user typed goes in unchanged (not trimmed, nothing added) and one Enter, the press of "send".
    stops.reply(stopped()[0]!.id, { text: ' 2 ' });
    assert.deepEqual(typed, [['m_b', ' 2 \r']]);
  });

  test('a confirmation answered before its card was put on the desk leaves none; keys never go to a member that went on', async () => {
    const asking = { ...turn(0), question: { since: at(1) }, stoppedSince: at(1) };
    // Let through by the plan, a moment after it was asked.
    stops.changed('m_b', asking, turn(0));
    stops.changed('m_b', turn(0), asking);
    await settle();
    assert.equal(stopped().length, 0);
    // A card whose member went on without LUDYN taking it off.
    stops.changed('m_b', asking, turn(0));
    await settle();
    const [card] = stopped();
    latest.m_b = turn(0);
    assert.throws(() => stops.reply(card!.id, { text: '1' }), (error: Error & { code?: string }) => error.code === 'question_gone');
    assert.deepEqual([typed, stopped().length], [[], 0]);
    // What the CLI asks before its first turn is answered in the terminal: no card to type into.
    stops.changed('m_a', { ...idle, question: { since: at(2), atStart: 'asks' }, stoppedSince: at(2) }, idle);
    await settle();
    assert.equal(stopped().length, 0);
  });

  test('2.5 a confirmation answered in the terminal: the item goes', async () => {
    stops.changed('m_b', { ...turn(0), question: { since: at(1) }, stoppedSince: at(1) }, turn(0));
    await settle();
    assert.equal(stopped().length, 1);
    stops.changed('m_b', turn(0), { ...turn(0), question: { since: at(1) }, stoppedSince: at(1) });
    assert.equal(stopped().length, 0);
  });

  test('a turn that ends on a question mark looks like a question; another turn, or switching it off, ends that', async () => {
    screen.m_a = '我做了兩種存檔格式。\n要用 JSON 還是 SQLite？';
    stops.changed('m_a', finished(5), turn(0));
    await settle();
    assert.deepEqual(stopped().map((item) => [item.reason, item.snapshot]), [['looks-like-question', screen.m_a]]);
    // The member goes on by itself (or the user answered in the terminal): the item goes.
    stops.changed('m_a', turn(6), finished(5));
    assert.equal(stopped().length, 0);

    // A line that does not end with a question mark is not a question.
    screen.m_a = '做完了，存檔在 save.json。';
    stops.changed('m_a', finished(9), turn(6));
    await settle();
    assert.equal(stopped().length, 0);

    // Switched off: nothing is guessed.
    guess = false;
    screen.m_a = '要加密嗎？';
    stops.changed('m_a', finished(12), turn(10));
    await settle();
    assert.equal(stopped().length, 0);
  });

  test('a turn that handed something over is not a question, even if it ends with one', async () => {
    screen.m_a = '交給程式了，還需要什麼嗎？';
    stops.handedOver('m_a');
    stops.changed('m_a', finished(5), turn(0));
    await settle();
    assert.equal(stopped().length, 0);
  });

  test('2.2 "say it plainly": the fixed text goes in; the answer replaces the item\'s text and marks it restated', async () => {
    screen.m_a = 'A 或 B？';
    stops.changed('m_a', finished(5), turn(0));
    await settle();
    const item = stopped()[0]!;
    stops.restate(item.id, {});
    assert.deepEqual(sent.at(-1), ['m_a', '請用三行以內重講：你要我決定什麼、選了各會怎樣、我不回的話你打算怎麼做。']);
    stops.changed('m_a', turn(6), finished(5));
    assert.equal(stopped().length, 1, 'the restating turn itself does not take it away');
    screen.m_a = '要決定：A 或 B。\nA 快，B 穩。\n不回就選 B。要選哪個？';
    stops.changed('m_a', finished(8), turn(6));
    await settle();
    assert.deepEqual([stopped()[0]!.id, stopped()[0]!.restated, stopped()[0]!.snapshot], [item.id, true, screen.m_a]);
    stops.dismiss(item.id);
    assert.equal(stopped().length, 0, '"not a question" takes it off');
  });

  test('3.x the drawer: @member and #project are read out of the line; a member\'s note names who dropped it and wakes nobody', () => {
    const note = drawer.dropByUser({ text: '#castle @程式 整理錯誤訊息', parse: true });
    assert.deepEqual([note.text, note.projectId, note.targetMemberId, note.source], ['整理錯誤訊息', 'prj_a', 'm_b', 'boss']);
    const unknown = drawer.dropByUser({ text: '@音效 做配樂', parse: true });
    assert.deepEqual([unknown.text, unknown.targetMemberId], ['@音效 做配樂', null], 'a name nobody has stays in the text');
    const dropped = drawer.dropByMember('m_a', '登入頁有錯字');
    assert.deepEqual([dropped.source, dropped.sourceName, dropped.projectId], ['m_a', '企劃', 'prj_a']);
    assert.deepEqual(sent, [], 'nobody was sent anything');
  });

  test('3.5 a reminder is announced once when its time comes; 3.6 two weeks untouched is stale, "keep for later" starts the count again', () => {
    const note = drawer.dropByUser({ text: '記得備份', remindAt: at(60) });
    assert.deepEqual(drawer.takeDueReminders(), []);
    clock = Date.parse(at(61));
    assert.deepEqual(drawer.takeDueReminders().map((due) => due.id), [note.id]);
    assert.deepEqual(drawer.takeDueReminders(), [], 'only once');

    const old = drawer.dropByUser({ text: '成就系統' });
    assert.equal(drawer.get(old.id).stale, false);
    drawer.backdate(old.id, new Date(clock - 15 * 86_400_000).toISOString());
    assert.equal(drawer.get(old.id).stale, true);
    drawer.keep(old.id);
    assert.equal(drawer.get(old.id).stale, false);
    drawer.toss(old.id);
    assert.ok(!drawer.list().some((item) => item.id === old.id));
  });

  test('5.4 the journal: every stamp of the day, and counts that match counting them; minutes worked come from the turns', () => {
    team.setLine('m_a', 'm_b', 'direct');
    const quest = team.assign('m_a', { title: '存檔', text: '做存檔' }).id;
    team.handOver('m_a', { quest_id: quest, to: '程式', kind: 'pass', note: '交給你' });
    team.turnEnded('m_b', 90_000);
    team.handOver('m_b', { quest_id: quest, to: '企劃', kind: 'return', note: '退回' });
    team.letThrough(team.desk()[0]!.id, {});
    const journal = team.journal(at(-3600), at(3600));
    assert.equal(journal.items.length, team.trail(quest).length);
    assert.equal(journal.stats.direct, journal.items.filter((stamp) => stamp.route === 'direct').length);
    assert.equal(journal.stats.letThrough, journal.items.filter((stamp) => stamp.kind === 'let-through').length);
    assert.deepEqual([journal.stats.direct, journal.stats.letThrough], [1, 1]);
    assert.deepEqual(journal.stats.worked.map((entry) => [entry.memberName, entry.ms]), [['程式', 90_000]]);
    assert.throws(() => team.journal('x', 'y'), /from and until/);
  });
});
