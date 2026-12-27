import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Away, type AwayOptions } from '../../src/core/away/away.ts';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { EventHub } from '../../src/core/events.ts';

// "I'm away for a while": it always has an end; it lets nothing more through; round tables only from members at work,
// one at a time, up to the total; the report reads what happened and orders what waits by urgency.

const setUp = (more: Partial<AwayOptions> = {}) => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db, migrations);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'game', 'C:/game', 'c:/game', 'x', 'x')").run();
  const people = [
    { id: 'mbr_d', name: '企劃', projectId: 'prj_a', roleId: 'designer', cli: 'claude-code' as const },
    { id: 'mbr_e', name: '程式', projectId: 'prj_a', roleId: 'engineer', cli: 'claude-code' as const },
    { id: 'mbr_a', name: '美術', projectId: 'prj_a', roleId: 'artist', cli: 'claude-code' as const },
  ];
  for (const [index, one] of people.entries()) db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(one.id, 'prj_a', one.roleId, one.cli, one.name, index, 'x', 'x');
  let clock = new Date('2026-12-12T05:00:00.000Z');
  const told: Array<{ to: string; text: string }> = [];
  const tables = new Map<string, { topic: string; state: string; projectId: string }>();
  const started: Array<Record<string, unknown>> = [];
  const wrapped: string[] = [];
  const running = new Set(['mbr_d', 'mbr_e']);
  let quotaLow = false;
  let heldAll = false;
  const away = new Away({
    db,
    events: new EventHub(),
    runningMembers: () => people.filter((one) => running.has(one.id)),
    member: (id) => people.find((one) => one.id === id),
    membersOf: () => people,
    languageOf: () => 'zh-TW',
    tell: (to, text) => told.push({ to, text }),
    startTable: (projectId, input) => {
      if ([...tables.values()].some((table) => table.state === 'running')) throw Object.assign(new Error('busy'), { code: 'round_table_running' });
      const id = `rtb_${tables.size + 1}`;
      tables.set(id, { topic: String(input['topic']), state: 'running', projectId });
      db.prepare("INSERT INTO round_tables (id, project_id, topic, materials, budget, moderator_cli, state, steps, started_at) VALUES (?, ?, ?, '[]', '{}', 'claude-code', 'running', '[]', ?)").run(id, projectId, String(input['topic']), clock.toISOString());
      const seats = input['seats'] as Array<{ name: string }>;
      seats.forEach((seat, index) => db.prepare("INSERT INTO round_table_seats (id, table_id, position, name, cli, stance) VALUES (?, ?, ?, ?, 'claude-code', 'x')").run(`rts_${id}_${index}`, id, index, seat.name));
      started.push(input);
      return id;
    },
    tableState: (id) => tables.get(id) ?? null,
    wrapUp: (id) => {
      wrapped.push(id);
      tables.get(id)!.state = 'closed';
    },
    quotaLow: () => quotaLow,
    heldAll: () => heldAll,
    questOf: () => null,
    now: () => clock,
    ...more,
  });
  const later = (minutes: number) => {
    clock = new Date(clock.getTime() + minutes * 60_000);
  };
  return { db, away, told, tables, started, wrapped, running, later, setQuotaLow: (on: boolean) => (quotaLow = on), setHeldAll: (on: boolean) => (heldAll = on), at: () => clock };
};

test('away always has an end in the future, at most a day; members at work are told, and again on coming back', () => {
  const { away, told, at } = setUp();
  assert.throws(() => away.start({}), /invalid_until|Say when/);
  assert.throws(() => away.start({ until: new Date(at().getTime() - 60_000).toISOString() }), /already past/);
  assert.throws(() => away.start({ until: new Date(at().getTime() + 25 * 3600_000).toISOString() }), /at most 24 hours/);
  const until = new Date(at().getTime() + 2 * 3600_000).toISOString();
  const state = away.start({ until });
  assert.equal(state.now?.untilAt, until);
  assert.deepEqual(state.now?.quietKinds, ['handover', 'tables', 'drafts', 'letters']);
  assert.equal(state.now?.tableLimit, 2);
  assert.throws(() => away.start({ until }), /already marked away/);
  assert.deepEqual(told.map((one) => one.to), ['mbr_d', 'mbr_e'], 'only the members at work');
  assert.match(told[0]!.text, /^［LUDYN］⟦user⟧暫時不在，到 \d\d:\d\d。這段時間你可以照手上的差事繼續做、開圓桌討論、寫方針提案、把要做的事建成差事草稿放進抽屜。要⟦user⟧決定的事照常送出，會等⟦user⟧回來；不要因為⟦user⟧不在就自己決定。$/);
  // Someone who begins meanwhile is told too.
  away.sessionStarted('mbr_a');
  assert.equal(told.at(-1)!.to, 'mbr_a');
  const back = away.back();
  assert.equal(back.now, null);
  assert.equal(back.last?.endedBy, 'back');
  assert.equal(told.at(-1)!.text, '［LUDYN］⟦user⟧回來了。');
  assert.throws(() => away.back(), /not marked away/);
});

