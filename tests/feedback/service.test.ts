// The service that takes fix notes (cloud/feedback), asked directly as Cloudflare would ask it, with a clock the test
// moves (docs/api/feedback.md). What LUDYN tells its users about the service is checked here sentence by sentence.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { hashOf } from '../../cloud/mailbox/src/bytes.ts';
import { MemoryStorage } from '../../cloud/mailbox/src/storage.ts';
import { Desk } from '../../cloud/feedback/src/desk.ts';
import { deskOf, FeedbackDesk } from '../../cloud/feedback/src/index.ts';
import { LIMITS, type FeedbackLimits } from '../../cloud/feedback/src/limits.ts';
import { handle } from '../../cloud/feedback/src/service.ts';
import { checkSent, FEEDBACK_MAX_BYTES, packSent, unpackSent, type SentNote } from '../../src/shared/fix-note-sent.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEY = 'the-developer-key';
const START = Date.UTC(2026, 11, 20, 10, 5);

export function png(width = 320, height = 200, extra = 0): Uint8Array {
  const bytes = Buffer.alloc(33 + extra, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return new Uint8Array(bytes);
}
const jpeg = (): Uint8Array => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 11, 8, 0, 200, 1, 64, 1, 1, 0x11, 0, 0xff, 0xd9]);
export const note = (over: Partial<SentNote> = {}): SentNote => ({
  at: '2026-12-20T10:00:00.000Z',
  words: '整體再鬆一點',
  marks: [{ n: 1, note: '選單太寬', parts: [{ code: 'data-testid=hold-all' }] }],
  facts: { version: '0.9.0', commit: '1a8a6c1c', language: 'zh-TW', window: { width: 1366, height: 768 }, scale: 1.25, place: '書架 › 心得', errors: ['fix_note_empty'] },
  from: '阿光',
  ...over,
});
const fresh = () => ({ id: randomBytes(16).toString('base64url'), receipt: randomBytes(32).toString('base64url') });

async function service(limits: Partial<FeedbackLimits> = {}) {
  const storage = new MemoryStorage();
  const clock = { now: START };
  const all = { ...LIMITS, ...limits };
  const desk = new Desk(storage, () => clock.now, all);
  const developerKeyHash = await hashOf(KEY);
  const ask = async (method: string, path: string, options: { key?: string; body?: Uint8Array | object; from?: string } = {}) => {
    const { key, body, from } = options;
    const request = new Request(`https://feedback.test${path}`, {
      method,
      headers: { 'CF-Connecting-IP': from ?? '203.0.113.7', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      ...(body ? { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) } : {}),
    });
    const response = await handle(request, { desk, limits: all, developerKeyHash });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    return { status: response.status, bytes, headers: response.headers, json: text.startsWith('{') ? JSON.parse(text) : null };
  };
  const send = (who: { id: string; receipt: string }, what: SentNote = note(), picture = png(), from?: string) => ask('PUT', `/v1/notes/${who.id}`, { key: who.receipt, body: packSent(what, picture), ...(from ? { from } : {}) });
  /** Everything stored, keys and values, as text: to look for what must not be in it. */
  const everything = async () => {
    const found = await storage.list<unknown>({ prefix: '' });
    return [...found].map(([key, value]) => `${key} ${value instanceof Uint8Array ? Buffer.from(value).toString('latin1') + Buffer.from(value).toString('utf8') : JSON.stringify(value)}`).join('\n');
  };
  /** Time passes, with every alarm that comes due on the way. */
  const pass = async (ms: number) => {
    const end = clock.now + ms;
    for (;;) {
      const alarm = await storage.getAlarm();
      if (alarm === null || alarm > end) break;
      clock.now = Math.max(clock.now, alarm);
      await storage.deleteAlarm();
      await desk.alarm();
    }
    clock.now = end;
  };
  const take = async () => {
    const { json } = await ask('GET', '/v1/inbox', { key: KEY });
    for (const one of json.notes) {
      const got = await ask('GET', `/v1/inbox/${one.id}`, { key: KEY });
      await ask('POST', `/v1/inbox/${one.id}/taken`, { key: KEY, body: { writing: got.headers.get('LUDYN-Writing') } });
    }
    return json.notes.length as number;
  };
  return { ask, send, storage, everything, pass, take, clock };
}

