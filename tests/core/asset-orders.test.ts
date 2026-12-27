import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, before, beforeEach, test } from 'node:test';
import { pngBytes } from '../fixtures/picture.mjs';
import { addMember, call, makeFakeClis, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// Asset orders through the whole core: a service member who works by hand, the order from the draft to the files in the
// project, what it cost and where the files came from. Nothing is called.

const glb = (fill = 1): Buffer => {
  const bytes = Buffer.alloc(64, fill);
  bytes.write('glTF', 0, 'latin1');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(64, 8);
  return bytes;
};

let clis: FakeClis;
let core: TestCore;
let projectId: string;
let folder: string;
let artist: string;
let serviceId: string;

const api = (method: string, route: string, body?: unknown) => call(core, route, { method, body });
const quest = async (id: string) => (await api('GET', `/quests/${id}`)).body;
const order = async (id: string) => (await api('GET', `/asset-orders/${id}`)).body;
const orders = async () => (await api('GET', `/services/${serviceId}/asset-orders`)).body.items;
const status = async () => (await api('GET', `/services/${serviceId}`)).body.status;
const give = async (title = '主角模型') => (await api('POST', `/services/${serviceId}/quests`, { title, text: '三頭身' })).body.id as string;
const put = async (one: any, files: Record<string, Buffer>) => {
  for (const [name, bytes] of Object.entries(files)) writeFileSync(path.join(one.inbox.folder, name), bytes);
  return until(() => order(one.id), (now: any) => now.inbox.files.length === Object.keys(files).length, 'the files were taken in', 20_000);
};
/** Given, started, files put in, "that is all". */
const made = async (questId: string, files: Record<string, Buffer> = { 'hero.glb': glb(), 'hero.png': pngBytes(80, 80) }) => {
  const draft = (await orders()).find((one: any) => one.questId === questId && one.state === 'draft');
  const started = await api('POST', `/asset-orders/${draft.id}/start`);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await put(started.body, files);
  return (await api('POST', `/asset-orders/${draft.id}/that-is-all`)).body;
};
const picks = (one: any) => one.inbox.files.filter((file: any) => !file.proof).map(({ id, sha256 }: any) => ({ id, sha256 }));
const item = async (questId: string) => (await api('GET', '/desk')).body.items.find((one: any) => one.questId === questId);

before(() => {
  clis = makeFakeClis(['claude']);
});
beforeEach(async () => {
  core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' }, assetLookMs: 200 });
  folder = core.makeFolder('castle');
  projectId = (await api('POST', '/projects', { folderPath: folder })).body.id;
  artist = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
  const added = await api('POST', `/projects/${projectId}/services`, { way: 'by_hand', name: '小翠', role: '3D 模型', tool: 'Tripo Studio', plan: 'paid', outFolder: 'Assets/Models' });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  serviceId = added.body.id;
});
afterEach(() => core.stop());

test('added without a tool or terms; one quest from the draft to the files in the project', async () => {
  const service = (await api('GET', `/services/${serviceId}`)).body;
  assert.deepEqual([service.way, service.tool, service.plan, service.fault, service.status, service.serverId], ['by_hand', 'Tripo Studio', 'paid', null, null, '']);
  assert.equal((await api('POST', `/services/${serviceId}/calls`, { text: 'x', pictures: [] })).body.code, 'service_by_hand');
  assert.equal((await api('POST', `/projects/${projectId}/services`, { way: 'desktop', name: 'x', role: 'x' })).body.code, 'service_way_unknown');

  const id = await give();
  const [draft] = (await api('GET', '/asset-orders/waiting')).body.items;
  assert.deepEqual([draft.questId, draft.title, draft.text, draft.state, draft.outFolder, draft.kind], [id, '主角模型', '三頭身', 'draft', 'Assets/Models', 'model']);
  assert.equal(await status(), 'toStart');
  assert.equal((await api('POST', `/asset-orders/${draft.id}/drop`)).body.code, 'asset_order_has_quest');
  mkdirSync(path.join(folder, 'ref'));
  writeFileSync(path.join(folder, 'ref/front.png'), pngBytes(80, 80));
  const changed = await api('PATCH', `/asset-orders/${draft.id}`, { spec: { format: 'GLB', triangles: 5000, rig: true }, doneWhen: '轉一圈沒有破面', pictures: ['ref/front.png'] });
  assert.deepEqual([changed.body.spec, changed.body.pictures[0].problem], [{ format: 'GLB', triangles: 5000, rig: true, textures: false, lowPoly: false, other: '' }, null]);
  assert.equal((await api('PATCH', `/asset-orders/${draft.id}`, { outFolder: '../out' })).body.code, 'folder_outside');

  const turnedIn = await made(id);
  assert.equal(turnedIn.state, 'handed_in', JSON.stringify(turnedIn));
  assert.equal(await status(), 'handedIn');
  assert.ok(existsSync(path.join(path.dirname(turnedIn.inbox.folder), '參考', 'front.png')), 'the reference picture is beside the folder');
  assert.equal((await api('GET', `/quests/${id}/asset-order`)).body.order.id, turnedIn.id);
  const waiting = await item(id);
  assert.equal(waiting.kind, 'turned-in');
  // The desk's own accept does not know the files, the cost or the rights.
  assert.equal((await api('POST', `/desk/${waiting.id}/accept`)).body.code, 'asset_order_review');
  assert.equal((await api('DELETE', `/services/${serviceId}`)).body.code, 'service_has_hand_in');

  const good = { files: picks(turnedIn), folder: 'Assets/Models', cost: { amount: 45, unit: '點' }, facts: { tool: 'Tripo Studio', license: 'terms', termsUrl: 'https://example.test/terms', byAi: 'yes', plan: 'paid' } };
  for (const [bad, code] of [[{ cost: { amount: -1, unit: '點' } }, 'cost_amount_invalid'], [{ facts: { license: 'terms' } }, 'terms_url_required'], [{ to: 'mem_none' }, undefined], [{ files: [] }, undefined], [{ keep_findings: [{ number: 1 }] }, 'invalid_findings']] as const) {
    const refused = await api('POST', `/asset-orders/${turnedIn.id}/accept`, { ...good, ...bad });
    assert.ok(refused.status >= 400, JSON.stringify(bad));
    if (code) assert.equal(refused.body.code, code);
  }
  assert.equal(existsSync(path.join(folder, 'Assets/Models/hero.glb')), false, 'nothing was moved');

  const accepted = await api('POST', `/asset-orders/${turnedIn.id}/accept`, good);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual([accepted.body.state, accepted.body.placed.sort(), accepted.body.cost], ['accepted', ['Assets/Models/hero.glb', 'Assets/Models/hero.png'], { ...accepted.body.cost, amount: 45, unit: '點', source: 'typed' }]);
  assert.deepEqual(readFileSync(path.join(folder, 'Assets/Models/hero.glb')), glb());
  const done = await quest(id);
  assert.notEqual(done.acceptedAt, null);
  assert.equal(done.costs[0].amount, 45);
  assert.deepEqual(done.trail.map((stamp: any) => stamp.kind), ['assigned', 'started', 'turned-in', 'accepted']);
  assert.deepEqual(done.trail.at(-1).files.sort(), ['Assets/Models/hero.glb', 'Assets/Models/hero.png']);
  assert.equal(done.pictures.length, 1);

  const [origin] = (await api('GET', `/projects/${projectId}/asset-origins?file=${encodeURIComponent('Assets/Models/hero.glb')}`)).body.items;
  assert.deepEqual([origin.tool, origin.license, origin.plan, origin.received, origin.questId, origin.pictures], ['Tripo Studio', 'terms', 'paid', 'folder', id, [{ name: 'ref/front.png', license: 'unknown', licenseNote: '', author: '', url: '' }]]);
  assert.equal((await api('PATCH', `/asset-origins/${origin.id}`, { license: 'cc0' })).body.license, 'cc0');
  assert.equal((await api('GET', `/quests/${id}/asset-origins`)).body.items.length, 1);
  assert.deepEqual((await api('GET', `/services/${serviceId}/asset-defaults`)).body, { facts: { tool: 'Tripo Studio', modelVersion: '', plan: 'paid', license: 'cc0', licenseNote: '', termsUrl: 'https://example.test/terms', byAi: 'yes' }, unit: '點' });
  assert.equal(await status(), null);

  // Exported again afterwards: said on the order, and nothing else happens.
  writeFileSync(path.join(turnedIn.inbox.folder, 'hero.glb'), glb(9));
  assert.deepEqual((await order(turnedIn.id)).changedSince, ['hero.glb']);
  assert.deepEqual(readFileSync(path.join(folder, 'Assets/Models/hero.glb')), glb());
});

test('no picture: asked for one; sent back: a new draft from this one, with the reason, and the cost is kept', async () => {
  const id = await give();
  const waiting = await made(id, { 'hero.glb': glb() });
  assert.deepEqual([waiting.state, waiting.inbox.phase, await status()], ['making', 'needs_picture', 'needPicture']);
  assert.equal((await quest(id)).holder.id, serviceId);
  assert.equal((await api('GET', '/asset-orders/waiting')).body.items[0].id, waiting.id);
  const added = await call(core, `/asset-orders/${waiting.id}/picture`, { method: 'POST', rawBody: pngBytes(80, 80), headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const proof = added.body.inbox.files.find((file: any) => file.proof);
  if (proof) assert.equal((await fetch(`${core.core.baseUrl}/asset-orders/${waiting.id}/files/${proof.id}`, { headers: { Authorization: `Bearer ${core.token}` } })).headers.get('content-type'), 'image/png');
  const turnedIn = await until(() => order(waiting.id), (one: any) => one.state === 'handed_in', 'turned in');

  assert.equal((await api('POST', `/asset-orders/${turnedIn.id}/send-back`, { text: '' })).body.code, 'empty_message');
  // 記住, as on the desk: what is asked is checked before anything is sent back.
  for (const [input, code] of [[{ remember: 'result' }, 'invalid_kind'], [{ blame: ['les_none'] }, 'invalid_blame']] as const) assert.equal((await api('POST', `/asset-orders/${turnedIn.id}/send-back`, { text: '太高面了', cost: 'none', ...input })).body.code, code);
  assert.deepEqual([(await order(turnedIn.id)).state, (await order(turnedIn.id)).cost], ['handed_in', null]);
  const back = await api('POST', `/asset-orders/${turnedIn.id}/send-back`, { text: '太高面了', cost: 'none', remember: 'rule' });
  assert.deepEqual([back.status, back.body.state, back.body.cost.amount, back.body.lessonRefused], [200, 'returned', 0, null]);
  const lesson = (await api('GET', `/lessons/${back.body.keptLesson}`)).body;
  assert.deepEqual([lesson.kind, lesson.claim], ['rule', '太高面了']);
  assert.equal((await quest(id)).holder.id, serviceId);
  const [next, before] = await orders();
  assert.deepEqual([next.state, next.sentBackNote, next.text, before.id], ['draft', '太高面了', '三頭身', turnedIn.id]);
  assert.equal((await api('PATCH', `/asset-orders/${before.id}/cost`, { cost: { amount: 12.5, unit: '$' } })).body.cost.unit, 'USD');
});

test('not yet: back in its hands and watched on; the quest taken away: the order ends', async () => {
  const id = await give();
  const turnedIn = await made(id);
  const waited = await api('POST', `/asset-orders/${turnedIn.id}/not-yet`);
  assert.deepEqual([waited.status, waited.body.state, waited.body.inbox.phase], [200, 'making', 'collecting']);
  assert.equal((await quest(id)).holder.id, serviceId);
  assert.equal(await item(id), undefined);
  assert.equal((await api('POST', `/asset-orders/${turnedIn.id}/that-is-all`)).body.state, 'handed_in');
  // Sent back on the desk, the order goes with it, and what it cost is not known.
  assert.equal((await api('POST', `/desk/${(await item(id)).id}/send-back`, { text: '再一次' })).status, 200);
  const before = await order(turnedIn.id);
  assert.deepEqual([before.state, before.cost.source, before.cost.amount], ['returned', 'unknown', null]);

  const [draft] = await orders();
  assert.equal(draft.sentBackNote, '再一次');
  await api('POST', `/asset-orders/${draft.id}/start`);
  assert.equal(await status(), 'putFiles');
  assert.equal((await api('POST', `/quests/${id}/move`, { memberId: artist })).status, 200);
  assert.deepEqual((await orders()).map((one: any) => one.state), ['returned']);
  assert.equal(await status(), null);
});

test('the user drops the quest (不做了): its order ends with it, whatever it had come to', async () => {
  for (const come of ['draft', 'making', 'handed_in']) {
    const id = await give();
    if (come === 'handed_in') await made(id);
    const [before] = (await orders()).filter((one: any) => one.questId === id);
    if (come === 'making') await api('POST', `/asset-orders/${before.id}/start`);
    const open = (await orders()).find((one: any) => one.questId === id);
    assert.equal(open.state, come);
    assert.equal((await api('POST', `/quests/${id}/drop`, {})).status, 200);
    assert.deepEqual((await orders()).filter((one: any) => one.questId === id), [], come);
    assert.equal(await item(id), undefined);
    assert.equal((await api('POST', `/asset-orders/${open.id}/accept`, { files: [] })).body.code, 'service_call_not_handed_in');
  }
  assert.equal(await status(), null);
});

test('written by the user without a quest, or by a member; starting it makes the quest; a draft without one can go', async () => {
  const id = await give();
  const draft = (await orders())[0];
  const written = await api('POST', `/services/${serviceId}/asset-orders`, { title: '道具', text: '木箱', kind: 'picture' });
  assert.deepEqual([written.status, written.body.questId], [201, null]);
  // Without a quest: starting it makes one.
  const started = await api('POST', `/asset-orders/${written.body.id}/start`);
  assert.equal((await quest(started.body.questId)).title, '道具');
  assert.equal((await api('POST', `/asset-orders/${written.body.id}/start`)).body.code, 'asset_order_started');
  const free = (await api('POST', `/services/${serviceId}/asset-orders`, { title: 'x', text: '' })).body.id;
  assert.equal((await api('POST', `/asset-orders/${free}/drop`)).status, 204);
  // A member's draft goes to the same place.
  const tool = await api('POST', `/members/${artist}/tools/draft_service_call`, { service: '小翠', text: '守衛', pictures: [] });
  assert.equal(tool.status, 200, JSON.stringify(tool.body));
  const byMember = (await orders()).find((one: any) => one.writtenByName === '美術');
  assert.equal(byMember?.text, '守衛', JSON.stringify(tool.body));
  assert.equal(draft.questId, id);
});

test('LUDYN closed while it was made: it goes on; given on when accepted; git never hears of the inbox', async () => {
  execFileSync('git', ['init', '-q'], { cwd: folder });
  const other = (await api('POST', `/projects/${projectId}/services`, { way: 'by_hand', name: '小明', role: '音效' })).body.id;
  const exclude = () => readFileSync(path.join(folder, '.git/info/exclude'), 'utf8');
  assert.doesNotMatch(exclude(), /ludyn/i);
  const id = await give();
  const draft = (await orders())[0];
  const started = (await api('POST', `/asset-orders/${draft.id}/start`)).body;
  await core.restart();
  await put(started, { 'hero.png': pngBytes(80, 80) });
  const turnedIn = (await api('POST', `/asset-orders/${draft.id}/that-is-all`)).body;
  assert.equal(turnedIn.state, 'handed_in');
  await core.restart();
  const accepted = await api('POST', `/asset-orders/${draft.id}/accept`, { files: picks(await order(draft.id)), cost: 'unknown', facts: {}, to: artist });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal((await quest(id)).holder.id, artist);
  assert.deepEqual((await quest(id)).trail.at(-1).files, ['Assets/Models/hero.png']);
  assert.equal((await api('DELETE', `/services/${other}`)).status, 204);
  assert.equal((await api('DELETE', `/services/${serviceId}`)).status, 204);
  assert.doesNotMatch(exclude(), /ludyn/i);
  assert.deepEqual(readdirSync(folder).filter((name) => /ludyn/i.test(name)), [], 'and nothing of LUDYN is in the project');
  assert.equal((await api('GET', `/projects/${projectId}/asset-origins`)).body.items.length, 1, 'where the files came from outlives the service member');
});

test('started from a scrap on the workbench: the quest is in its hands with a draft at once; it has no drawer', async () => {
  await api('POST', `/projects/${projectId}/piles`, { name: '道具' });
  const board = (await api('GET', `/projects/${projectId}/bench`)).body;
  const scrap = (await api('POST', `/projects/${projectId}/scraps`, { body: '木箱，可以打破', pileId: board.piles[0].id })).body;
  const launch = { scrapIds: [scrap.id], serviceId, title: '木箱模型', text: '可以打破' };
  assert.equal((await api('POST', `/projects/${projectId}/launches`, { ...launch, toDrawer: true })).body.code, 'service_no_drawer');
  assert.equal((await api('POST', `/projects/${projectId}/launches`, { ...launch, serviceId: 'svc_none' })).body.code, 'invalid_member');
  const launched = await api('POST', `/projects/${projectId}/launches`, launch);
  assert.equal(launched.status, 201, JSON.stringify(launched.body));
  assert.equal((await quest(launched.body.questId)).holder.id, serviceId);
  assert.equal(await status(), 'toStart', 'the draft is there without anyone opening its page');
  const [stamp] = (await api('GET', `/scraps/${scrap.id}`)).body.stamps;
  assert.deepEqual([stamp.memberName, stamp.holderName, stamp.state], ['小翠', '小翠', 'working']);
});
