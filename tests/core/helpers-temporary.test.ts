import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, test } from 'node:test';
import { addMember, call, makeFakeClis, memberOf, openTerminal, ptyHost, startTestCore, until, untilState, type FakeClis, type TestCore } from './helpers.ts';

// Temporary helpers. The stand-in CLI only.

let clis: FakeClis;
let core: TestCore;
let projectId: string;
let asker: string;
before(() => {
  clis = makeFakeClis(['claude']);
});
beforeEach(async () => {
  core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
  asker = await addMember(core, projectId, { name: 'Che' });
});
afterEach(() => core.stop());

const ask = (memberId = asker, body: unknown = { task: 'CSV to JSON', note: 'Convert prices.csv to prices.json.' }) => call(core, `/members/${memberId}/tools/ask_for_helper`, { method: 'POST', body });
const cards = async () => ((await call(core, '/sheet/waiting')).body.items as any[]).filter((card) => card.helper);
const answer = (id: string, allow: boolean) => call(core, `/helpers/${id}`, { method: 'POST', body: { allow } });
const roster = async () => (await call(core, `/projects/${projectId}/members`)).body.items as any[];
const quests = async () => (await call(core, '/quests')).body.items as any[];

test('asked: a slip in the tray, one at a time, and nothing starts', async () => {
  assert.match(JSON.stringify((await ask(asker, { task: '', note: 'x' })).body), /invalid_task|one line/);
  await ask();
  await ask();
  const [card, ...more] = await cards();
  assert.deepEqual([more.length, card.memberId, card.helper.task, card.helper.cli], [0, asker, 'CSV to JSON', 'claude-code']);
  assert.equal((await roster()).length, 1);
});

test('not allowed: nobody comes; it may be asked again', async () => {
  await ask();
  const [card] = await cards();
  assert.equal((await answer(card.helper.id, false)).status, 200);
  assert.equal((await answer(card.helper.id, true)).body.code, 'helper_answered');
  // On the decision wall: asked for a helper, and refused.
  const wall = ((await call(core, `/projects/${projectId}/decisions`)).body.items as any[]).filter((entry) => entry.ref === card.helper.id);
  assert.deepEqual(wall.map((entry) => [entry.kind, entry.question.key, entry.question.params.what, entry.chosen, entry.raisedBy, entry.raisedName]), [['helper', 'say.helper.ask', 'CSV to JSON', 1, asker, 'Che']]);
  assert.deepEqual([(await cards()).length, (await roster()).length], [0, 1]);
  await ask();
  assert.equal((await cards()).length, 1);
});

test('allowed: a temporary member with a part of the quest; it cannot ask; when the part is back it leaves', async () => {
  await call(core, `/members/${asker}`, { method: 'PATCH', body: { model: 'sonnet' } });
  await ask();
  const { helperId } = (await answer((await cards())[0].helper.id, true)).body;
  const helper = await memberOf(core, helperId);
  assert.deepEqual([helper.temporary, helper.name, helper.cli, helper.model, helper.session?.state], [true, 'Che的幫手', 'claude-code', 'sonnet', 'running']);
  assert.equal((await memberOf(core, asker)).temporary, undefined);
  const part = (await quests()).find((quest) => quest.holderMemberId === helperId);
  assert.equal(part.title, 'CSV to JSON');
  const main = (await quests()).find((quest) => quest.id === part.parentId);
  assert.equal(main.holderMemberId, asker);

  // It is told, and cannot ask for a helper of its own.
  const terminal = await openTerminal(core, helper.session!.id);
  // Typed only after the part went in whole (the stand-in echoes it once Enter is in).
  await terminal.waitFor(/echo:[^]*Convert prices.csv/);
  assert.match(JSON.stringify((await ask(helperId)).body), /no tool called/);
  assert.match(JSON.stringify((await ask()).body), /helper_already/);

  // The part is back while the helper's turn still runs: it stays until the turn is over.
  terminal.type('work 8\r');
  await untilState(core, helperId, 'working');
  await call(core, `/quests/${part.id}/picture-waiver`, { method: 'POST', body: { reason: 'no screen' } });
  const back = await call(core, `/members/${helperId}/tools/hand_over`, { method: 'POST', body: { quest_id: part.id, kind: 'done', note: 'done', to: 'boss' } });
  assert.match(JSON.stringify(back.body), /delivered|queued/);
  assert.equal((await roster()).length, 2);
  await until(async () => (await roster()).length, (count) => count === 1, 'the helper to leave', 30_000);
  assert.equal((await quests()).find((quest) => quest.id === main.id).holderMemberId, asker);
  await ask();
  assert.equal((await cards()).length, 1, 'another may be asked for');
  await terminal.close();
});

test('a helper asks as the one who asked for it does, however loose the setting for everyone is', async () => {
  await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'cli.permissionMode': 'auto' } } });
  await call(core, `/settings?scope=member:${asker}`, { method: 'PATCH', body: { values: { 'cli.permissionMode': 'ask' } } });
  await ask();
  const { helperId } = (await answer((await cards())[0].helper.id, true)).body;
  const terminal = await openTerminal(core, (await memberOf(core, helperId)).session!.id);
  await terminal.waitFor('READY');
  const args = clis.record('claude').args;
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'default');
  await terminal.close();
});

test('a helper whose part is on the user\'s desk stays; removed by the user, the request is over', async () => {
  await ask();
  const { helperId } = (await answer((await cards())[0].helper.id, true)).body;
  const part = (await quests()).find((quest) => quest.holderMemberId === helperId);
  await call(core, `/members/${helperId}/tools/hand_over`, { method: 'POST', body: { quest_id: part.id, kind: 'ask', note: 'which?', to: 'boss' } });
  await new Promise((resolve) => setTimeout(resolve, 6000));
  assert.equal((await roster()).length, 2);
  await call(core, `/members/${helperId}`, { method: 'DELETE' });
  await until(async () => (await ask()).body, (body) => !JSON.stringify(body).includes('helper_already'), 'the request to be over', 15_000);
});
