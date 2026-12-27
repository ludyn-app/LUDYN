import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { DecisionWall, type DecidedInput } from '../../src/core/decisions/decision-wall.ts';
import { ApiError } from '../../src/core/errors.ts';
import { EventHub } from '../../src/core/events.ts';

// The decision wall: only ever added to; an overturn is a new slip, and only once stamped "go with the new one" a new
// entry that names the old one.

const setUp = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db, migrations);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'game', 'C:/game', 'c:/game', 'x', 'x')").run();
  const events = new EventHub();
  const topics: string[] = [];
  events.subscribe((event) => topics.push(event.topic));
  return { db, wall: new DecisionWall(db, events), topics };
};
const slip = (ref: string, at: string, more: Partial<DecidedInput> = {}): DecidedInput => ({
  projectId: 'prj_a',
  source: 'slip',
  kind: 'question',
  ref,
  question: { text: '存檔槽上限要幾格？' },
  options: [
    { text: '8 格', by: '程式' },
    { text: '3 格', by: '程式' },
  ],
  chosen: 0,
  chosenText: '8 格',
  raisedBy: 'mbr_a',
  raisedName: '程式',
  questId: 'qst_a',
  questTitle: '存檔系統',
  at,
  ...more,
});
const refuses = (work: () => unknown, code: string) => assert.throws(work, (error: unknown) => error instanceof ApiError && error.code === code);

test('written once, newest first; the same thing a second time is left out; a row cannot be changed', () => {
  const { db, wall, topics } = setUp();
  wall.record(slip('itm_1#0', '2026-12-01T00:00:00Z'));
  wall.record(slip('itm_2#0', '2026-12-02T00:00:00Z', { chosen: -1, chosenText: '' }));
  wall.record(slip('itm_1#0', '2026-12-03T00:00:00Z', { chosenText: 'again' }));
  const list = wall.list('prj_a');
  assert.deepEqual(list.map((entry) => [entry.ref, entry.chosen, entry.questTitle, entry.overturnedBy]), [['itm_2#0', -1, '存檔系統', null], ['itm_1#0', 0, '存檔系統', null]]);
  assert.equal(topics.filter((topic) => topic === 'decisions.changed').length, 2);
  assert.throws(() => db.prepare("UPDATE decision_wall SET chosen_text = 'changed'").run(), /only ever added to/);
  // The names stay as they were.
  assert.equal(list[1]!.raisedName, '程式');
});

test('overturn: a slip on My Desk, the wall unchanged until it is stamped; "go with the new one" links the two', () => {
  const { wall } = setUp();
  wall.record(slip('itm_1#0', '2026-12-01T00:00:00Z'));
  const old = wall.list('prj_a')[0]!;
  refuses(() => wall.overturn(old.id, { text: '' }), 'invalid_text');
  refuses(() => wall.overturn(old.id, { text: 'x'.repeat(301) }), 'invalid_text');
  refuses(() => wall.overturn('dwe_none', { text: '改成 3 格' }), 'decision_not_found');
  const { slipId } = wall.overturn(old.id, { text: '改成 3 格', why: '主機遊戲都這樣' });
  assert.equal(wall.list('prj_a').length, 1, 'the wall does not change before the stamp');
  assert.equal(wall.list('prj_a')[0]!.overturnWaiting, true);
  refuses(() => wall.overturn(old.id, { text: '再改' }), 'overturn_waiting');
  const cards = wall.waitingCards();
  assert.deepEqual(cards.map((card) => [card.memberId, card.questId, card.overturnSlip?.text, card.overturnSlip?.why, card.overturnSlip?.entryId]), [['', 'qst_a', '改成 3 格', '主機遊戲都這樣', old.id]]);
  wall.answer(slipId, true);
  refuses(() => wall.answer(slipId, false), 'slip_answered');
  assert.equal(wall.waitingCards().length, 0);
  const [newer, older] = wall.list('prj_a');
  assert.deepEqual([newer!.kind, newer!.source, newer!.chosen, newer!.overturns, newer!.raisedBy, newer!.questTitle], ['overturn', 'slip', 0, old.id, '', '存檔系統']);
  assert.deepEqual(newer!.question, { key: 'say.wall.overturnAsk', params: { date: old.decidedAt, q: { text: '存檔槽上限要幾格？' } } });
  assert.deepEqual(newer!.options.map((one) => ('key' in one ? [one.key, one.params] : [])), [
    ['say.wall.overturnNew', { text: '改成 3 格' }],
    ['say.wall.overturnKeep', { old: { text: '8 格' } }],
  ]);
  assert.deepEqual([older!.id, older!.overturnedBy, older!.overturnWaiting], [old.id, newer!.id, false]);
  refuses(() => wall.overturn(old.id, { text: '又改' }), 'decision_overturned');
});

test('overturn kept: a decision on the wall too, but the old one is not overturned and can be asked again', () => {
  const { wall } = setUp();
  wall.record(slip('rtd_1', '2026-12-01T00:00:00Z', { source: 'table', kind: 'table', chosen: -1, chosenText: '' }));
  const old = wall.list('prj_a')[0]!;
  wall.answer(wall.overturn(old.id, { text: '還是要做' }).slipId, false);
  const [newer, older] = wall.list('prj_a');
  assert.deepEqual([newer!.chosen, newer!.overturns, older!.overturnedBy], [1, null, null]);
  assert.deepEqual(newer!.options[1], { key: 'say.wall.overturnKeep', params: { old: { key: 'say.wall.none' } }, by: null });
  assert.ok(wall.overturn(old.id, { text: '再問一次' }).slipId);
});

test('a project deleted takes its wall and its overturn slips along', () => {
  const { db, wall } = setUp();
  wall.record(slip('itm_1#0', '2026-12-01T00:00:00Z'));
  const old = wall.list('prj_a')[0]!;
  wall.answer(wall.overturn(old.id, { text: '改成 3 格' }).slipId, true);
  wall.overturn(wall.list('prj_a')[0]!.id, { text: '改回來' });
  db.prepare("DELETE FROM projects WHERE id = 'prj_a'").run();
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM decision_wall').get() as { n: number }).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM overturn_slips').get() as { n: number }).n, 0);
});

test('a row cannot be deleted on its own or replaced by one with the same id; deleting the project still takes the wall', () => {
  const { db, wall } = setUp();
  wall.record(slip('itm_1#0', '2026-12-01T00:00:00Z'));
  const id = wall.list('prj_a')[0]!.id;
  assert.throws(() => db.prepare('DELETE FROM decision_wall').run(), /only ever added to/);
  assert.throws(() => db.prepare("INSERT OR REPLACE INTO decision_wall SELECT * FROM decision_wall WHERE id = ?").run(id), /only ever added to/);
  assert.equal(wall.list('prj_a').length, 1);
  db.prepare("DELETE FROM projects WHERE id = 'prj_a'").run();
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM decision_wall').get() as { n: number }).n, 0);
});