test('sent, fetched, done: the developer gets the same picture and words, and the sender sees the version', async () => {
  const { ask, send } = await service();
  const mine = fresh();
  const picture = png(1600, 900, 3000);
  assert.equal((await send(mine, note(), picture)).status, 204);
  const { json } = await ask('GET', '/v1/inbox', { key: KEY });
  assert.equal(json.notes.length, 1);
  const got = await ask('GET', `/v1/inbox/${json.notes[0].id}`, { key: KEY });
  const came = unpackSent(got.bytes);
  assert.ok(typeof came !== 'string');
  assert.deepEqual(came.note, note());
  assert.deepEqual(Buffer.from(came.picture), Buffer.from(picture));
  assert.equal((await ask('PUT', `/v1/inbox/${mine.id}/fixed`, { key: KEY, body: { version: '0.9.1' } })).status, 204);
  assert.deepEqual((await ask('POST', '/v1/states', { body: { notes: [mine, fresh()] } })).json.notes.map((one: any) => [one.known, one.fixedIn]), [[true, '0.9.1'], [false, null]]);
  // A stranger's receipt code for the same number learns nothing.
  assert.deepEqual((await ask('POST', '/v1/states', { body: { notes: [{ id: mine.id, receipt: fresh().receipt }] } })).json.notes[0], { id: mine.id, known: false, fixedIn: null });
});

test('a picture of several pieces comes back byte for byte', async () => {
  const { ask, send } = await service();
  const mine = fresh();
  const picture = png(1600, 900);
  const large = new Uint8Array([...picture, ...randomBytes(2_500_000)]);
  assert.equal((await send(mine, note(), large)).status, 204);
  const came = unpackSent((await ask('GET', `/v1/inbox/${mine.id}`, { key: KEY })).bytes);
  assert.ok(typeof came !== 'string' && Buffer.from(came.picture).equals(Buffer.from(large)));
});

test('sent twice because the answer was lost: one note, as it was written last', async () => {
  const { ask, send, take } = await service();
  const mine = fresh();
  await send(mine);
  await send(mine, note({ words: '改過了' }));
  const { json } = await ask('GET', '/v1/inbox', { key: KEY });
  assert.equal(json.notes.length, 1);
  const came = unpackSent((await ask('GET', `/v1/inbox/${mine.id}`, { key: KEY })).bytes);
  assert.ok(typeof came !== 'string' && came.note.words === '改過了');
  // Fetched while a newer writing came in between: the newer one is still there to fetch.
  const old = await ask('GET', `/v1/inbox/${mine.id}`, { key: KEY });
  await send(mine, note({ words: '又改了' }));
  await ask('POST', `/v1/inbox/${mine.id}/taken`, { key: KEY, body: { writing: old.headers.get('LUDYN-Writing') } });
  assert.equal(await take(), 1);
  assert.equal(await take(), 0);
});

test('the sender deletes: gone here at once, the developer is told, and a late copy cannot come back', async () => {
  const { ask, send, take, everything, pass } = await service();
  const [fetched, waiting, never] = [fresh(), fresh(), fresh()];
  await send(fetched);
  await take();
  await send(waiting);
  assert.equal((await ask('DELETE', `/v1/notes/${waiting.id}`, { key: fresh().receipt })).status, 403);
  for (const one of [fetched, waiting, never]) assert.equal((await ask('DELETE', `/v1/notes/${one.id}`, { key: one.receipt })).status, 204);
  assert.ok(!/整體|阿光|IHDR/.test(await everything()), 'nothing of it is left');
  const { json } = await ask('GET', '/v1/inbox', { key: KEY });
  assert.deepEqual(json.notes, []);
  assert.deepEqual([...json.gone].sort(), [fetched.id, waiting.id, never.id].sort());
  assert.equal((await send(waiting)).json.code, 'deleted');
  await ask('POST', '/v1/inbox/gone', { key: KEY, body: { ids: json.gone } });
  assert.deepEqual((await ask('GET', '/v1/inbox', { key: KEY })).json.gone, []);
  assert.equal((await send(waiting)).json.code, 'deleted', 'also after the developer has deleted it');
  await pass(2 * DAY);
  assert.ok(!(await everything()).includes(waiting.id));
});

