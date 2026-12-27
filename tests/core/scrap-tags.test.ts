import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, test } from 'node:test';
import { call, makeFakeClis, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// Tags on scraps. The stand-in side seat only.

let clis: FakeClis;
let core: TestCore;
let project: string;
let pile: string;
before(() => {
  clis = makeFakeClis(['claude']);
});
beforeEach(async () => {
  core = await startTestCore({ env: clis.env });
  project = (await api('POST', '/projects', { folderPath: core.makeFolder('game') })).body.id;
  pile = (await api('POST', `/projects/${project}/piles`, { name: 'one' })).body.id;
});
afterEach(() => core.stop());
const api = (method: string, route: string, body?: unknown) => call(core, route, { method, body });
const scrap = async (body: string) => (await api('POST', `/projects/${project}/scraps`, { pileId: pile, body })).body.id as string;
const tag = (id: string, name: string, on = true) => api('POST', `/scraps/${id}/tags`, { name, on });
const board = async () => (await api('GET', `/projects/${project}/bench`)).body;
const on = async (id: string) => (await board()).piles.flatMap((one: any) => one.scraps).find((one: any) => one.id === id);
const names = (list: any[]) => list.map((one) => one.name);

test('one list for the project: a new tag gets the next of six colours, an old one keeps its own', async () => {
  const a = await scrap('a');
  const b = await scrap('b');
  for (const name of ['t0', 't1', 't2', 't3', 't4', 't5', 't6']) await tag(a, name);
  await tag(b, 't1');
  assert.deepEqual((await on(a)).tags.map((one: any) => one.color), [0, 1, 2, 3, 4, 5, 0]);
  assert.deepEqual((await on(b)).tags, [{ name: 't1', color: 1 }]);
  await tag(a, 't1', false);
  assert.ok(!names((await on(a)).tags).includes('t1'));
  assert.ok(names((await board()).tags).includes('t1'), 'b still has it');
  await tag(b, 't1', false);
  assert.ok(!names((await board()).tags).includes('t1'));
  await tag(b, 't1');
  assert.equal((await on(b)).tags[0].color, 1, 'the same colour as before');
  assert.equal((await tag(a, '  ')).body.code, 'invalid_tag');
  assert.equal((await tag(b, 'a name far too long for a tag')).status, 204);
  assert.ok(names((await on(b)).tags).includes('a name far t'.trim()));
});

test('suggested by a side seat: nothing is the scrap until it is kept; one, all, or none', async () => {
  const a = await scrap('三種鏟子');
  const b = await scrap('天氣');
  await tag(b, '其他');
  const suggest = async () => {
    const { id } = (await api('POST', `/projects/${project}/tidy`, { wants: ['tags'], cli: 'claude-code' })).body;
    return until(async () => (await api('GET', `/tidy/${id}`)).body, (proposal) => proposal.state !== 'running', 'the suggestions', 20_000);
  };
  const proposal = await suggest();
  assert.deepEqual([proposal.state, proposal.items], ['ready', []], JSON.stringify(proposal));
  assert.deepEqual([(await on(a)).tags, names((await on(a)).suggestedTags)], [[], ['鏟子']]);
  assert.deepEqual([names((await on(b)).tags), (await on(b)).suggestedTags], [['其他'], []], 'one it has is not suggested again');
  await tag(a, '鏟子');
  assert.deepEqual([names((await on(a)).tags), (await on(a)).suggestedTags], [['鏟子'], []]);

  await tag(a, '鏟子', false);
  await suggest();
  await api('POST', `/projects/${project}/suggested-tags`, { keep: false });
  assert.deepEqual([(await on(a)).tags, (await on(a)).suggestedTags], [[], []]);
  await suggest();
  await api('POST', `/projects/${project}/suggested-tags`, { keep: true });
  assert.deepEqual([names((await on(a)).tags), (await on(a)).suggestedTags], [['鏟子'], []]);
});