test('a round table only while away, one at a time, up to the total; refused ones are kept; none when quota runs low', () => {
  const { away, started, tables, wrapped, at, setQuotaLow } = setUp();
  assert.throws(() => away.raise('mbr_d', { topic: '第一關要不要教學？', members: ['程式'] }), /The user is here/);
  away.start({ until: new Date(at().getTime() + 3600_000).toISOString(), tableLimit: 2 });
  assert.throws(() => away.raise('mbr_d', { topic: '教學？', members: ['無名'] }), /No member of this project is called/);
  assert.throws(() => away.raise('mbr_d', { topic: '教學？', members: [] }), /Name 1 to 4 other members/);
  const first = away.raise('mbr_d', { topic: '第一關要不要教學？', members: ['程式'] });
  assert.equal(first.result, 'opened');
  assert.deepEqual(started[0]!['seats'], [
    { name: '企劃', cli: 'claude-code', roleId: 'designer' },
    { name: '程式', cli: 'claude-code', roleId: 'engineer' },
  ]);
  assert.equal(started[0]!['byStep'], false, 'nobody is there to press Next');
  assert.deepEqual(away.raise('mbr_e', { topic: '存檔點放幾個？', members: ['企劃'] }), { result: 'not_opened', reason: 'A round table is already under way; one at a time: none is opened. Go on with your quest.' });
  tables.get('rtb_1')!.state = 'closed';
  assert.equal(away.raise('mbr_e', { topic: '存檔點放幾個？', members: ['企劃'] }).result, 'opened');
  tables.get('rtb_2')!.state = 'closed';
  assert.equal(away.raise('mbr_e', { topic: '存檔要不要加密？', members: ['企劃'] }).result, 'not_opened', 'the total of 2 is reached');
  assert.equal(away.state().now?.tablesOpened, 2);
  // Quota running low: none, even under the total.
  away.change({ tableLimit: 5 });
  setQuotaLow(true);
  assert.match(String((away.raise('mbr_e', { topic: '再一場', members: ['企劃'] }) as { reason: string }).reason), /Quota is running low/);
  setQuotaLow(false);
  // The one under way stops where it stands when the user is back.
  assert.equal(away.raise('mbr_e', { topic: '最後一場', members: ['企劃'] }).result, 'opened');
  away.back();
  assert.deepEqual(wrapped, ['rtb_3']);
  const report = away.report(away.state().last!.id);
  assert.deepEqual(
    [...report.done, ...report.held].filter((line) => line.kind === 'tableRefused').map((line) => line.why),
    ['running', 'limit', 'quota'],
  );
});

test('Stop all stops a round table opened while away; being away goes on; while it is on, a new one is refused and kept for the report', () => {
  const { away, wrapped, started, at, setHeldAll } = setUp();
  away.start({ until: new Date(at().getTime() + 3600_000).toISOString(), tableLimit: 5 });
  away.raise('mbr_d', { topic: '教學？', members: ['程式'] });
  setHeldAll(true);
  away.holdAll();
  assert.deepEqual(wrapped, ['rtb_1']);
  assert.notEqual(away.state().now, null);
  const again = away.raise('mbr_e', { topic: '喊停之後再一場', members: ['企劃'] });
  assert.equal(again.result, 'not_opened');
  assert.match((again as { reason: string }).reason, /Stop all/);
  assert.equal(started.length, 1, 'no table was started');
  // Let go: one opens again.
  setHeldAll(false);
  assert.equal(away.raise('mbr_e', { topic: '放行之後', members: ['企劃'] }).result, 'opened');
  away.back();
  const report = away.report(away.state().last!.id);
  assert.deepEqual([...report.done, ...report.held].filter((line) => line.kind === 'tableRefused').map((line) => line.why), ['held']);
});

test('when the time runs out the mark ends by itself and the report waits', async () => {
  const { away, at } = setUp({ now: () => new Date() });
  away.start({ until: new Date(Date.now() + 150).toISOString() });
  void at;
  await new Promise((resolve) => setTimeout(resolve, 400));
  const state = away.state();
  assert.equal(state.now, null);
  assert.equal(state.last?.endedBy, 'time');
  assert.equal(state.last?.reportSeen, false);
  away.seen(state.last!.id);
  assert.equal(away.state().last?.reportSeen, true);
  away.dispose();
});

