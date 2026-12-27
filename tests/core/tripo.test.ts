import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { memoryVault } from '../fixtures/memory-vault.ts';
import { tripoKeyName, vaultNameOk } from '../../src/shared/vault-names.ts';
import { Costs } from '../../src/core/service/costs.ts';
import { TripoJobs, type TripoJobState } from '../../src/core/service/tripo-jobs.ts';
import { estimateTripo } from '../../src/core/service/tripo-prices.ts';
import { Tripo, TRIPO_BASE, type TripoOrder } from '../../src/core/service/tripo.ts';
import { startFakeTripo, type FakeTripo } from '../fixtures/fake-tripo.mjs';
import { pngBytes } from '../fixtures/picture.mjs';
import { until } from './helpers.ts';

// Orders to Tripo against a stand-in on 127.0.0.1 (points 7, 8 and 9 of 11 A). The real Tripo is never reached here.

const KEY = 'tsk_test-51c9a7e0b3d2';
const ORDER: TripoOrder = { prompt: '低模的木箱', picture: null, texture: true, lowPoly: true, faces: 4000 };
const PICTURE: TripoOrder = { ...ORDER, picture: { name: 'ref.png', type: 'image/png' } };
const glb = () => {
  const bytes = Buffer.alloc(64);
  bytes.write('glTF', 0, 'latin1');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(64, 8);
  return bytes;
};

