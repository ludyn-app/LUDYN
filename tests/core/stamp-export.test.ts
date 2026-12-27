import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// The stamps exported before a project is deleted: the stamps table's columns plus the quest's title, one per stamp,
// only this project's, oldest first; the window only.

let core: TestCore;
before(async () => {
  core = await startTestCore();
});
after(() => core.stop());

test("a project's stamps for the export: its own only, oldest first, with the quest's title; the window only", async () => {
  const projectOf = async (name: string) => (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder(name) } })).body.id as string;
  const game = await projectOf('game');
  const other = await projectOf('other');
  const member = await addMember(core, game, { name: '阿澈' });
  const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '存檔系統', text: '做存檔' } })).body.id as string;
  await call(core, `/members/${await addMember(core, other)}/quests`, { method: 'POST', body: { title: '別的專案', text: '' } });

  const answer = await call(core, `/projects/${game}/stamps`);
  assert.equal(answer.status, 200);
  const items = answer.body.items as Array<Record<string, unknown>>;
  assert.ok(items.length > 0);
  assert.ok(items.every((item) => item['quest_id'] === quest && item['quest_title'] === '存檔系統'));
  const numbers = items.map((item) => item['sequence'] as number);
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
  for (const column of ['sequence', 'quest_id', 'at', 'kind', 'actor', 'actor_name', 'from_holder', 'to_holder', 'note', 'files', 'via']) assert.ok(column in items[0]!, column);
  assert.ok(Array.isArray(items[0]!['files']));

  const fromPhone = await call(core, `/projects/${game}/stamps`, { headers: { [REVISION_HEADER]: String(API_REVISION) } });
  assert.deepEqual([fromPhone.status, fromPhone.body.code], [403, 'window_only']);
  assert.equal((await call(core, '/projects/prj_nope/stamps')).status, 404);
});
