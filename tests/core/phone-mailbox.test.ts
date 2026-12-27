import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { formalMailboxUrl, mailboxAt } from '../../src/core/phone/mailbox.ts';
import { startFakeMailbox } from '../fixtures/fake-mailbox.mjs';

// The mailbox's rules, on the tests' fake mailbox. The mailbox Worker runs the same file against itself
// (docs/api/phone.md, "The mailbox").

test('the fake mailbox and the fake phone stay out of LUDYN: nothing in src/ uses them, and the formal build check looks for them', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const full = path.join(folder, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts|mjs|js|cjs)$/.test(name)) files.push(full);
    }
  };
  walk(path.join(root, 'src'));
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const name of ['fake-mailbox', 'fake-phone', 'LUDYN_FAKE_MAILBOX', 'LUDYN_FAKE_PHONE', 'tests/fixtures']) assert.ok(!text.includes(name), `${path.relative(root, file)} names ${name}`);
  }
  const check = readFileSync(path.join(root, 'scripts', 'check-formal-build.mjs'), 'utf8');
  for (const marker of ['LUDYN_FAKE_MAILBOX', 'LUDYN_FAKE_PHONE', 'LUDYN_TEST_MAILBOX']) assert.match(check, new RegExp(`'${marker}'`));
  assert.match(readFileSync(path.join(root, 'tests', 'fixtures', 'fake-mailbox.mjs'), 'utf8'), /marker: 'LUDYN_FAKE_MAILBOX'/);
  assert.match(readFileSync(path.join(root, 'tests', 'fixtures', 'fake-phone.ts'), 'utf8'), /marker = 'LUDYN_FAKE_PHONE'/);
});

test('the health check names nothing but the mailbox\'s random id', async (t) => {
  const mailbox = await startFakeMailbox();
  t.after(() => mailbox.close());
  const response = await fetch(`${mailbox.url}/v1/up`);
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(await response.json()), ['id']);
  assert.equal(response.headers.get('server'), null);
  assert.equal(response.headers.get('x-powered-by'), null);
});

test('keys go only in the header; a wrong key and a missing box answer the same', async (t) => {
  const mailbox = await startFakeMailbox();
  t.after(() => mailbox.close());
  const client = mailboxAt(mailbox.url);
  const { box, readKey } = await client.openBox();
  const { dropKey } = await client.addDropKey(box, readKey);
  await client.drop(box, dropKey, Buffer.from('one'));
  for (const request of mailbox.requests) {
    assert.ok(!request.path.includes(readKey) && !request.path.includes(dropKey), `a key in ${request.path}`);
  }
  const wrong = await fetch(`${mailbox.url}/v1/boxes/${box}/letters`, { method: 'POST', headers: { Authorization: 'Bearer nope' }, body: 'x' });
  const missing = await fetch(`${mailbox.url}/v1/boxes/nobox/letters`, { method: 'POST', headers: { Authorization: `Bearer ${dropKey}` }, body: 'x' });
  assert.equal(wrong.status, 401);
  assert.equal(missing.status, 401);
  assert.deepEqual(await wrong.json(), await missing.json());
  // A drop key cannot read; a read key is not a drop key.
  await assert.rejects(client.take(box, dropKey, 0), { status: 401 });
  await assert.rejects(client.drop(box, readKey, Buffer.from('x')), { status: 401 });
  // A key in the address instead of the header does nothing.
  const inAddress = await fetch(`${mailbox.url}/v1/boxes/${box}/letters?key=${readKey}`);
  assert.equal(inAddress.status, 401);
});

