import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { schedules as migration } from '../../src/core/db/migrations/0061-schedules.ts';
import { LATE_MS, Schedules } from '../../src/core/schedule/schedules.ts';

// Scheduled things: they run on time while LUDYN is open, never by themselves afterwards.

let waiting = false;
let held = false;
let setClock: (time: Date) => void = () => undefined;
function make() {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-schedules-'));
  const db = openDatabase(path.join(folder, 'x.sqlite'), migrations.some((one) => one.name === migration.name) ? migrations : [...migrations, migration]);
  db.exec(`
    INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'A', 'C:/a', 'c:/a', 't', 't');
    INSERT INTO members (id, project_id, role_id, cli, name, model, effort, extra_instructions, position, created_at, updated_at) VALUES ('mbr_a', 'prj_a', 'tester', 'codex', '小柚', '', '', '', 0, 't', 't');
  `);
  let now = new Date(2026, 11, 7, 22, 0).getTime();
  const done: string[] = [];
  const schedules = new Schedules({
    db,
    membersOf: (projectId) => (projectId === 'prj_a' ? [{ id: 'mbr_a' }] : []),
    command: (id) => (id === 'run_a' ? { projectId: 'prj_a', name: '清掉 build' } : undefined),
    assign: (memberId, { title }) => {
      done.push(`${memberId}: ${title}`);
      return { id: 'qst_a' };
    },
    waiting: () => waiting,
    held: () => held,
    run: (commandId) => done.push(commandId),
    changed: () => undefined,
    clock: () => now,
  });
  setClock = (time) => (now = time.getTime());
  return { db, schedules, done, at: (time: Date) => { now = time.getTime(); schedules.tick(); }, close: () => { db.close(); rmSync(folder, { recursive: true, force: true }); } };
}
const quest = { kind: 'quest', memberId: 'mbr_a', title: '跑一次回歸測試', when: { rule: 'daily', time: '23:00' } };

test('on time: once each time it comes round, and not before', () => {
  const { schedules, done, at, close } = make();
  const made = schedules.create('prj_a', quest);
  assert.equal(made.nextAt, new Date(2026, 11, 7, 23, 0).toISOString());
  at(new Date(2026, 11, 7, 22, 59, 59));
  assert.deepEqual(done, []);
  at(new Date(2026, 11, 7, 23, 0, 5));
  at(new Date(2026, 11, 7, 23, 0, 10));
  assert.deepEqual(done, ['mbr_a: 跑一次回歸測試']);
  assert.equal(schedules.list('prj_a')[0]!.nextAt, new Date(2026, 11, 8, 23, 0).toISOString());
  at(new Date(2026, 11, 8, 23, 0, 1));
  assert.equal(done.length, 2);
  assert.deepEqual([schedules.missed(), schedules.list('prj_a')[0]!.lastProblem], [[], '']);
  close();
});

test('missed while LUDYN was closed: listed with the last time, never done by itself; started by the user, once', () => {
  const { schedules, done, at, close } = make();
  const a = schedules.create('prj_a', quest);
  const b = schedules.create('prj_a', { kind: 'command', commandId: 'run_a', when: { rule: 'daily', time: '03:00' } });
  at(new Date(2026, 11, 10, 12, 0));
  assert.deepEqual(done, []);
  assert.deepEqual(schedules.missed().map((one) => [one.title, one.missedAt]), [['跑一次回歸測試', new Date(2026, 11, 9, 23, 0).toISOString()], ['清掉 build', new Date(2026, 11, 10, 3, 0).toISOString()]]);
  schedules.startMissed(b.id);
  assert.deepEqual(done, ['run_a']);
  assert.throws(() => schedules.startMissed(b.id), /not waiting/);
  schedules.seen();
  assert.deepEqual([schedules.missed(), done], [[], ['run_a']], 'the one not started waits for its next time');
  assert.equal(schedules.list('prj_a').find((one) => one.id === a.id)!.nextAt, new Date(2026, 11, 10, 23, 0).toISOString());
  close();
});

