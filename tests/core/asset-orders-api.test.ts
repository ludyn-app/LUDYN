import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, before, beforeEach, test } from 'node:test';
import { memoryVault } from '../fixtures/memory-vault.ts';
import { startFakeTripo, type FakeTripo } from '../fixtures/fake-tripo.mjs';
import { makePicture, pngBytes } from '../fixtures/picture.mjs';
import { call, makeFakeClis, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// A service member LUDYN calls through Tripo's API, through the whole core, against a stand-in on 127.0.0.1: the key
// and limits, one press per job, the same review as work made by hand, and what it cost.

const KEY = 'tsk_whole-core-8b1f4c22a9';
const glb = (): Buffer => {
  const bytes = Buffer.alloc(64, 1);
  bytes.write('glTF', 0, 'latin1');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(64, 8);
  return bytes;
};

let clis: FakeClis;
let core: TestCore;
let fake: FakeTripo;
let secrets: Map<string, string>;
let projectId: string;
let folder: string;
let serviceId: string;

const api = (method: string, route: string, body?: unknown) => call(core, route, { method, body });
const order = async (id: string) => (await api('GET', `/asset-orders/${id}`)).body;
const orders = async () => (await api('GET', `/services/${serviceId}/asset-orders`)).body.items;
const status = async () => (await api('GET', `/services/${serviceId}`)).body.status;
const quest = async (id: string) => (await api('GET', `/quests/${id}`)).body;
const draftOf = async (questId: string) => (await orders()).find((one: any) => one.questId === questId && one.state === 'draft');
const give = async (title = '木箱') => (await api('POST', `/services/${serviceId}/quests`, { title, text: '低模的木箱' })).body.id as string;
const cdn = (name: string) => `${fake.base}/cdn/${name}?sig=SIGNED`;
const works = () => ({ status: 'success', progress: 100, output: { model_url: cdn('model.glb'), rendered_image_url: cdn('preview.png') }, cost_amount: '0.25', currency: 'USD', files_expired: false, files_expire_at: '2026-12-28T00:00:00Z' });
const ready = async () => {
  await api('PUT', `/services/${serviceId}/key`, { key: KEY });
  await api('PUT', `/services/${serviceId}/limits`, { each: 1, month: 10 });
};

before(() => {
  clis = makeFakeClis(['claude']);
});
beforeEach(async () => {
  fake = await startFakeTripo(KEY);
  fake.files.set('model.glb', glb());
  fake.files.set('preview.png', pngBytes(80, 80));
  fake.steps = [{ status: 'running', progress: 30 }, works()];
  secrets = new Map();
  const ownToolsVault = memoryVault(secrets);
  core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' }, assetLookMs: 200, ownToolsVault, tripoTestBase: fake.base, tripoLookMs: 20 });
  folder = core.makeFolder('castle');
  projectId = (await api('POST', '/projects', { folderPath: folder })).body.id;
  const wanted = { way: 'api', name: '小三', role: '3D 模型', plan: 'paid', outFolder: 'Assets/Models' };
  assert.equal((await api('POST', `/projects/${projectId}/services`, wanted)).body.code, 'terms_not_agreed');
  const added = await api('POST', `/projects/${projectId}/services`, { ...wanted, termsAgreed: true });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  serviceId = added.body.id;
});
afterEach(async () => {
  await core.stop();
  await fake.close();
});

test('key, limits and estimate first; one press; the files come by themselves; the cost is what Tripo said', async () => {
  const id = await give();
  const draft = await draftOf(id);
  assert.deepEqual([draft.spec.textures, draft.api.estimate.amount, draft.api.estimate.over.why, draft.api.problem, await status()], [true, 0.2, 'spend_limit_unset', null, 'ready']);
  assert.equal((await api('GET', '/asset-orders/waiting')).body.items[0].id, draft.id);

  const send = (seen: number) => api('POST', `/asset-orders/${draft.id}/send`, { seen });
  assert.equal((await send(0.2)).body.code, 'tripo_no_key');
  assert.equal((await api('PUT', `/services/${serviceId}/key`, { key: 'a b' })).body.code, 'tripo_key_invalid');
  const account = (await api('PUT', `/services/${serviceId}/key`, { key: ` ${KEY}\n` })).body;
  assert.deepEqual([account.lastFour, account.kept, account.limits], [KEY.slice(-4), true, null]);
  assert.equal((await api('POST', `/services/${serviceId}/balance`)).body.amount, 12.5);
  assert.equal((await send(0.2)).body.code, 'spend_limit_unset');
  assert.equal((await api('PUT', `/services/${serviceId}/limits`, { each: 1 })).body.code, 'spend_limits_required');
  assert.deepEqual((await api('PUT', `/services/${serviceId}/limits`, { each: 0.1, month: null })).body.limits, { unit: 'USD', each: 0.1, month: null });
  assert.equal((await send(0.2)).body.code, 'spend_limit_each');
  await api('PUT', `/services/${serviceId}/limits`, { each: 1, month: 10 });
  assert.equal((await send(0.1)).body.code, 'tripo_estimate_changed');
  assert.equal((await api('POST', `/asset-orders/${draft.id}/start`)).body.code, 'service_not_by_hand');
  assert.equal(fake.orders().length, 0, 'nothing was sent so far');
  assert.equal((await order(draft.id)).state, 'draft');

  const sent = await send(0.2);
  assert.deepEqual([sent.status, sent.body.state, sent.body.cost.source], [202, 'making', 'estimated'], JSON.stringify(sent.body));
  assert.ok((await send(0.2)).status >= 400, 'pressed twice');
  const back = await until(() => order(draft.id), (one: any) => one.state === 'handed_in', 'handed in by itself');
  assert.equal(fake.orders().length, 1);
  assert.deepEqual(fake.orders()[0]!.body!.prompt, '低模的木箱');
  assert.deepEqual(back.inbox.files.map((file: any) => [file.name, file.proof, file.checked, file.picture]), [['木箱.glb', false, true, false], ['preview', true, false, true]]);
  assert.deepEqual([back.cost.source, back.cost.amount, back.cost.over, back.api.job.state, await status()], ['reported', 0.25, true, 'done', 'handedIn']);
  assert.equal(existsSync(path.join(folder, '_inbox')) || readdirSync(folder).length > 0, false, 'nothing is in the project before it is accepted');
  for (const action of ['that-is-all', 'not-yet', 'allow-more']) assert.ok((await api('POST', `/asset-orders/${draft.id}/${action}`)).status === 409 || action === 'allow-more');

  // The window draws the model itself; only a model is given that way.
  const bytesOf = (fileId: string) => fetch(`http://127.0.0.1:${core.core.port}/asset-orders/${draft.id}/models/${fileId}`, { headers: { Authorization: `Bearer ${core.token}` } });
  const drawn = await bytesOf(back.inbox.files[0].id);
  assert.deepEqual([drawn.status, Buffer.from(await drawn.arrayBuffer())], [200, glb()]);
  assert.equal((await bytesOf(back.inbox.files[1].id)).status, 404);

  const defaults = (await api('GET', `/services/${serviceId}/asset-defaults`)).body.facts;
  assert.deepEqual([defaults.tool, defaults.modelVersion, defaults.plan, defaults.license, defaults.byAi], ['Tripo', 'v3.1-20260211', 'paid', 'terms', 'yes']);
  const picks = back.inbox.files.filter((file: any) => !file.proof).map(({ id: file, sha256 }: any) => ({ id: file, sha256 }));
  const accepted = await api('POST', `/asset-orders/${draft.id}/accept`, { files: picks, facts: defaults, cost: { amount: 99, unit: 'USD' } });
  assert.deepEqual([accepted.status, accepted.body.placed, accepted.body.cost.amount], [200, ['Assets/Models/木箱.glb'], 0.25], JSON.stringify(accepted.body));
  assert.deepEqual(readFileSync(path.join(folder, 'Assets/Models/木箱.glb')), glb());
  assert.deepEqual(readdirSync(folder), ['Assets'], 'no folder of LUDYN is left in the project');
  assert.notEqual((await quest(id)).acceptedAt, null);
  const [origin] = (await api('GET', `/quests/${id}/asset-origins`)).body.items;
  assert.deepEqual([origin.received, origin.jobId, origin.tool, origin.termsUrl], ['service', 'task-0001', 'Tripo', 'https://developers.tripo3d.ai/en/terms']);
  assert.equal((await api('PATCH', `/asset-orders/${draft.id}/cost`, { cost: 'none' })).body.code, 'asset_cost_reported');
  assert.equal((await api('GET', `/services/${serviceId}/account`)).body.month.amount, 0.25);

  // Removed: the key goes with it, and it was never anywhere but in the vault.
  assert.equal(secrets.size, 1);
  assert.equal((await api('DELETE', `/services/${serviceId}`)).status, 204);
  assert.equal(secrets.size, 0);
  await core.core.close();
  for (const file of files(core.dataDir).concat(files(folder))) for (const secret of [KEY, 'SIGNED']) assert.ok(!readFileSync(file).includes(secret), `${secret} in ${file}`);
  await core.reopen();
});

test('from a picture: only that goes; what Tripo cannot take is said on the draft', async () => {
  await ready();
  makePicture(path.join(folder, 'ref'), 'front.png', 96, 96);
  makePicture(path.join(folder, 'ref'), 'side.png', 96, 96);
  const draft = await draftOf(await give());
  const change = async (input: Record<string, unknown>) => (await api('PATCH', `/asset-orders/${draft.id}`, input)).body.api;
  assert.equal((await change({ kind: 'sound' })).problem, 'tripo_model_only');
  assert.equal((await change({ kind: 'model', pictures: ['ref/front.png', 'ref/side.png'] })).problem, 'tripo_one_picture');
  assert.equal((await change({ pictures: [], spec: { lowPoly: true, textures: true, triangles: 100 } })).problem, 'tripo_faces');
  const estimate = (await change({ pictures: ['ref/front.png'], spec: { lowPoly: true, textures: true, triangles: 4000 } })).estimate;
  assert.equal(estimate.amount, 0.4);
  await api('POST', `/asset-orders/${draft.id}/send`, { seen: 0.4 });
  await until(() => order(draft.id), (one: any) => one.state === 'handed_in', 'handed in');
  const [sent] = fake.orders();
  assert.deepEqual([sent!.path, sent!.body!.prompt, sent!.body!.smart_low_poly, sent!.body!.face_limit], ['/generation/image-to-model', undefined, true, 4000]);

  // Sent back: the cost stays, and the next draft waits for its own press.
  const back = await api('POST', `/asset-orders/${draft.id}/send-back`, { text: '蓋子要打得開' });
  assert.deepEqual([back.body.state, back.body.cost.source], ['returned', 'reported']);
  const [next] = await orders();
  assert.deepEqual([next.state, next.sentBackNote, next.spec.lowPoly], ['draft', '蓋子要打得開', true]);
  assert.equal(fake.orders().length, 1);
});

test('failed: nothing charged, and the user decides; in doubt: found among the charges', async () => {
  await ready();
  fake.next.set('/generation/text-to-model', [{ status: 403, body: { code: 2010 } }, 'drop', 'drop']);
  const draft = await draftOf(await give());
  await api('POST', `/asset-orders/${draft.id}/send`, { seen: 0.2 });
  const failed = await until(() => order(draft.id), (one: any) => one.api.job?.state === 'failed', 'failed');
  assert.deepEqual([failed.state, failed.api.job.why, failed.cost, await status()], ['making', 'balance', null, 'needsLook']);
  assert.ok((await api('GET', '/asset-orders/waiting')).body.items.some((one: any) => one.id === draft.id));
  const next = (await api('POST', `/asset-orders/${draft.id}/again`)).body;
  assert.deepEqual([next.state, next.text, next.questId, next.id === draft.id], ['draft', '低模的木箱', draft.questId, false]);
  assert.equal(fake.orders().length, 1, 'not sent by itself');

  await api('POST', `/asset-orders/${next.id}/send`, { seen: 0.2 });
  await until(() => order(next.id), (one: any) => one.api.job.state === 'unsure', 'in doubt');
  assert.equal((await order(next.id)).cost.source, 'estimated', 'the estimate stays');
  assert.equal((await api('POST', `/asset-orders/${next.id}/again`)).body.code, 'asset_order_not_failed');
  fake.usage = [{ task_id: 'task-found', type: 'text_to_model', cost_amount: '0.20', currency: 'USD', created_at: new Date().toISOString() }];
  const [charge] = (await api('POST', `/asset-orders/${next.id}/charges`)).body.items;
  assert.deepEqual([charge.taskId, charge.cost.amount], ['task-found', 0.2]);
  assert.equal((await api('POST', `/asset-orders/${next.id}/arrived`, { taskId: 'x' })).body.code, 'tripo_task_id');
  await api('POST', `/asset-orders/${next.id}/arrived`, { taskId: charge.taskId });
  await until(() => order(next.id), (one: any) => one.state === 'handed_in', 'followed and handed in');
  assert.equal(fake.orders().length, 2);
});

test('its quest taken away while Tripo works: what was paid for comes to the desk as a quest of its own; LUDYN closed meanwhile', async () => {
  await ready();
  fake.steps = [{ status: 'running', progress: 10 }];
  const id = await give();
  const draft = await draftOf(id);
  await api('POST', `/asset-orders/${draft.id}/send`, { seen: 0.2 });
  await until(() => order(draft.id), (one: any) => one.api.job.state === 'waiting' && one.api.job.progress === 10, 'under way');
  assert.equal(await status(), 'working');
  assert.equal((await api('DELETE', `/services/${serviceId}`)).body.code, 'service_working');
  assert.equal((await api('POST', `/quests/${id}/accept`)).status < 500, true);
  const artist = (await api('POST', `/projects/${projectId}/services`, { way: 'by_hand', name: '小翠', role: '3D 模型', outFolder: 'Assets' })).body.id;
  const moved = await api('POST', `/quests/${id}/move`, { serviceId: artist });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.deepEqual([(await order(draft.id)).state, (await order(draft.id)).questId], ['making', null]);

  await core.core.close();
  fake.steps = [works()];
  await core.reopen();
  const back = await until(() => order(draft.id), (one: any) => one.state === 'handed_in', 'came after opening again');
  assert.equal(fake.orders().length, 1, 'never sent again');
  assert.notEqual(back.questId, id);
  const own = await quest(back.questId);
  assert.deepEqual([own.title, own.holder.kind], ['木箱', 'boss']);
  assert.equal((await quest(id)).holder.id, artist);
});

test('the user drops the quest (不做了) while Tripo works: what was paid for still comes, as a quest of its own', async () => {
  await ready();
  fake.steps = [{ status: 'running', progress: 10 }];
  const id = await give();
  const draft = await draftOf(id);
  await api('POST', `/asset-orders/${draft.id}/send`, { seen: 0.2 });
  await until(() => order(draft.id), (one: any) => one.api.job.state === 'waiting' && one.api.job.progress === 10, 'under way');
  assert.equal((await api('POST', `/quests/${id}/drop`, {})).status, 200);
  fake.steps = [works()];
  const came = await until(() => order(draft.id), (one: any) => one.state === 'handed_in', 'came');
  assert.equal(fake.orders().length, 1);
  assert.notEqual(came.questId, id);
  assert.equal((await quest(came.questId)).holder.kind, 'boss');
  assert.notEqual((await quest(id)).droppedAt, null);
});

test('its project removed: the key goes too', async () => {
  await ready();
  assert.equal(secrets.size, 1);
  assert.ok((await api('DELETE', `/projects/${projectId}`)).status < 300);
  await until(async () => secrets.size, (size) => size === 0, 'the key was removed');
});

function files(at: string): string[] {
  return readdirSync(at).flatMap((name) => {
    const file = path.join(at, name);
    return statSync(file).isDirectory() ? files(file) : [file];
  });
}