test('letters are kept until delivered, at most 30 days, and a box holds a limited number', async (t) => {
  const mailbox = await startFakeMailbox({ lettersPerBox: 3 });
  t.after(() => mailbox.close());
  const client = mailboxAt(mailbox.url);
  const { box, readKey } = await client.openBox();
  const { dropKey } = await client.addDropKey(box, readKey);
  for (const word of ['a', 'b', 'c']) await client.drop(box, dropKey, Buffer.from(word));
  await assert.rejects(client.drop(box, dropKey, Buffer.from('d')), { status: 429, code: 'box_full' });
  const letters = await client.take(box, readKey, 0);
  assert.deepEqual(letters.map((letter) => letter.body.toString()), ['a', 'b', 'c']);
  // Taking does not remove; marking delivered does (nothing delivered is kept).
  assert.equal(mailbox.held(box), 3);
  await client.delivered(box, readKey, letters[1]!.id);
  assert.deepEqual((await client.take(box, readKey, 0)).map((letter) => letter.body.toString()), ['c']);
  mailbox.advance(29 * 24 * 60 * 60_000);
  assert.equal(mailbox.held(box), 1);
  mailbox.advance(2 * 24 * 60 * 60_000);
  assert.equal(mailbox.held(box), 0);
  await assert.rejects(client.drop(box, dropKey, Buffer.alloc(64 * 1024 + 1)), { status: 413 });
});

test('a removed drop key no longer drops; other keys of the box still do', async (t) => {
  const mailbox = await startFakeMailbox();
  t.after(() => mailbox.close());
  const client = mailboxAt(mailbox.url);
  const { box, readKey } = await client.openBox();
  const one = await client.addDropKey(box, readKey);
  const two = await client.addDropKey(box, readKey);
  await client.removeDropKey(box, readKey, one.keyId);
  await assert.rejects(client.drop(box, one.dropKey, Buffer.from('x')), { status: 401 });
  await client.drop(box, two.dropKey, Buffer.from('y'));
  assert.equal(mailbox.held(box), 1);
});

test('a waiting reader gets a letter as soon as it is dropped', async (t) => {
  const mailbox = await startFakeMailbox();
  t.after(() => mailbox.close());
  const client = mailboxAt(mailbox.url);
  const { box, readKey } = await client.openBox();
  const { dropKey } = await client.addDropKey(box, readKey);
  const started = Date.now();
  const waiting = client.take(box, readKey, 20);
  setTimeout(() => void client.drop(box, dropKey, Buffer.from('now')), 200);
  const letters = await waiting;
  assert.equal(letters[0]?.body.toString(), 'now');
  assert.ok(Date.now() - started < 3000);
});

test('a pairing slot: put up with the read key, found only by its name in a header, limited per address and in all', async (t) => {
  const mailbox = await startFakeMailbox({ lookupsPerAddressPerMinute: 5, lookupsPerMinute: 100 });
  t.after(() => mailbox.close());
  const client = mailboxAt(mailbox.url);
  const desk = await client.openBox();
  const other = await client.openBox();
  const { dropKey } = await client.addDropKey(desk.box, desk.readKey);
  const until = new Date(Date.now() + 10 * 60_000).toISOString();
  await assert.rejects(client.setSlot(desk.box, 'not-the-key', 'ABCD', { dropKey, until }), { status: 401 });
  // A slot is 4 symbols: the old 8 are refused.
  await assert.rejects(client.setSlot(desk.box, desk.readKey, 'ABCDEFGH', { dropKey, until }), { status: 400 });
  await assert.rejects(client.setSlot(desk.box, desk.readKey, 'ABC', { dropKey, until }), { status: 400 });
  await client.setSlot(desk.box, desk.readKey, 'ABCD', { dropKey, until });
  // Another computer cannot take a slot that is up.
  await assert.rejects(client.setSlot(other.box, other.readKey, 'ABCD', { dropKey: 'x', until }), { status: 409, code: 'slot_taken' });
  assert.deepEqual(await client.lookSlot('ABCD'), { box: desk.box, dropKey, until });
  await assert.rejects(client.lookSlot('ZZZZ'), { status: 404, code: 'slot_unknown' });
  // The slot never goes in an address.
  assert.ok(mailbox.requests.every((request) => !request.path.includes('ABCD')));
  // Five lookups a minute from one address here: the sixth is refused, whatever it names.
  await client.lookSlot('ABCD');
  await client.lookSlot('ABCD');
  await assert.rejects(client.lookSlot('YYYY'), { status: 404 });
  await assert.rejects(client.lookSlot('ABCD'), { status: 429, code: 'too_many_lookups' });
  mailbox.advance(60_000);
  assert.equal((await client.lookSlot('ABCD')).box, desk.box);
  // Taken down, or expired: gone.
  await client.clearSlot(desk.box, desk.readKey);
  await assert.rejects(client.lookSlot('ABCD'), { status: 404 });
  await client.setSlot(desk.box, desk.readKey, 'ABCE', { dropKey, until });
  mailbox.advance(11 * 60_000);
  await assert.rejects(client.lookSlot('ABCE'), { status: 404 });
});

