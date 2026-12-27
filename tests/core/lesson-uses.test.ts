import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, test } from 'node:test';
import { searchWeight } from '../../src/core/knowledge/lesson-uses.ts';
import { shareOf } from '../../src/shared/lesson-map-layout.ts';
import { addMember, call, makeFakeClis, startTestCore, type TestCore } from './helpers.ts';

// What came of the quests a lesson was used in, and writing up a quest sent back.

const clis = makeFakeClis(['claude']);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let core: TestCore;
let project: string;
let member: string;
let folder: string;
beforeEach(async () => {
  core = await startTestCore({ env: clis.env });
  folder = core.makeFolder('game');
  writeFileSync(path.join(folder, 'shot.png'), PNG);
  project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  member = await addMember(core, project, { name: 'Che' });
});
afterEach(() => core.stop());

const post = (route: string, body: unknown = {}) => call(core, route, { method: 'POST', body });
const tool = (name: string, body: unknown) => post(`/members/${member}/tools/${name}`, body);
const lessonOf = async (id: string) => (await call(core, `/projects/${project}/lesson-map`)).body.lessons.find((one: { id: string }) => one.id === id);
const cards = async () => ((await call(core, '/sheet/waiting')).body.items as any[]).filter((card) => card.writeUp);
const open = async (title: string) => (await tool('quest_open', { title })).body as { id?: string; quest_id?: string; result?: unknown };
async function quest(title: string): Promise<string> {
  await open(title);
  return ((await call(core, '/quests')).body.items as any[]).find((one) => one.title === title).id;
}
/** Turned in, and what the user did with it. */
async function turnIn(id: string, then: 'accept' | 'send-back'): Promise<void> {
  // Sent back, it goes to the member's terminal, which is not running here: the user's waiver does for the picture.
  await post(`/quests/${id}/picture-waiver`, { reason: 'test' });
  const handed = await tool('hand_over', { quest_id: id, kind: 'done', note: 'done', files: ['shot.png'] });
  assert.equal(handed.status, 200, JSON.stringify(handed.body));
  const item = ((await call(core, '/desk')).body.items as any[]).find((one) => one.questId === id);
  assert.ok(item, JSON.stringify(handed.body));
  const done = await post(`/desk/${item.id}/${then}`, then === 'send-back' ? { text: 'again' } : {});
  assert.ok(done.status < 300, JSON.stringify(done.body));
}

test('a quest counts once, by how it stands; what nobody looked up, or is not settled, does not', async () => {
  const made = (await post(`/projects/${project}/lessons`, { claim: '存檔先寫暫存檔再改名', detail: 'x', sources: [{ kind: 'user_said', ref: '我說的' }] })).body;
  const lesson = { id: made.lessonId as string };
  assert.ok(lesson.id, JSON.stringify(made));
  assert.equal((await lessonOf(lesson.id)).uses, null);
  const id = await quest('存檔');
  await tool('pull_from_shelf', { ref: `lesson:${lesson.id}` });
  await tool('pull_from_shelf', { ref: `lesson:${lesson.id}` });
  assert.equal((await lessonOf(lesson.id)).uses, null, 'not settled');
  await turnIn(id, 'send-back');
  assert.deepEqual((await lessonOf(lesson.id)).uses, { used: 1, accepted: 0 });
  await turnIn(id, 'send-back');
  assert.deepEqual((await lessonOf(lesson.id)).uses, { used: 1, accepted: 0 });
  await turnIn(id, 'accept');
  assert.deepEqual((await lessonOf(lesson.id)).uses, { used: 1, accepted: 1 });
  const node = (await call(core, `/projects/${project}/graph`)).body.nodes.find((one: { id: string }) => one.id === `lesson:${lesson.id}`);
  assert.deepEqual(node.uses, { used: 1, accepted: 1 });

  // 3. Asked once whether to write it up; "not this time" is the end of it.
  const [card, ...more] = await cards();
  assert.deepEqual([more.length, card.writeUp.quest, card.writeUp.times, card.memberId], [0, '存檔', 2, member]);
  assert.equal((await post(`/write-ups/${card.writeUp.id}`, { write: false })).status, 204);
  assert.equal((await post(`/write-ups/${card.writeUp.id}`, { write: true })).body.code, 'write_up_answered');
  assert.equal((await cards()).length, 0);
  // On the decision wall: asked, and "not this time" taken.
  const wall = ((await call(core, `/projects/${project}/decisions`)).body.items as any[]).filter((entry) => entry.kind === 'write-up');
  assert.deepEqual(wall.map((entry) => [entry.ref, entry.question.key, entry.question.params.quest, entry.question.params.n, entry.chosen, entry.raisedBy, entry.questTitle]), [[card.writeUp.id, 'say.writeUp.ask', '存檔', 2, 1, member, '存檔']]);
});