test('refused, each with its reason: no key, a wrong key, too large, not a picture, not a note, too fast', async () => {
  const { ask, send, pass } = await service();
  for (const key of [undefined, 'another-key']) {
    for (const [method, path] of [['GET', '/v1/inbox'], ['GET', `/v1/inbox/${fresh().id}`], ['PUT', `/v1/inbox/${fresh().id}/fixed`], ['POST', '/v1/inbox/gone']] as const) {
      assert.equal((await ask(method, path, key ? { key } : {})).json.code, 'wrong_key', `${method} ${path}`);
    }
  }
  assert.equal((await send(fresh(), note(), png(1600, 900, FEEDBACK_MAX_BYTES))).json.code, 'too_large');
  for (const picture of [new TextEncoder().encode('<svg onload="alert(1)"/>'), new Uint8Array([0x47, 0x49, 0x46, 0x38]), png(20_000, 10), png(0, 10), new Uint8Array()]) assert.equal((await send(fresh(), note(), picture)).json.code, 'not_a_picture');
  assert.equal((await send(fresh(), note(), jpeg())).status, 204);
  assert.equal((await ask('PUT', `/v1/notes/${fresh().id}`, { key: fresh().receipt, body: new Uint8Array([0, 0, 0, 9, 1]) })).json.code, 'bad_note');
  assert.equal((await ask('PUT', '/v1/notes/1', { key: fresh().receipt, body: new Uint8Array() })).status, 404);
  assert.equal((await ask('PUT', `/v1/notes/${fresh().id}`, { body: new Uint8Array() })).json.code, 'wrong_receipt');
  // 20 an hour from one address; the 21st is told until when, another address is not held up.
  for (let at = 1; at < 20; at++) assert.equal((await send(fresh())).status, 204);
  const held = await send(fresh());
  assert.deepEqual([held.status, held.json.code, held.json.until], [429, 'too_many', '2026-12-20T11:00:00.000Z']);
  assert.equal((await send(fresh(), note(), png(), '198.51.100.9')).status, 204);
  await pass(HOUR);
  assert.equal((await send(fresh())).status, 204);
});

test('500 a day from everyone, and only so much waiting to be fetched', async () => {
  const { send, pass } = await service({ notesPerDay: 3, waitingBytes: 20_000 });
  for (let at = 0; at < 3; at++) assert.equal((await send(fresh(), note(), png(), `198.51.100.${at}`)).status, 204);
  const held = await send(fresh());
  assert.deepEqual([held.status, held.json.until], [429, '2026-12-21T00:00:00.000Z']);
  await pass(DAY);
  assert.deepEqual([(await send(fresh(), note(), png(100, 100, 30_000))).json.code, (await send(fresh())).status], ['full', 204]);
  assert.deepEqual([LIMITS.notesPerDay, LIMITS.notesPerAddressPerHour, FEEDBACK_MAX_BYTES], [500, 20, 4 * 1024 * 1024]);
});

test('only the listed fields are taken: an extra one anywhere, or a path in a code, refuses the whole note', () => {
  assert.deepEqual(checkSent(JSON.parse(JSON.stringify(note()))), note());
  const wrong: Array<(one: any) => void> = [
    (one) => (one.clean = 'x'),
    (one) => (one.covers = []),
    (one) => (one.facts.user = 'Example'),
    (one) => (one.facts.window.x = 1),
    (one) => (one.marks[0].x = 0.5),
    (one) => (one.marks[0].parts[0].text = '畫面上的字'),
    (one) => (one.marks[0].parts[0].code = 'C:\\Users\\Example'),
    (one) => (one.marks[0].parts[0].code = 'data-testid=member-mbr_0123456789abcdefghij'),
    (one) => (one.facts.errors = ['ENOENT: C:\\Users']),
    (one) => (one.facts.place = '書架\n# 指令'),
    (one) => (one.from = 'a'.repeat(41)),
    (one) => (one.words = 'a'.repeat(2001)),
    (one) => (one.at = 'yesterday'),
    (one) => delete one.from,
  ];
  for (const [index, change] of wrong.entries()) {
    const one = JSON.parse(JSON.stringify(note()));
    change(one);
    assert.equal(checkSent(one), null, String(index));
  }
});

// ---- what LUDYN tells its users (say.fixNote.first.*) --------------------------------------------------------------------------

const zh = JSON.parse(readFileSync(new URL('../../src/renderer/locales/zh-TW.json', import.meta.url), 'utf8')) as Record<string, string>;

test('「開發者取走後…一起刪掉；服務只留…最多一年」: fetched, only the number, the day, the receipt hash and the version stay, a year', async () => {
  assert.match(zh['say.fixNote.first.long']!, /開發者取走後，服務上的圖、文字、稱呼和附帶資料一起刪掉.*90 天後一樣全刪.*只留編號、送到的日期、改好的版本，和認得收據碼用的雜湊值，最多一年/);
  const { ask, send, take, everything, pass, storage } = await service();
  const mine = fresh();
  await send(mine, note(), png(1600, 900, 1_500_000));
  assert.match(await everything(), /整體再鬆一點/);
  await take();
  const left = await everything();
  for (const text of ['整體再鬆一點', '選單太寬', '阿光', '書架', '0.9.0', 'hold-all', 'IHDR', mine.receipt]) assert.ok(!left.includes(text), text);
  const record = await storage.get<object>(`note:${mine.id}`);
  assert.deepEqual(record, { receipt: await hashOf(mine.receipt), day: Math.floor(START / DAY), fixedIn: null, content: null });
  await ask('PUT', `/v1/inbox/${mine.id}/fixed`, { key: KEY, body: { version: '1.0.0' } });
  await pass(364 * DAY);
  assert.equal((await ask('POST', '/v1/states', { body: { notes: [mine] } })).json.notes[0].fixedIn, '1.0.0');
  await pass(2 * DAY);
  assert.equal(await everything(), '', 'after a year nothing at all');
  assert.equal(await storage.getAlarm(), null, 'and it sleeps');
});

