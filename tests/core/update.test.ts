import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { startCore } from '../../src/core/index.ts';
import { CHECK_EVERY_MS, compareVersions, FIRST_CHECK_MS, readManifest, type UpdateConfig } from '../../src/core/update/update.ts';
import { startFakeGithub, type FakeGithub } from '../fixtures/fake-github.mjs';
import { addMember, call, makeFakeClis, ptyHost, startTestCore, untilState, withoutRealClis } from './helpers.ts';

// Updating LUDYN itself (補寫 1–5 and the "do not" list) over the real API, against a stand-in for GitHub on 127.0.0.1
// with a key made for this run (asked without an account; a new version is asked about before anything of it is
// downloaded). Swapping the files of an installed LUDYN is tested by scripts/smoke-update-swap.mjs on a test package
// of its own.

const clis = makeFakeClis(['claude']);
let server: FakeGithub;
before(async () => {
  server = await startFakeGithub();
});
after(async () => {
  // In all of these: GitHub learned nothing but that a program called LUDYN asked.
  assert.deepEqual([...server.brought], ['user-agent: LUDYN']);
  await server.close();
});

const zipBytes = (size = 200_000) => randomBytes(size);

/** A core that checks only when the test asks, and remembers what it was told to apply. */
async function updatingCore(config: Partial<UpdateConfig> = {}, extra: Record<string, unknown> = {}) {
  const applied: Array<{ version: string; zip: string }> = [];
  const update = { publicKey: server.publicKey, releases: server.releases, appVersion: '0.1.0', electronVersion: '45.0.0', canApply: true, devFirstCheckMs: 3_600_000, ...config, apply: (info: { version: string; zip: string }) => applied.push(info) };
  const core = await startTestCore({ update, ...extra });
  const api = async (method: string, route: string, body?: unknown) => call(core, route, { method, body });
  const updates = path.join(core.dataDir, 'state', 'updates');
  const quiet = async () => {
    for (;;) {
      const { body } = await api('GET', '/update');
      if (!body.check.checking && body.check.newer?.why !== 'downloading') return body;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  /** One check: what LUDYN says then. */
  const look = async () => {
    assert.equal((await api('POST', '/update/check')).status, 200);
    return quiet();
  };
  /** The same, and 更新 pressed when it asks: what LUDYN says after the whole download. */
  const check = async () => {
    const { offer } = await look();
    if (offer === null) return (await api('GET', '/update')).body;
    assert.equal((await api('POST', '/update/download', { version: offer.version })).status, 200);
    return quiet();
  };
  return { core, api, look, check, applied, updates };
}
/** What the ready line is about, without the notes. */
const version = (state: { ready: { version: string } | null }) => state.ready?.version ?? null;

describe('asked first', () => {
  test('a newer version is told of with what it changes, and nothing of it is downloaded before the user says yes', async () => {
    const file = zipBytes();
    server.publish({ version: '0.2.0', file, notes: { 'zh-TW': '改了兩件事\n', en: 'Two changes' } });
    const { core, api, look, check, updates } = await updatingCore();
    try {
      const from = server.ranges.length;
      for (let times = 0; times < 2; times++) {
        const state = await look();
        assert.deepEqual(state.offer, { version: '0.2.0', notes: { 'zh-TW': '改了兩件事', en: 'Two changes' }, yours: [], later: false });
        assert.deepEqual([state.ready, state.check.newest, state.check.newer, state.check.problem], [null, false, null, null]);
      }
      assert.equal(server.ranges.length, from, 'the file was not asked for');
      assert.deepEqual(readdirSync(updates), ['memory.json']);
      for (const version of ['0.1.9', undefined]) assert.deepEqual([(await api('POST', '/update/download', { version })).status, (await api('POST', '/update/later', { version })).status], [409, 409], 'only the version that is asked about');
      assert.equal((await call(core, '/update/download', { method: 'POST', body: { version: '0.2.0' }, headers: { 'ludyn-api-revision': '1', Origin: 'http://elsewhere.test' } })).status, 403);
      const said = (await api('POST', '/update/download', { version: '0.2.0' })).body;
      assert.deepEqual([said.offer, said.check.newer], [null, { version: '0.2.0', why: 'downloading' }], 'said at once');
      const done = await check();
      assert.deepEqual([version(done), done.offer], ['0.2.0', null]);
    } finally {
      await core.stop();
    }
  });

  test('先不要: not asked again on My Desk, also after a restart; still there to take; the next version is asked about', async () => {
    server.publish({ version: '0.2.0', file: zipBytes(1000) });
    const { core, api, look } = await updatingCore();
    try {
      await look();
      assert.equal((await api('POST', '/update/later', { version: '0.2.0' })).body.offer.later, true);
      await core.restart();
      assert.equal((await api('GET', '/update')).body.offer, null, 'not known before GitHub was asked again');
      assert.equal((await look()).offer.later, true);
      server.publish({ version: '0.2.1', file: zipBytes(1000) });
      assert.deepEqual([(await look()).offer.version, (await look()).offer.later], ['0.2.1', false]);
    } finally {
      await core.stop();
    }
  });

  test('one ready, and a newer one there: the newer one is asked about, and put off, the ready one is back', async () => {
    server.publish({ version: '0.2.0', file: zipBytes(1000) });
    const { core, api, look, check } = await updatingCore();
    try {
      await check();
      server.publish({ version: '0.2.1', file: zipBytes(1000) });
      const asked = await look();
      assert.deepEqual([asked.offer.version, asked.ready], ['0.2.1', null]);
      const put = (await api('POST', '/update/later', { version: '0.2.1' })).body;
      assert.deepEqual([put.offer.later, version(put)], [true, '0.2.0']);
    } finally {
      await core.stop();
    }
  });

  test('GitHub cannot be reached, is in trouble, or has nothing there: each said as what it is, never as "the newest"', async () => {
    server.publish({ version: '0.1.0', file: zipBytes(1000) });
    const { core, look } = await updatingCore();
    try {
      const { at } = (await look()).check;
      server.offline = true;
      const away = await look();
      assert.deepEqual([away.check.problem, away.check.newest, away.check.at], ['offline', false, at], 'and when it last knew');
      server.offline = false;
      server.trouble = true;
      assert.equal((await look()).check.problem, 'offline');
      server.trouble = false;
      server.unpublish();
      const nothing = await look();
      assert.deepEqual([nothing.check.problem, nothing.check.newest], ['not_there', false]);
      server.publish({ version: '0.1.0', file: zipBytes(1000) });
      assert.equal((await look()).check.newest, true);
    } finally {
      Object.assign(server, { offline: false, trouble: false });
      await core.stop();
    }
  });
});

describe('what a LUDYN that asked for a sign-in left behind', () => {
  test('the sign-in, whose it was, and the license key are gone after one start, also from the copy made before the upgrade', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-left-'));
    const home = path.join(root, 'data');
    const secrets = path.join(home, 'state', 'secrets');
    const kept = [path.join(secrets, `${Buffer.from('github:updates').toString('hex')}.bin`), path.join(home, 'state', 'updates', 'github.json')];
    const others = path.join(secrets, `${Buffer.from('MY_TOKEN').toString('hex')}.bin`);
    for (const file of [...kept, others]) (mkdirSync(path.dirname(file), { recursive: true }), writeFileSync(file, 'x'));
    const database = path.join(home, 'state', 'studio.sqlite');
    const old = openDatabase(database, migrations.slice(0, 123));
    old.prepare("INSERT INTO license (singleton, key_text, license_id) VALUES (1, 'LUDYN-ABCDE-KEYKEYKEY', '00ff')").run();
    old.close();
    const core = await startCore({ home, token: 'x'.repeat(43), allowedOrigins: [], env: withoutRealClis(process.env, home) });
    await core.close();
    try {
      for (const file of kept) assert.equal(existsSync(file), false, path.basename(file));
      assert.equal(existsSync(others), true, "the user's own secrets stay");
      const files = readdirSync(path.dirname(database)).filter((name) => name.includes('.sqlite'));
      assert.ok(files.includes('studio-before-124.sqlite'), files.join(', '));
      for (const name of files) assert.ok(!readFileSync(path.join(path.dirname(database), name)).includes('KEYKEYKEY'), name);
      const now = new DatabaseSync(database, { readOnly: true });
      assert.equal(now.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'license'").get()!['n'], 0);
      now.close();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});

describe('the manifest and the file', () => {
  test('a version said yes to is downloaded, checked and shown as ready; nothing is applied on its own', async () => {
    const file = zipBytes();
    server.publish({ version: '0.2.0', file, notes: { 'zh-TW': '改了兩件事\n', en: 'Two changes' } });
    const { core, api, check, applied, updates } = await updatingCore();
    try {
      assert.equal(version((await api('GET', '/update')).body), null);
      const checked = await check();
      assert.deepEqual(checked.ready, { version: '0.2.0', notes: { 'zh-TW': '改了兩件事', en: 'Two changes' }, yours: [] });
      assert.deepEqual([checked.reinstall, checked.failedApply, checked.check.problem, checked.check.newest], [null, null, null, false]);
      assert.deepEqual(readFileSync(path.join(updates, '0.2.0', 'update.zip')), file);
      assert.ok(existsSync(path.join(updates, '0.2.0', 'checked')));
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(applied.length, 0, 'ready is only shown: no install of any kind without "Restart and update"');
      // Still ready after LUDYN restarts without applying it.
      await core.restart();
      assert.deepEqual((await api('GET', '/update')).body.ready, { version: '0.2.0', notes: { 'zh-TW': '改了兩件事', en: 'Two changes' }, yours: [] });
    } finally {
      await core.stop();
    }
  });

  test('a manifest whose fields changed after signing is not used: nothing is downloaded', async () => {
    const before = server.ranges.length;
    // Every field, the notes too: one letter is enough.
    for (const [from, to] of [['0.3.0"', '9.3.0"'], ['Two', 'Too'], ['"size"', '"sizes"']] as const) {
      server.publish({ version: '0.3.0', file: zipBytes(), notes: { en: 'Two changes' } });
      server.tamper(from, to);
      const { core, check, updates } = await updatingCore();
      try {
        const state = await check();
        assert.deepEqual([version(state), state.check.problem, state.check.newest, state.check.newer], [null, 'not_usable', false, null], from);
        assert.equal(server.ranges.length, before, 'the file was never asked for');
        assert.ok(!existsSync(updates));
      } finally {
        await core.stop();
      }
    }
  });

  test('a manifest signed by another key, or with no signature, does not verify', () => {
    const signed = server.publish({ version: '0.3.0', file: zipBytes(10) });
    const { text } = JSON.parse(signed);
    assert.ok(readManifest(signed, server.publicKey));
    assert.equal(readManifest(JSON.stringify({ text }), server.publicKey), null);
    assert.equal(readManifest(JSON.stringify({ text, signature: Buffer.alloc(64).toString('base64') }), server.publicKey), null);
    assert.equal(readManifest(signed, Buffer.alloc(32, 7).toString('base64')), null);
    assert.equal(readManifest(signed, ''), null);
    assert.equal(readManifest('not even JSON', server.publicKey), null);
  });

  test('a field this LUDYN does not know is signed too, and changes nothing: the version is taken all the same', async () => {
    server.publish({ version: '0.3.1', file: zipBytes(1000), more: { channel: 'later' } });
    const { core, check } = await updatingCore();
    try {
      assert.equal(version(await check()), '0.3.1');
    } finally {
      await core.stop();
    }
    server.tamper('later', 'never');
    const other = await updatingCore();
    try {
      assert.equal((await other.check()).check.problem, 'not_usable', 'changed after signing, it is refused like any other');
    } finally {
      await other.core.stop();
    }
  });

  test('a version that could be a path, or a size that is none, is not used even when signed', () => {
    const file = zipBytes(10);
    for (const version of ['../../x', '1', '0.3', 'v0.3.0']) assert.equal(readManifest(server.publish({ version, file }), server.publicKey) !== null, version === '0.3', version);
    for (const more of [{ size: -1 }, { size: '10' }, { sha256: 'x' }, { file: 7 }]) assert.equal(readManifest(server.publish({ version: '0.3.0', file, more }), server.publicKey), null, JSON.stringify(more));
  });

  test('a release without the file its manifest names: not used, and not called the newest version', async () => {
    server.publish({ version: '0.3.2', file: zipBytes(1000), more: { file: 'elsewhere.zip' } });
    const { core, check } = await updatingCore();
    try {
      const state = await check();
      assert.deepEqual([version(state), state.check.problem], [null, 'not_usable']);
    } finally {
      await core.stop();
    }
  });

  test('a file that does not match the signed SHA-256 is thrown away and never ready; a good one later is', async () => {
    const file = zipBytes();
    server.publish({ version: '0.4.0', file });
    const changed = Buffer.from(file);
    changed[1000] = (changed[1000] ?? 0) ^ 0xff;
    server.serveFile(changed);
    const { core, api, check, applied, updates } = await updatingCore();
    try {
      const bad = await check();
      assert.deepEqual([version(bad), bad.check.problem], [null, 'not_usable']);
      assert.ok(!existsSync(path.join(updates, '0.4.0')), 'the bad file is not kept');
      assert.equal(applied.length, 0);
      server.serveFile(file);
      assert.equal(version(await check()), '0.4.0');
    } finally {
      await core.stop();
    }
  });

  test('an interrupted download goes on from where it stopped, with Range', async () => {
    const file = zipBytes(400_000);
    server.publish({ version: '0.5.0', file });
    const { core, look, check, updates } = await updatingCore();
    const arrived = path.join(updates, '0.5.0', 'update.zip.part');
    server.cutAfter(150_000, () => existsSync(arrived) && statSync(arrived).size > 0);
    try {
      const from = server.ranges.length;
      const half = await check();
      assert.deepEqual([version(half), half.offer, half.check.newer, half.check.newest], [null, null, { version: '0.5.0', why: 'stopped' }, false]);
      const part = path.join(updates, '0.5.0', 'update.zip.part');
      const kept = statSync(part).size;
      assert.ok(kept > 0 && kept < file.length, `part of the file kept (${kept})`);
      // The yes is remembered: after a restart it goes on by itself.
      await core.restart();
      assert.equal(version(await look()), '0.5.0');
      assert.deepEqual(server.ranges.slice(from), [null, `bytes=${kept}-`], 'the second request asked for the rest only');
      assert.deepEqual(readFileSync(path.join(updates, '0.5.0', 'update.zip')), file);
    } finally {
      await core.stop();
    }
  });

  test('the same or an older version is not taken', async () => {
    for (const old of ['0.1.0', '0.0.9']) {
      server.publish({ version: old, file: zipBytes(1000) });
      const { core, check } = await updatingCore();
      try {
        const from = server.ranges.length;
        const state = await check();
        assert.deepEqual([version(state), state.check.newest, state.check.problem], [null, true, null]);
        assert.ok(Date.now() - Date.parse(state.check.at) < 10_000, 'and when GitHub said so');
        assert.equal(server.ranges.length, from, old);
      } finally {
        await core.stop();
      }
    }
    assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
    assert.equal(compareVersions('1.0', '1.0.0'), 0);
  });
});

describe('when to check (the "do not" list 3; 補寫 5)', () => {
  test('a minute after start, then every 6 hours', () => {
    assert.equal(FIRST_CHECK_MS, 60_000);
    assert.equal(CHECK_EVERY_MS, 6 * 3_600_000);
  });

  test('the first check comes by itself after the first wait', async () => {
    server.publish({ version: '0.6.0', file: zipBytes(1000) });
    const { core, api } = await updatingCore({ devFirstCheckMs: 300 });
    try {
      let offered = null;
      for (let waited = 0; waited < 10_000 && !offered; waited += 200) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        offered = (await api('GET', '/update')).body.offer?.version;
      }
      assert.equal(offered, '0.6.0');
    } finally {
      await core.stop();
    }
  });

  test('"check for updates automatically" off: GitHub is not asked by itself, only when the user presses; no notification', async () => {
    server.publish({ version: '0.7.0', file: zipBytes(1000) });
    const { core, api, check } = await updatingCore({ devFirstCheckMs: 200 });
    try {
      const set = await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'update.autoCheck': false } } });
      assert.equal(set.status, 200, JSON.stringify(set.body));
      const from = server.asks.length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      assert.equal(server.asks.length, from);
      assert.equal((await api('GET', '/update')).body.offer, null);
      const state = await check();
      assert.deepEqual([version(state), state.check.auto, state.tell], ['0.7.0', false, null]);
    } finally {
      await core.stop();
    }
  });

  test('no key built in: nobody is ever asked, and nothing about it is shown', async () => {
    const from = server.asks.length;
    const { core, api } = await updatingCore({ publicKey: '', devFirstCheckMs: 100 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await api('POST', '/update/check');
      assert.equal(server.asks.length, from);
      assert.equal((await api('GET', '/update')).body.check, null);
    } finally {
      await core.stop();
    }
  });

  test('a version that needs a newer Electron: not downloaded; said with the page it is on, and told of once', async () => {
    server.publish({ version: '0.8.0', file: zipBytes(1000), minElectron: '99.0.0' });
    const { core, api, look, check, updates } = await updatingCore();
    try {
      const from = server.ranges.length;
      const state = await check();
      assert.deepEqual([version(state), state.offer], [null, null]);
      assert.deepEqual(state.reinstall, { version: '0.8.0', page: `${server.releases}/latest` });
      assert.equal(state.check.newest, false);
      assert.equal(server.ranges.length, from, 'not downloaded');
      assert.ok(!existsSync(path.join(updates, '0.8.0', 'update.zip')));
      assert.equal(state.tell, '0.8.0');
      assert.deepEqual((await api('POST', '/update/told', { version: '0.8.0' })).body, { first: true });
      assert.equal((await check()).tell, null);
      server.publish({ version: '0.8.1', file: zipBytes(1000) });
      const next = await look();
      assert.deepEqual([next.offer.version, next.reinstall, next.tell], ['0.8.1', null, '0.8.1'], 'a later one this LUDYN can take takes its place');
    } finally {
      await core.stop();
    }
  });
});

describe('one notification for each version', () => {
  test('told once, when it is asked about: not after two restarts, not once it is downloaded; the next version again', async () => {
    server.publish({ version: '0.2.1', file: zipBytes(1000) });
    const { core, api, look, check } = await updatingCore();
    const tell = async () => (await api('GET', '/update')).body.tell;
    try {
      assert.equal((await look()).tell, '0.2.1');
      assert.deepEqual((await api('POST', '/update/told', { version: '0.1.9' })).body, { first: false });
      const both = await Promise.all([api('POST', '/update/told', { version: '0.2.1' }), api('POST', '/update/told', { version: '0.2.1' })]);
      assert.deepEqual(both.map((one) => one.body.first).sort(), [false, true], 'two windows asking at once: one is told yes');
      for (let start = 0; start < 2; start++) {
        await core.restart();
        assert.equal(await tell(), null);
        assert.equal((await look()).tell, null);
      }
      const ready = await check();
      assert.deepEqual([version(ready), ready.tell], ['0.2.1', null]);
      await core.restart();
      assert.deepEqual([await tell(), version((await api('GET', '/update')).body)], [null, '0.2.1'], 'the line on My Desk stays');
      server.publish({ version: '0.2.2', file: zipBytes(1000) });
      assert.equal((await look()).tell, '0.2.2');
    } finally {
      await core.stop();
    }
  });

  test('the files of this version and older ones are tidied away at start; a newer one stays', async () => {
    const { core, updates } = await updatingCore();
    try {
      for (const one of ['0.0.9', '0.1.0', '0.1.5']) {
        mkdirSync(path.join(updates, one), { recursive: true });
        writeFileSync(path.join(updates, one, 'update.zip'), 'zip');
      }
      await core.restart();
      assert.deepEqual(readdirSync(updates).filter((name) => /^\d/.test(name)), ['0.1.5']);
    } finally {
      await core.stop();
    }
  });
});

describe('"Restart and update" (補寫 4)', () => {
  test('nothing ready, or a development run: refused, nothing handed over', async () => {
    const { core, api, applied } = await updatingCore();
    try {
      const none = await api('POST', '/update/apply', { confirmed: true });
      assert.equal(none.status, 409);
      assert.equal(none.body.code, 'update_not_ready');
    } finally {
      await core.stop();
    }
    server.publish({ version: '0.9.0', file: zipBytes(1000) });
    const dev = await updatingCore({ canApply: false });
    try {
      await dev.check();
      const refused = await dev.api('POST', '/update/apply', { confirmed: true });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'update_needs_package');
      assert.equal(dev.applied.length + applied.length, 0);
    } finally {
      await dev.core.stop();
    }
  });

  test('with a member running it first says how many and changes nothing; confirmed, it backs up and hands over', async () => {
    server.publish({ version: '0.9.1', file: zipBytes(1000) });
    const { core, api, check, applied } = await updatingCore({}, { terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' } });
    const backups = path.join(core.dataDir, 'state', 'backups');
    try {
      await check();
      const project = (await api('POST', '/projects', { folderPath: core.makeFolder('update-game') })).body.id;
      const memberId = await addMember(core, project);
      if ((await api('GET', `/members/${memberId}`)).body.session?.state !== 'running') await api('POST', `/members/${memberId}/sessions`, { mode: 'fresh' });
      await untilState(core, memberId, 'quiet', 20_000).catch(() => undefined);
      assert.equal((await api('GET', `/members/${memberId}`)).body.session?.state, 'running');

      const asked = await api('POST', '/update/apply', { confirmed: false });
      assert.deepEqual(asked.body, { needsConfirm: true, running: 1 });
      assert.equal(applied.length, 0, 'not handed over before the user confirms');
      assert.ok(!existsSync(backups), 'no backup made yet');
      assert.equal((await api('GET', `/members/${memberId}`)).body.session?.state, 'running', 'the member was not touched');

      // Three older backups already there: after this one, the newest three are kept.
      mkdirSync(backups, { recursive: true });
      for (const day of ['01', '02', '03']) writeFileSync(path.join(backups, `studio-2026-01-${day}T00-00-00-000Z.sqlite`), 'old');
      const done = await api('POST', '/update/apply', { confirmed: true });
      assert.deepEqual(done.body, { applying: true });
      assert.deepEqual(applied.map((info) => info.version), ['0.9.1']);
      assert.ok(existsSync(applied[0]!.zip));
      const kept = readdirSync(backups).sort();
      assert.equal(kept.length, 3, kept.join(', '));
      assert.ok(!kept.includes('studio-2026-01-01T00-00-00-000Z.sqlite'), 'the oldest removed');
      const newest = kept.at(-1)!;
      assert.ok(statSync(path.join(backups, newest)).size > 4096, 'a real copy of the database');
      assert.equal(readFileSync(path.join(backups, newest)).subarray(0, 15).toString(), 'SQLite format 3');
    } finally {
      await core.stop();
    }
  });

  test('with nobody running it does not ask', async () => {
    server.publish({ version: '0.9.2', file: zipBytes(1000) });
    const { core, api, check, applied } = await updatingCore();
    try {
      await check();
      assert.deepEqual((await api('POST', '/update/apply', { confirmed: false })).body, { applying: true });
      assert.equal(applied.length, 1);
    } finally {
      await core.stop();
    }
  });
});

describe('after an update that was not applied', () => {
  /** What the update program wrote last time (state/updates/result-<version>.txt), and LUDYN started again. */
  async function afterResult(version: string, outcome: string, prepared = false) {
    const setup = await updatingCore();
    mkdirSync(setup.updates, { recursive: true });
    writeFileSync(path.join(setup.updates, `result-${version}.txt`), `${outcome}\r\n`);
    if (prepared) {
      mkdirSync(path.join(setup.updates, version), { recursive: true });
      writeFileSync(path.join(setup.updates, version, 'update.zip'), 'zip');
      writeFileSync(path.join(setup.updates, version, 'checked'), '{}');
    }
    await setup.core.restart();
    return setup;
  }

  test('put back after the new version did not start: said once on My Desk; that version is never prepared again; a newer one is', async () => {
    server.publish({ version: '0.2.5', file: zipBytes(1000) });
    const { core, api, check, updates } = await afterResult('0.2.5', 'rolled-back', true);
    try {
      assert.deepEqual((await api('GET', '/update')).body.failedApply, { version: '0.2.5', reason: 'rolled-back' });
      assert.equal((await api('GET', '/update')).body.ready, null, 'the failed version is not ready');
      assert.ok(!existsSync(path.join(updates, '0.2.5')), 'its file is removed');
      const from = server.ranges.length;
      const state = await check();
      assert.deepEqual([version(state), state.check.newer, state.check.newest], [null, { version: '0.2.5', why: 'failed_before' }, false]);
      assert.equal(server.ranges.length, from, 'not downloaded again');
      server.publish({ version: '0.2.6', file: zipBytes(1000) });
      assert.equal(version(await check()), '0.2.6', 'the next version is taken');
    } finally {
      await core.stop();
    }
  });

  test('dismissed with 知道了: gone, also after a restart; the failed version still is not taken', async () => {
    server.publish({ version: '0.2.8', file: zipBytes(1000) });
    const { core, api, check } = await afterResult('0.2.8', 'rolled-back');
    try {
      assert.equal((await api('POST', '/update/dismiss')).status, 200);
      assert.equal((await api('GET', '/update')).body.failedApply, null);
      await core.restart();
      assert.equal((await api('GET', '/update')).body.failedApply, null);
      const from = server.ranges.length;
      await check();
      assert.equal(server.ranges.length, from);
    } finally {
      await core.stop();
    }
  });

  test('the old files were still in use (nothing changed): said, and the update stays ready for another press', async () => {
    const { core, api } = await afterResult('0.2.7', 'in-use', true);
    try {
      const state = (await api('GET', '/update')).body;
      assert.deepEqual(state.failedApply, { version: '0.2.7', reason: 'in-use' });
      assert.equal(version(state), '0.2.7');
    } finally {
      await core.stop();
    }
  });

  test('started: nothing said, and the result file is tidied away', async () => {
    const { core, api, updates } = await afterResult('0.0.5', 'started');
    try {
      assert.equal((await api('GET', '/update')).body.failedApply, null);
      assert.ok(!existsSync(path.join(updates, 'result-0.0.5.txt')));
    } finally {
      await core.stop();
    }
  });
});