test('only the quest they are on counts; a part is what its whole quest came to, and they count once together', async () => {
  const id = (await post(`/projects/${project}/lessons`, { claim: '先寫暫存檔', detail: 'x', sources: [{ kind: 'user_said', ref: '我說的' }] })).body.lessonId as string;
  const other = await quest('別的');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const main = await quest('主要');
  await tool('pull_from_shelf', { ref: `lesson:${id}` });
  await turnIn(other, 'accept');
  assert.equal((await lessonOf(id)).uses, null, 'the other quest did not use it');
  const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
  db.prepare("INSERT INTO quests (id, project_id, title, about, origin, holder_member_id, parent_id, held_since, created_at, accepted_at, position) VALUES ('qst_part', ?, '部分', '', 'part', NULL, ?, '2026-12-08', '2026-12-08', '2026-12-08', 9)").run(project, main);
  db.prepare("INSERT INTO knowledge_uses (quest_id, project_id, entity, entity_id, at) VALUES ('qst_part', ?, 'lesson', ?, '2026-12-08')").run(project, id);
  db.close();
  assert.equal((await lessonOf(id)).uses, null, 'a part that came back is not the user accepting it');
  await turnIn(main, 'send-back');
  assert.deepEqual((await lessonOf(id)).uses, { used: 1, accepted: 0 });
  await turnIn(main, 'accept');
  assert.deepEqual((await lessonOf(id)).uses, { used: 1, accepted: 1 });
});

test('not asked: accepted at once, turned off, or by a member who is gone', async () => {
  await turnIn(await quest('一次過'), 'accept');
  assert.equal((await cards()).length, 0);
  await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'quest.askSkillCard': false } } });
  const off = await quest('關掉');
  await turnIn(off, 'send-back');
  await turnIn(off, 'accept');
  await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'quest.askSkillCard': true } } });
  assert.equal((await cards()).length, 0);
  const id = await quest('退回過');
  await turnIn(id, 'send-back');
  await turnIn(id, 'accept');
  assert.equal((await cards()).length, 1);
  await call(core, `/members/${member}`, { method: 'DELETE' });
  assert.equal((await cards()).length, 0);
});

test('the bands have no gaps, and a search moves by at most a tenth', () => {
  assert.deepEqual([[0, 0], [1, 1], [3, 2], [2, 1], [3, 1], [1, 0]].map(([used, accepted]) => shareOf({ used: used!, accepted: accepted! })), [null, 'most', 'most', 'half', 'few', 'few']);
  assert.equal(searchWeight(undefined), 1);
  assert.ok(searchWeight({ used: 1000, accepted: 1000 }) <= 1.1 && searchWeight({ used: 1000, accepted: 1000 }) > 1.09);
  assert.ok(searchWeight({ used: 1000, accepted: 0 }) >= 0.9);
  assert.ok(Math.abs(searchWeight({ used: 1, accepted: 1 }) - 1.0333) < 0.001);
});
