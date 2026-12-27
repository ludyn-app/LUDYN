import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, test } from 'node:test';
import type { SecretVault } from '../../src/core/own-tools/own-tools.ts';
import { addMember, call, makeFakeClis, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// A quest in a service member's hands, through the whole core: the window's routes, a member's tools, a send card of an
// own-tool service member for a quest it holds, and removing it. The service is the stand-in of service.test.ts.

const UPSTREAM = path.resolve(import.meta.dirname, '..', 'fixtures', 'fake-upstream-mcp.mjs');
const SECRET = 'sk-test-9c41d0e2b7a58f2c';
const values = new Map<string, string>();
const vault: SecretVault = { available: () => true, put: async (name, value) => void values.set(name, value), get: async (name) => values.get(name), remove: async (name) => void values.delete(name) };

let clis: FakeClis;
let core: TestCore;
let projectId: string;
let folder: string;
let artist: string;
let serviceId: string;

const api = (method: string, route: string, body?: unknown) => call(core, route, { method, body });
const quest = async (id: string) => (await api('GET', `/quests/${id}`)).body;

before(() => {
  clis = makeFakeClis(['claude']);
});
beforeEach(async () => {
  core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' }, ownToolsVault: vault, ownToolsCheckMs: 60_000 });
  folder = core.makeFolder('castle');
  projectId = (await api('POST', '/projects', { folderPath: folder })).body.id;
  artist = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
  await api('PUT', '/own-tools/secrets/model-key', { value: SECRET });
  const record = path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-svc-holder-')), 'upstream.log');
  const serverId = (
    await api('POST', '/own-tools', {
      name: 'model-gen',
      scope: 'personal',
      kind: 'command',
      connection: { command: process.execPath, args: [UPSTREAM, '--stdio', '--record', record], env: { FAKE_UPSTREAM_TOKEN: SECRET, FAKE_UPSTREAM_SERVICE: '1' } },
      secretFields: { FAKE_UPSTREAM_TOKEN: 'model-key' },
    })
  ).body.id;
  await api('POST', `/own-tools/${serverId}/try`);
  serviceId = (await api('POST', `/projects/${projectId}/services`, { name: '立體工坊', role: '3D 模型', serverId, callTool: 'make_model', estimateTool: 'estimate', balanceTool: 'balance', costMode: 'service', costEach: '', termsUrl: 'https://example.test/terms', termsAgreed: true, outFolder: 'Assets/Models' })).body.id;
  assert.ok(serviceId);
});
afterEach(() => core.stop());

test('given by the window, or by a member’s hand_over; members and the tools see who has it', async () => {
  const given = await api('POST', `/services/${serviceId}/quests`, { title: '守衛模型', text: '照圖' });
  assert.deepEqual([given.status, given.body.holder, given.body.holderMemberId], [201, { kind: 'service', id: serviceId, name: '立體工坊' }, null]);
  assert.equal((await api('POST', '/services/svc_none/quests', { title: 'x', text: '' })).body.code, 'service_not_found');

  const mine = (await api('POST', `/members/${artist}/quests`, { title: '箱子模型', text: '畫圖，再交給立體工坊' })).body.id;
  const handed = await api('POST', `/members/${artist}/tools/hand_over`, { quest_id: mine, to: '立體工坊', kind: 'pass', note: '圖在 ref/box.png' });
  assert.match(JSON.stringify(handed.body), /使用者 starts it/);
  assert.equal((await quest(mine)).holder.id, serviceId);
  assert.match(JSON.stringify((await api('POST', `/members/${artist}/tools/quest_read`, { quest_id: mine })).body), /"?holder\\?"?: ?\\?"立體工坊/);
  assert.match(JSON.stringify((await api('POST', `/members/${artist}/tools/team_list`, {})).body), /立體工坊/);

  // The user takes it back out of its hands for a member; it can be given again.
  assert.equal((await api('POST', `/quests/${mine}/move`, { memberId: artist })).body.holder.kind, 'member');
  assert.equal((await api('POST', `/quests/${mine}/move`, { serviceId })).body.holder.kind, 'service');
});

test('its send card for a quest it holds: the quest stays with it until the card is accepted, then it is turned in and finished', async () => {
  const held = (await api('POST', `/services/${serviceId}/quests`, { title: '守衛模型', text: '照圖' })).body.id;
  const other = (await api('POST', `/members/${artist}/quests`, { title: '別人的', text: 'x' })).body.id;
  assert.equal((await api('POST', `/services/${serviceId}/calls`, { text: 'x', pictures: [], questId: other })).body.code, 'quest_not_yours');
  const card = (await api('POST', `/services/${serviceId}/calls`, { text: '低多邊形守衛', pictures: [], questId: held })).body;
  assert.equal(card.questId, held, JSON.stringify(card));
  const at = async (state: (one: any) => boolean, what: string) => until(async () => (await api('GET', `/services/${serviceId}/calls`)).body.items.find((one: any) => one.id === card.id), state, what);
  await at((one) => one.problem === null, 'the estimate');
  assert.equal((await api('POST', `/service-calls/${card.id}/send`)).status, 202);
  await at((one) => one.state === 'handed_in', 'the hand-in');
  assert.equal((await quest(held)).holder.id, serviceId);
  assert.equal((await api('POST', `/service-calls/${card.id}/accept`, {})).body.state, 'accepted');
  const done = await quest(held);
  assert.notEqual(done.acceptedAt, null);
  assert.deepEqual(done.trail.map((stamp: any) => `${stamp.kind} ${stamp.fromName}>${stamp.toName}`), ['assigned boss>立體工坊', 'turned-in 立體工坊>boss', 'accepted null>null']);
  assert.deepEqual(done.trail[1].files.length > 0 && done.trail[1].files.every((file: string) => file.startsWith('Assets/Models/')), true);
});

test('removed while it holds a quest: the quest is on the desk; given on through the desk', async () => {
  const held = (await api('POST', `/services/${serviceId}/quests`, { title: '守衛模型', text: '照圖' })).body.id;
  assert.equal((await api('DELETE', `/services/${serviceId}`)).status, 204);
  assert.equal((await quest(held)).holder.kind, 'boss');
  const [item] = (await api('GET', '/desk')).body.items;
  assert.deepEqual([item.questId, item.reason, item.memberName], [held, 'member-gone', '立體工坊']);
  assert.equal((await api('POST', `/desk/${item.id}/let-through`, { to: artist })).status, 200);
  assert.equal((await quest(held)).holder.id, artist);
});

test('a branch of its own for a quest a service member holds: made and put off the list, with nobody to tell', async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test Person');
  git('config', 'user.email', 'person@example.invalid');
  writeFileSync(path.join(folder, 'a.txt'), 'a');
  git('add', '.');
  git('commit', '-q', '-m', 'a');
  const held = (await api('POST', `/services/${serviceId}/quests`, { title: 'Guard model', text: '照圖' })).body.id;
  assert.equal((await api('POST', `/quests/${held}/branch`, {})).status, 201);
  assert.equal((await api('POST', `/quests/${held}/branch/forget`, {})).status, 204);
  assert.equal((await quest(held)).holder.id, serviceId);
});

test('「收下，再交給…」 is asked through the desk’s accept; a member’s turn-in is not taken that way', async () => {
  const mine = (await api('POST', `/members/${artist}/quests`, { title: '圖', text: 'x' })).body.id;
  await api('POST', `/quests/${mine}/picture-waiver`, { reason: 'no screen' });
  await api('POST', `/members/${artist}/tools/hand_over`, { quest_id: mine, to: 'boss', kind: 'done', note: '好了' });
  const [item] = (await api('GET', '/desk')).body.items;
  assert.equal((await api('POST', `/desk/${item.id}/accept`, { to: 7 })).body.code, 'invalid_target');
  assert.equal((await api('POST', `/desk/${item.id}/accept`, { to: serviceId })).body.code, 'wrong_kind');
  assert.equal((await quest(mine)).acceptedAt, null);
  assert.equal((await api('POST', `/desk/${item.id}/accept`)).status, 200);
});

test('the progress page: with a service member it is in progress under its name; nobody has it once that one is removed', async () => {
  const held = (await api('POST', `/services/${serviceId}/quests`, { title: '守衛模型', text: '照圖' })).body.id;
  const one = async () => {
    const view = (await api('GET', `/projects/${projectId}/progress`)).body;
    return [...view.unlinked, ...view.stuck].find((quest: any) => quest.questId === held);
  };
  assert.deepEqual([(await one()).standing, (await one()).holder], ['in_progress', { memberId: null, name: '立體工坊' }]);
  await api('DELETE', `/services/${serviceId}`);
  assert.deepEqual([(await one()).standing, (await one()).holder, (await one()).from.name], ['unclaimed', null, '立體工坊']);
});

test('a quest for a 3D model points at the service member whose role says so: a suggestion only', async () => {
  const ask = async (title: string, text = '') => (await api('POST', `/projects/${projectId}/assign-advice?language=zh-TW`, { title, text, memberId: artist })).body.advice;
  for (const title of ['做一個低模角色', '守衛的 3D 模型', '守衛的3D模型', 'Low poly guard, as GLB', '寶箱模型，2,000 三角面以內']) {
    const advice = await ask(title);
    assert.deepEqual([advice?.target, advice?.people, advice?.remind], [{ kind: 'service', id: serviceId, title: '3D 模型' }, [], false], title);
  }
  assert.equal((await ask('畫守衛的三視圖')).target.id, 'artist');
  assert.equal((await ask('把守衛模型匯入遊戲')).target.id, 'engineer');
  await api('DELETE', `/services/${serviceId}`);
  assert.notEqual((await ask('做一個低模角色'))?.target.kind, 'service', 'nobody to suggest any more');
});