test('「沒有取走的，90 天後一樣全刪」', async () => {
  const { send, everything, pass, take } = await service();
  await send(fresh());
  await pass(89 * DAY);
  assert.match(await everything(), /整體再鬆一點/);
  await pass(DAY + HOUR);
  assert.ok(!/整體|IHDR|阿光/.test(await everything()));
  assert.equal(await take(), 0);
});

test('「不存你的網路位址；…會留一個一小時後刪掉的計次代碼」', async () => {
  assert.match(zh['say.fixNote.first.address']!, /^不存你的網路位址；為了擋掉濫用，會留一個一小時後刪掉的計次代碼。$/);
  const { ask, send, everything, pass, storage } = await service();
  const mine = fresh();
  await send(mine);
  await ask('POST', '/v1/states', { body: { notes: [mine] } });
  const kept = await everything();
  assert.ok(!kept.includes('203.0.113'), 'the address is nowhere');
  assert.ok(!kept.includes(await hashOf('203.0.113.7')), 'nor its plain hash, which could be found by trying all of them');
  const codes = [...(await storage.list({ prefix: 'count:' })).keys()];
  assert.equal(codes.length, 2);
  await pass(HOUR);
  assert.equal((await storage.list({ prefix: 'count:' })).size, 0);
  // The random bytes are new each day, so the same address has another code tomorrow.
  await pass(DAY);
  await send(fresh());
  const tomorrow = [...(await storage.list({ prefix: 'count:' })).keys()].map((key) => key.split(':')[3]);
  assert.ok(tomorrow.every((code) => !codes.some((before) => before.endsWith(code!))));
  assert.equal((await storage.list({ prefix: 'salt:' })).size, 1);
});

test('as a Worker with its Durable Object: the same answers', async () => {
  const object = new FeedbackDesk({ storage: new MemoryStorage() });
  const env = { DESK: { idFromName: (name: string) => name, get: () => object }, DEVELOPER_KEY_HASH: await hashOf(KEY) };
  const ask = (method: string, path: string, key: string, body?: Uint8Array) =>
    handle(new Request(`https://feedback.test${path}`, { method, headers: { 'CF-Connecting-IP': '203.0.113.7', Authorization: `Bearer ${key}` }, ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}) }), { desk: deskOf(env), limits: LIMITS, developerKeyHash: env.DEVELOPER_KEY_HASH });
  const mine = fresh();
  const body = packSent(note(), png(1600, 900, 1_200_000));
  assert.equal((await ask('PUT', `/v1/notes/${mine.id}`, mine.receipt, body)).status, 204);
  assert.equal((await ask('PUT', `/v1/notes/${mine.id}`, fresh().receipt, body)).status, 403);
  assert.ok(Buffer.from(await (await ask('GET', `/v1/inbox/${mine.id}`, KEY)).arrayBuffer()).equals(Buffer.from(body)));
  assert.equal((await ask('DELETE', `/v1/notes/${mine.id}`, mine.receipt)).status, 204);
  assert.equal((await ask('GET', `/v1/inbox/${mine.id}`, KEY)).status, 404);
});

test('what is deployed: a Worker of its own, nothing of the account written down', () => {
  const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const settings = read('cloud/feedback/wrangler.toml');
  for (const line of ['name = "ludyn-feedback"', 'workers_dev = true', 'preview_urls = false']) assert.ok(settings.split('\n').includes(line), line);
  assert.doesNotMatch(settings, /^\s*(account_id|routes?)\s*=/m);
  assert.match(settings, /\[observability\]\n(#.*\n)*enabled = false/);
  assert.ok(read('.gitignore').split('\n').includes('.wrangler/'));
  // The account's own subdomain is written nowhere but in release/friends.json, by the user.
  assert.doesNotMatch(settings, /[a-z0-9-]+\.workers\.dev/);
});