describe('orders to Tripo', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let fake: FakeTripo;
  let costs: Costs;
  let jobs: TripoJobs;
  let secrets: Map<string, string>;
  let canKeep: boolean;
  let arrived: Array<{ workId: string; model: string; preview: string | null; bytes: Buffer; names: string[] }>;
  const all: TripoJobs[] = [];

  const vault = () => memoryVault(secrets, () => canKeep);
  const start = () => {
    const made = new TripoJobs({ db, costs, vault: vault(), folderOf: (workId) => path.join(dir, 'holding', workId), changed: () => {}, arrived: (workId, files) => void arrived.push({ workId, ...files, bytes: readFileSync(path.join(dir, 'holding', workId, files.model)), names: readdirSync(path.join(dir, 'holding', workId)) }), testBase: fake.base, lookMs: 10 });
    all.push(made);
    return made;
  };
  /** One press: what orders.ts does with its own steps in between. */
  const send = async (one: { workId: string; serviceId: string; questId: string }, order: TripoOrder, picture: Buffer | null, seen: number) => (await jobs.prepare(one.serviceId, order, picture, seen))(one);
  const work = (workId: string) => ({ workId, serviceId: 'svc_a', questId: 'qst_a' });
  const reaches = (workId: string, state: TripoJobState) => until(async () => jobs.get(workId), (job) => job.state === state, `${workId} ${state}`);
  const cdn = (name: string) => `${fake.base}/cdn/${name}?sig=SIGNED`;
  const success = (more: Record<string, unknown> = {}) => ({ status: 'success', progress: 100, output: { model_url: cdn('model.glb'), rendered_image_url: cdn('preview.png') }, credits_consumed: 45, cost_amount: '0.45', currency: 'USD', files_expired: false, files_expire_at: '2026-12-28T00:00:00Z', ...more });

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-tripo-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const t = '2026-12-19T00:00:00.000Z';
    db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'a', 'a', 'a', ?, ?)").run(t, t);
    db.prepare("INSERT INTO quests (id, project_id, title, origin, created_at, held_since) VALUES ('qst_a', 'prj_a', 'q', 'assigned', ?, ?)").run(t, t);
    db.prepare("INSERT INTO service_members (id, project_id, name, role, server_id, call_tool, cost_mode, terms_agreed_at, out_folder, position, created_at) VALUES ('svc_a', 'prj_a', 'Tri', '3D', '', '', 'service', ?, 'assets', 0, ?)").run(t, t);
    fake = await startFakeTripo(KEY);
    fake.files.set('model.glb', glb());
    fake.files.set('preview.png', pngBytes(64, 64));
    secrets = new Map();
    canKeep = true;
    arrived = [];
    costs = new Costs(db);
    costs.setLimits('svc_a', { unit: 'USD', each: 1, month: 10 });
    jobs = start();
    await jobs.setKey('svc_a', ` ${KEY}\n`);
  });
  afterEach(async () => {
    for (const one of all.splice(0)) await one.dispose();
    await fake.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('from a picture: estimate, upload, one job, the files and the real cost; the key is nowhere else', async () => {
    fake.steps = [{ status: 'queued', progress: 0 }, { status: 'running', progress: 40 }, { status: 'unknown' }, success()];
    const estimate = jobs.estimate('svc_a', PICTURE);
    assert.deepEqual([estimate.amount, estimate.unit, estimate.over], [0.4, 'USD', null]);
    const job = await send(work('w1'), PICTURE, pngBytes(64, 64), 0.4);
    assert.equal(job.state, 'preparing');
    assert.deepEqual(costs.ofWork('w1'), { source: 'estimated', unit: 'USD', amount: 0.4, count: 1, over: false });
    await reaches('w1', 'done');
    assert.deepEqual(arrived, [{ workId: 'w1', model: 'model.glb', preview: 'preview', bytes: glb(), names: ['model.glb', 'preview'] }]);
    assert.equal(existsSync(path.join(dir, 'holding', 'w1')), false, 'taken over: nothing is left behind');
    assert.deepEqual(costs.ofWork('w1'), { source: 'reported', unit: 'USD', amount: 0.45, count: 1, over: true });
    assert.equal(jobs.get('w1').expiresAt, '2026-12-28T00:00:00Z');

    assert.equal(fake.orders().length, 1);
    const { body, path: at } = fake.orders()[0]!;
    assert.equal(at, '/generation/image-to-model');
    assert.deepEqual(body, { input: 'file_1', model: 'v3.1-20260211', texture: true, pbr: true, texture_quality: 'standard', geometry_quality: 'standard', quad: false, generate_parts: false, smart_low_poly: true, face_limit: 4000 });
    // The key goes with the API's own requests only, never with the download.
    assert.ok(fake.requests.every((one) => (one.key === `Bearer ${KEY}`) === !one.path.startsWith('/cdn/')));
    assert.ok(fake.requests.filter((one) => one.path.startsWith('/cdn/')).every((one) => one.key === null));

    // Pressed twice, or again later: not a second job.
    await assert.rejects(send(work('w1'), PICTURE, pngBytes(64, 64), 0.4), { code: 'tripo_already_sent' });
    await jobs.dispose();
    const everything = readEverything(dir);
    for (const secret of [KEY, 'SIGNED', '低模的木箱']) assert.ok(!everything.includes(Buffer.from(secret)), secret);
  });

  test('Tripo says only its points: the month still counts the dollars that were put down', async () => {
    fake.steps = [success({ cost_amount: undefined, currency: undefined })];
    const before = costs.spentThisMonth('svc_a', 'USD').amount;
    await send(work('w1'), PICTURE, pngBytes(64, 64), 0.4);
    await reaches('w1', 'done');
    assert.deepEqual(costs.ofWork('w1'), { source: 'estimated', unit: 'USD', amount: 0.4, count: 1, over: false, also: { unit: 'credits', amount: 45 } });
    assert.equal(costs.spentThisMonth('svc_a', 'USD').amount, before + 0.4);
  });

  test('two presses at once make one job, and the limits hold for two orders at once', async () => {
    fake.steps = [{ status: 'queued' }];
    const twice = await Promise.allSettled([send(work('w1'), ORDER, null, 0.3), send(work('w1'), ORDER, null, 0.3)]);
    assert.deepEqual(twice.map((one) => one.status).sort(), ['fulfilled', 'rejected']);
    costs.setLimits('svc_a', { unit: 'USD', each: 1, month: 0.6 });
    const two = await Promise.allSettled([send(work('w2'), ORDER, null, 0.3), send(work('w3'), ORDER, null, 0.3)]);
    assert.deepEqual(two.map((one) => one.status), ['fulfilled', 'rejected']);
    await reaches('w1', 'waiting');
    await reaches('w2', 'waiting');
    assert.equal(fake.orders().length, 2);
    assert.throws(() => jobs.get('w3'), { code: 'tripo_job_not_found' });
    await assert.rejects(send(work('w4'), { ...ORDER, texture: false }, null, 0.3), { code: 'tripo_estimate_changed' });
  });

  test('a clear no: nothing is charged, and why is said', async () => {
    for (const [index, [status, body, why]] of (
      [
        [403, { code: 2010, message: 'Insufficient balance' }, 'balance'],
        [429, { code: 2000 }, 'busy'],
        [429, { code: 1007 }, 'busy'],
        [400, { code: 2008 }, 'content'],
        [400, { code: 2015 }, 'request'],
        [401, { code: 2 }, 'key'],
      ] as const
    ).entries()) {
      fake.next.set('/generation/text-to-model', [{ status, body }]);
      await send(work(`w${index}`), ORDER, null, 0.3);
      assert.equal((await reaches(`w${index}`, 'failed')).why, why);
      assert.equal(costs.ofWork(`w${index}`), null);
    }
    assert.equal(fake.orders().length, 6, 'each sent once, also when busy');

    fake.steps = [{ status: 'failed', error_code: 2008, error_message: 'secret words' }];
    await send(work('f1'), ORDER, null, 0.3);
    assert.equal((await reaches('f1', 'failed')).why, 'content');
    fake.steps = [{ status: 'cancelled' }];
    await send(work('f2'), ORDER, null, 0.3);
    assert.equal((await reaches('f2', 'failed')).why, 'cancelled');
    assert.deepEqual(costs.ofQuest('qst_a'), []);

    fake.next.set('/files', ['drop']);
    await send(work('f3'), PICTURE, pngBytes(64, 64), 0.4);
    assert.equal((await reaches('f3', 'failed')).why, 'answer');
    assert.equal(costs.ofWork('f3'), null, 'only the picture was sent');
  });

  test('no clear answer to the order: not sure, never sent again; the user finds it, or says it never arrived', async () => {
    fake.next.set('/generation/text-to-model', ['drop', { status: 500, body: { code: 1000 } }, { status: 200, body: 'not json' }, { status: 302, headers: { location: 'http://127.0.0.1:1/' } }]);
    for (const id of ['w1', 'w2', 'w3', 'w4']) {
      await send(work(id), ORDER, null, 0.3);
      await reaches(id, 'unsure');
      assert.equal(costs.ofWork(id)!.source, 'estimated', 'it may have been charged');
    }
    assert.equal(fake.orders().length, 4);
    await jobs.dispose();
    jobs = start();
    jobs.resume();
    assert.equal(jobs.get('w1').state, 'unsure');

    fake.usage = [
      { task_id: 'task-found', type: 'text_to_model', cost_amount: '0.30', currency: 'USD', created_at: new Date().toISOString() },
      { task_id: 'task-old', type: 'text_to_model', cost_amount: '0.30', currency: 'USD', created_at: '2026-01-01T00:00:00Z' },
    ];
    assert.deepEqual((await jobs.chargesSince('w1')).map((one) => [one.taskId, one.cost]), [['task-found', { amount: 0.3, unit: 'USD' }]]);
    fake.steps = [success()];
    assert.throws(() => jobs.itArrived('w1', '../account'), { code: 'tripo_task_id' });
    jobs.itArrived('w1', 'task-found');
    await reaches('w1', 'done');
    assert.throws(() => jobs.itArrived('w2', 'task-found'), { code: 'tripo_task_taken' });
    assert.deepEqual([jobs.itDidNot('w2').why, costs.ofWork('w2')], ['said_no', null]);
    assert.throws(() => jobs.itDidNot('w2'), { code: 'tripo_not_unsure' });
    assert.equal(fake.orders().length, 4);
  });

  test('LUDYN closed in the middle: it goes on with the same job; one whose answer never came is not sure', async () => {
    fake.steps = [{ status: 'running', progress: 10 }];
    await send(work('w1'), ORDER, null, 0.3);
    await reaches('w1', 'waiting');
    await jobs.dispose();
    const put = db.prepare("INSERT INTO tripo_jobs (work_id, service_id, quest_id, state, created_at) VALUES (?, 'svc_a', 'qst_a', ?, '2026-12-19T00:00:00.000Z')");
    put.run('w2', 'sending');
    put.run('w3', 'preparing');
    fake.steps = [success()];
    jobs = start();
    assert.deepEqual([jobs.get('w2').state, jobs.get('w3').state, jobs.get('w3').why], ['unsure', 'failed', 'stopped']);
    jobs.resume();
    await reaches('w1', 'done');
    assert.equal(fake.orders().length, 1);
  });

  test('while it waits: too many requests, a server fault, a cut line and a wrong key are gone through', async () => {
    fake.next.set('/tasks/task-0001', [{ status: 429, body: { code: 1007 }, headers: { 'retry-after': '0' } }, { status: 500 }, 'drop', { status: 401, body: { code: 2 } }]);
    fake.steps = [success()];
    await send(work('w1'), ORDER, null, 0.3);
    await until(async () => jobs.get('w1'), (job) => job.why === 'key', 'the key is refused');
    assert.equal(jobs.get('w1').state, 'waiting');
    await jobs.setKey('svc_a', KEY);
    await reaches('w1', 'done');
    assert.equal(fake.orders().length, 1);
  });

  test('a download that fails is tried with a new address; half a file is not taken; no preview is no hindrance', async () => {
    fake.next.set('/cdn/model.glb?sig=SIGNED', [{ status: 403 }, { status: 200, body: glb().subarray(0, 30).toString('latin1') }, { status: 302, headers: { location: `${fake.base}/cdn/model.glb` } }]);
    fake.files.delete('preview.png');
    fake.steps = [success()];
    await send(work('w1'), ORDER, null, 0.3);
    await reaches('w1', 'done');
    assert.equal(arrived[0]!.preview, null);
    assert.deepEqual(arrived.at(-1)!.names, ['model.glb']);

    // Never comes: it stops by itself, and goes on when the user asks again.
    fake.files.delete('model.glb');
    await send(work('w2'), ORDER, null, 0.3);
    const tries = () => fake.requests.filter((one) => one.path.startsWith('/cdn/model')).length;
    const before = tries();
    await until(async () => tries(), (count) => count >= before + 5, 'five tries');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.ok(tries() <= before + 6);
    assert.deepEqual([jobs.get('w2').state, jobs.get('w2').why], ['saving', 'answer']);
    assert.equal(costs.ofWork('w2')!.source, 'reported', 'it was charged');
    fake.files.set('model.glb', glb());
    await until(async () => (jobs.get('w2').state === 'saving' && jobs.askAgain('w2'), jobs.get('w2').state), (state) => state === 'done', 'asked again');

    fake.steps = [success({ files_expired: true, output: undefined })];
    await send(work('w3'), ORDER, null, 0.3);
    assert.equal((await reaches('w3', 'failed')).why, 'expired');
    assert.equal(costs.ofWork('w3')!.source, 'reported');
  });

  test('where files may be fetched from, and where the key may go', async () => {
    const real = new Tripo();
    const to = path.join(dir, 'x');
    for (const address of ['http://example.com/a', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://localhost/a', 'https://router.local/a', 'https://10.0.0.1/a', 'https://2130706433/a', 'https://me:pw@example.com/a', 'file:///C:/Windows/win.ini', 'x']) await assert.rejects(real.download(address, to, 10), { why: 'answer' }, address);
    for (const base of ['https://example.com/v3', 'http://localhost:1/v3', 'http://10.0.0.1/v3']) assert.throws(() => new Tripo(base));
    assert.equal(TRIPO_BASE, 'https://openapi.tripo3d.ai/v3');
    // Larger than allowed: stopped, and nothing is left.
    mkdirSync(path.join(dir, 'holding'), { recursive: true });
    await assert.rejects(new Tripo(fake.base).download(cdn('model.glb'), to, 10), { why: 'answer' });
    assert.ok(!readdirSync(dir).includes('x'));
  });

  test('keys: tried for free, refused with a word, kept only where they can be kept, and gone with the service', async () => {
    assert.equal(await jobs.balance('svc_a'), 12.5);
    assert.deepEqual(await jobs.lastFour('svc_a'), { lastFour: KEY.slice(-4), kept: true });
    for (const bad of ['', 'short', 'has a space in it', 'line\nbreak-in-it', 5]) await assert.rejects(jobs.setKey('svc_a', bad), { code: 'tripo_key_invalid' });
    await jobs.setKey('svc_a', 'tsk_wrong-key');
    const refused = await jobs.balance('svc_a').then(() => null, (error: Error) => error);
    assert.equal((refused as { code?: string } | null)?.code, 'tripo_key');
    assert.ok(!`${refused!.message}${refused!.stack}${JSON.stringify(refused)}`.includes('wrong-key'));
    await jobs.removeKey('svc_a');
    assert.equal(secrets.size, 0);
    await assert.rejects(send(work('w1'), ORDER, null, 0.3), { code: 'tripo_no_key' });
    canKeep = false;
    assert.deepEqual(await jobs.setKey('svc_a', KEY), { lastFour: KEY.slice(-4), kept: false });
    assert.equal(secrets.size, 0);
    assert.equal(await jobs.balance('svc_a'), 12.5);
  });

  test('what cannot be asked for, and the price list', async () => {
    for (const [order, bytes, code] of [
      [{ ...ORDER, prompt: ' ' }, null, 'tripo_prompt_required'],
      [{ ...ORDER, prompt: 'x'.repeat(1025) }, null, 'tripo_prompt_too_long'],
      [{ ...ORDER, faces: 20_001 }, null, 'tripo_faces'],
      [{ ...ORDER, faces: 10 }, null, 'tripo_faces'],
      [{ ...ORDER, picture: { name: 'a.gif', type: 'image/gif' } }, pngBytes(64, 64), 'tripo_picture_type'],
      [PICTURE, null, 'tripo_picture_size'],
    ] as const) await assert.rejects(send(work('w1'), order, bytes, 0.3), { code });
    assert.equal(fake.requests.length, 0);
    const at = Date.parse('2026-12-20');
    assert.deepEqual([ORDER, { ...ORDER, texture: false, lowPoly: false }, PICTURE, { ...PICTURE, lowPoly: false }].map((order) => estimateTripo(order, at).amount), [0.3, 0.1, 0.4, 0.3]);
    assert.deepEqual([estimateTripo(ORDER, at).pricesOld, estimateTripo(ORDER, Date.parse('2027-03-01')).pricesOld], [false, true]);
  });
});

/** Every byte under a folder: the database, its journal, and the files that came. */
function readEverything(folder: string): Buffer {
  return Buffer.concat(readdirSync(folder, { recursive: true, encoding: 'utf8' }).map((name) => path.join(folder, name)).filter((file) => statSync(file).isFile()).map((file) => readFileSync(file)));
}

test('the vault takes the name a key is kept under, and no own tool can ask for it by that name', () => {
  assert.equal(vaultNameOk(tripoKeyName('svc_00000000000000000000')), true);
  assert.equal(vaultNameOk('OPENAI_KEY'), true);
  for (const bad of ['other:svc_1', 'tripo:', 'tripo:a:b', '../x', 'a b', '']) assert.equal(vaultNameOk(bad), false, bad);
  // own-tools.ts takes plain names only (invalid_secret_name).
  assert.equal(/^[A-Za-z0-9_.-]{1,64}$/.test(tripoKeyName('svc_1')), false);
});