test('the report: what waits by urgency (crash first), what was done, what was held by "Don\'t tell me"; nothing approves', () => {
  const { db, away, at, later } = setUp();
  away.start({ until: new Date(at().getTime() + 2 * 3600_000).toISOString(), quietMembers: ['mbr_a'] });
  const stamp = () => at().toISOString();
  later(1);
  db.prepare("INSERT INTO sheet_turns (id, session_id, member_id, cli, started_at) VALUES ('trn_1', 'ses_1', 'mbr_a', 'claude-code', ?)").run(stamp());
  db.prepare("INSERT INTO sheet_items (id, turn_id, member_id, kind, state, data, created_at) VALUES ('itm_q', 'trn_1', 'mbr_a', 'question', 'waiting', ?, ?)").run(JSON.stringify({ questions: [{ question: '立繪的檔名要怎麼取？' }] }), stamp());
  later(1);
  db.prepare("INSERT INTO desk_items (id, kind, project_id, member_id, member_name, reason, created_at) VALUES ('dsk_g', 'gate', 'prj_a', 'mbr_e', '程式', '要刪掉 Assets/Old/', ?)").run(stamp());
  later(1);
  db.prepare("INSERT INTO desk_items (id, kind, project_id, member_id, member_name, created_at) VALUES ('dsk_s', 'stopped', 'prj_a', 'mbr_e', '程式', ?)").run(stamp());
  // The stopped member whose question is also a slip is said once, by the slip.
  db.prepare("INSERT INTO desk_items (id, kind, project_id, member_id, member_name, created_at) SELECT 'dsk_s2', 'stopped', 'prj_a', 'mbr_a', '美術', created_at FROM sheet_items WHERE id = 'itm_q'").run();
  db.prepare("INSERT INTO sessions (id, member_id, state, launch_mode, columns, rows, exit_code, started_at, ended_at) VALUES ('ses_x', 'mbr_d', 'exited', 'fresh', 80, 24, 3, '2026-12-12T04:00:00.000Z', ?)").run(stamp());
  later(1);
  db.prepare("INSERT INTO quest_drafts (id, project_id, member_id, member_name, title, text, state, created_at) VALUES ('qdr_1', 'prj_a', 'mbr_d', '企劃', '教學可以跳過', 'x', 'waiting', ?)").run(stamp());
  db.prepare("INSERT INTO usage_turns (session_id, member_id, project_id, cli, ended_at, cost_usd) VALUES ('ses_e', 'mbr_e', 'prj_a', 'claude-code', ?, 0.5)").run(stamp());
  db.prepare("INSERT INTO usage_turns (session_id, member_id, project_id, cli, ended_at, cost_usd) VALUES ('ses_a', 'mbr_a', 'prj_a', 'claude-code', ?, 0.25)").run(stamp());
  later(1);
  // Something from before being away is not in it.
  db.prepare("INSERT INTO desk_items (id, kind, project_id, member_id, member_name, created_at) VALUES ('dsk_old', 'stopped', 'prj_a', 'mbr_d', '企劃', '2026-12-11T00:00:00.000Z')").run();
  const report = away.report(away.state().now!.id);
  assert.deepEqual(report.waiting.map((line) => [line.kind, line.urgency]), [['crash', 3], ['slip', 2], ['release', 2], ['stopped', 2]]);
  assert.deepEqual([report.waiting[0]!.memberId, report.waiting[0]!.count], ['mbr_d', 3]);
  assert.equal(report.waiting[1]!.title, '立繪的檔名要怎麼取？');
  assert.deepEqual(report.waiting[1]!.place, { to: 'tray', projectId: 'prj_a', memberId: 'mbr_a', itemId: 'itm_q' });
  // The slip of a member whose news is held still waits for the user; only what was done is held.
  // "Don't tell me" by kind holds only calls; what the muted member did is told apart.
  assert.deepEqual(report.done.map((line) => [line.kind, line.memberId]), [['draft', 'mbr_d'], ['rounds', 'mbr_e']]);
  assert.deepEqual(report.held.map((line) => [line.kind, line.memberId]), [['rounds', 'mbr_a']]);
  assert.equal(report.costUsd, 0.75);
  // Answered meanwhile: still listed, said to be gone.
  db.prepare("UPDATE sheet_items SET state = 'answered' WHERE id = 'itm_q'").run();
  assert.equal(away.report(away.state().now!.id).waiting.find((line) => line.kind === 'slip')!.gone, true);
});