test('one address is limited per hour as well as per minute; the defaults are 10 a minute and 60 an hour', async (t) => {
  const mailbox = await startFakeMailbox();
  t.after(() => mailbox.close());
  const client = mailboxAt(mailbox.url);
  for (let i = 0; i < 10; i++) await assert.rejects(client.lookSlot('ZZZZ'), { status: 404 });
  await assert.rejects(client.lookSlot('ZZZZ'), { status: 429 });
  // Ten a minute for five more minutes (the hour's clock starts at the top of the hour: start there).
  mailbox.advance(3_600_000 - (Date.now() % 3_600_000));
  for (let minute = 0; minute < 6; minute++) {
    for (let i = 0; i < 10; i++) await assert.rejects(client.lookSlot('ZZZZ'), { status: 404 });
    mailbox.advance(60_000);
  }
  await assert.rejects(client.lookSlot('ZZZZ'), { status: 429, code: 'too_many_lookups' });
});

test('the whole mailbox limits pairing attempts too, whichever address they come from', async (t) => {
  const mailbox = await startFakeMailbox({ lookupsPerAddressPerMinute: 100, lookupsPerMinute: 3 });
  t.after(() => mailbox.close());
  const client = mailboxAt(mailbox.url);
  for (let i = 0; i < 3; i++) await assert.rejects(client.lookSlot('ZZZZ'), { status: 404 });
  await assert.rejects(client.lookSlot('ZZZZ'), { status: 429 });
});

test('a formal build\'s mailbox address is https or nothing: the phone is off rather than send keys in the clear', () => {
  assert.equal(formalMailboxUrl('https://mailbox.example.com'), 'https://mailbox.example.com');
  for (const url of ['http://mailbox.example.com', 'http://127.0.0.1:8787', 'ws://mailbox.example.com', 'mailbox.example.com', 'not a url', '']) assert.equal(formalMailboxUrl(url), '', url);
});

test('a build with a mailbox address that is not https stops at the build', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const load = (url: string) =>
    spawnSync(process.execPath, ['-e', "import('./electron.vite.config.ts').then(() => console.log('loads'), (error) => console.log('stops: ' + error.message))"], {
      cwd: root,
      env: { ...process.env, LUDYN_BUILD_MAILBOX_URL: url },
      encoding: 'utf8',
    }).stdout.trim();
  assert.equal(load(''), 'loads');
  assert.equal(load('https://mailbox.example.com'), 'loads');
  for (const url of ['http://mailbox.example.com', 'mailbox.example.com']) assert.match(load(url), /^stops: LUDYN_BUILD_MAILBOX_URL must be an https address/, url);
});

test('opening a box stops waiting when told to', async (t) => {
  const mailbox = await startFakeMailbox();
  let release = () => {};
  mailbox.holdOpens = new Promise<void>((resolve) => (release = resolve));
  t.after(async () => {
    release();
    await mailbox.close();
  });
  const client = mailboxAt(mailbox.url);
  const stop = new AbortController();
  const opening = client.openBox(stop.signal);
  await new Promise((resolve) => setTimeout(resolve, 100));
  stop.abort();
  await assert.rejects(opening);
  mailbox.holdOpens = null;
  assert.match((await client.openBox()).box, /\S/);
});