test('the edge: up to two minutes late is on time, later is missed', () => {
  const { schedules, done, at, close } = make();
  schedules.create('prj_a', quest);
  at(new Date(new Date(2026, 11, 7, 23, 0).getTime() + LATE_MS));
  assert.equal(done.length, 1);
  at(new Date(new Date(2026, 11, 8, 23, 0).getTime() + LATE_MS + 1));
  assert.deepEqual([done.length, schedules.missed().length], [1, 1]);
  close();
});

test('opened a moment after its time: it came round while LUDYN was closed, so it is missed', () => {
  const { schedules, done, at, close } = make();
  schedules.create('prj_a', quest);
  at(new Date(2026, 11, 7, 22, 30));
  // What core does as it opens.
  const opened = new Date(2026, 11, 7, 23, 0, 30);
  schedules.tick(0);
  assert.deepEqual([done, schedules.missed().length], [[], 0]);
  setClock(opened);
  schedules.tick(0);
  assert.deepEqual([done, schedules.missed().length], [[], 1]);
  close();
});

test('the one before still waits for its member: no second is opened, it is kept as missed', () => {
  const { schedules, done, at, close } = make();
  schedules.create('prj_a', quest);
  at(new Date(2026, 11, 7, 23, 0, 5));
  waiting = true;
  at(new Date(2026, 11, 8, 23, 0, 5));
  at(new Date(2026, 11, 9, 23, 0, 5));
  assert.deepEqual([done.length, schedules.missed().length], [1, 1]);
  waiting = false;
  at(new Date(2026, 11, 10, 23, 0, 5));
  assert.equal(done.length, 2);
  close();
});

test('while the user holds everything nothing starts by itself; it is kept as missed', () => {
  const { schedules, done, at, close } = make();
  schedules.create('prj_a', quest);
  schedules.create('prj_a', { kind: 'command', commandId: 'run_a', when: { rule: 'daily', time: '23:00' } });
  held = true;
  at(new Date(2026, 11, 7, 23, 0, 5));
  held = false;
  assert.deepEqual([done, schedules.missed().length], [[], 2]);
  at(new Date(2026, 11, 7, 23, 5));
  assert.deepEqual(done, [], 'not made up for by itself either');
  close();
});

test('once: it does not come round again; a time that has passed, another project and a missing member are refused', () => {
  const { schedules, done, at, close } = make();
  const once = schedules.create('prj_a', { ...quest, when: { rule: 'once', date: '2026-12-07', time: '22:30' } });
  at(new Date(2026, 11, 7, 22, 30, 1));
  assert.deepEqual([done.length, schedules.list('prj_a').find((one) => one.id === once.id)!.nextAt], [1, null]);
  const refused = (input: Record<string, unknown>) => {
    try {
      schedules.create('prj_a', input);
      return 'made';
    } catch (error) {
      return (error as { code: string }).code;
    }
  };
  assert.equal(refused({ ...quest, when: { rule: 'once', date: '2026-12-07', time: '08:00' } }), 'schedule_in_the_past');
  assert.equal(refused({ ...quest, memberId: 'mbr_x' }), 'invalid_member');
  assert.equal(refused({ ...quest, title: ' ' }), 'invalid_title');
  assert.equal(refused({ ...quest, when: { rule: 'weekly', weekday: 7, time: '08:00' } }), 'invalid_schedule_rule');
  assert.equal(refused({ ...quest, when: { rule: 'daily', time: '25:00' } }), 'invalid_schedule_time');
  assert.equal(refused({ kind: 'command', commandId: 'run_x', when: quest.when }), 'invalid_schedule_kind');
  close();
});

test('a member who is gone: it says so and does nothing', () => {
  const { db, schedules, done, at, close } = make();
  schedules.create('prj_a', quest);
  db.exec("DELETE FROM members WHERE id = 'mbr_a'");
  at(new Date(2026, 11, 7, 23, 0, 1));
  assert.deepEqual([done, schedules.list('prj_a')[0]!.lastProblem], [[], 'member_gone']);
  close();
});
