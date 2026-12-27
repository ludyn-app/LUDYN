import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { protectedKeyFile } from '../src/core/people/device-key.ts';
import { loadDeviceKeys, openDeviceKeys, type DeviceKeysHere } from '../src/main/device-keys.ts';
import { NotKept, secretVault } from '../src/main/secret-vault.ts';
import { UnlockKey, type Lock } from '../src/main/unlock-key.ts';

// The key that opens what LUDYN locks is Chromium's, and gets to the disk seconds after LUDYN started. A stand-in for
// Chromium here: what it does was measured with the real one.

const GIVE_UP_MS = 600;
let home = '';
let state = '';

/** One run of LUDYN. A key whose text starts with "bad" is one Windows cannot open. */
function run(): { unlock: UnlockKey; lock: Lock; chromiumWrites(): void } {
  const unlock = new UnlockKey(home, GIVE_UP_MS);
  let found: string | null = null;
  try {
    found = (JSON.parse(readFileSync(state, 'utf8')) as { os_crypt: { encrypted_key: string } }).os_crypt.encrypted_key;
  } catch {
    // None.
  }
  const usable = found !== null && !found.startsWith('bad');
  const key = usable ? found! : randomBytes(8).toString('hex');
  const tag = createHash('sha256').update(key).digest('hex');
  return {
    unlock,
    lock: {
      available: async () => true,
      lock: async (text) => Buffer.from(JSON.stringify({ tag, text })),
      open: async (data) => {
        const locked = JSON.parse(data.toString()) as { tag: string; text: string };
        if (locked.tag !== tag) throw new Error('Error while decrypting.');
        return locked.text;
      },
    },
    chromiumWrites: () => {
      if (!usable) writeFileSync(state, JSON.stringify({ os_crypt: { encrypted_key: key } }));
    },
  };
}

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'ludyn-keys-'));
  state = path.join(home, 'browser', 'Local State');
  mkdirSync(path.dirname(state), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const keyFile = () => protectedKeyFile(home);
const start = async () => {
  const one = run();
  await one.unlock.begin(one.lock);
  return { ...one, keys: await loadDeviceKeys(home, one.unlock, one.lock) };
};

describe('the team keys of a first start', () => {
  test('ended before the unlocking key is on disk: nothing is left, and the next start is a first start', async () => {
    await start();
    assert.equal(existsSync(keyFile()), false);
    const second = await start();
    assert.equal(second.keys.keysProtected, true);
    assert.equal(existsSync(keyFile()), false);
  });

  test('written once the unlocking key is on disk, and opened again at the next start', async () => {
    const first = await start();
    const kept = first.keys.kept();
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(existsSync(keyFile()), false, 'not before');
    first.chromiumWrites();
    assert.equal(await kept, true);
    const second = await start();
    assert.equal(second.keys.deviceKeys, first.keys.deviceKeys);
    assert.equal(await second.keys.kept(), true);
  });

  test('ended after the unlocking key was written but before the keys were: the next start can tell at once', async () => {
    const first = await start();
    first.chromiumWrites();
    const second = await start();
    assert.equal(await second.keys.kept(), true, 'what the last run locked opens, so nothing has to be waited for');
    assert.equal((await start()).keys.deviceKeys, second.keys.deviceKeys);
  });

  test('a key in the file that Windows cannot open is no proof', async () => {
    writeFileSync(state, JSON.stringify({ os_crypt: { encrypted_key: 'bad' } }));
    const first = await start();
    assert.equal(first.unlock.onDisk(), false);
    assert.equal(await first.keys.kept(), false, 'gives up, and has written nothing');
    assert.equal(existsSync(keyFile()), false);
    first.chromiumWrites();
    assert.equal(await first.keys.kept(), true, 'asked again later, it is kept');
  });
});

describe('team keys that are there', () => {
  const made = async () => {
    const first = await start();
    first.chromiumWrites();
    await first.keys.kept();
    return first.keys.deviceKeys;
  };

  const open = async () => {
    const one = run();
    return { ...one, keys: await openDeviceKeys(home, one.unlock, one.lock) };
  };
  const here = (keys: DeviceKeysHere | 'start-anew') => {
    assert.notEqual(keys, 'start-anew');
    return keys as DeviceKeysHere;
  };

  test('they cannot be opened any more: new ones at once, nobody is asked, and the old files stay under another name', async () => {
    const before = await made();
    const locked = readFileSync(keyFile());
    writeFileSync(state, JSON.stringify({ os_crypt: { encrypted_key: 'bad' } }));
    const broken = readFileSync(state);
    const one = await open();
    const again = here(one.keys);
    assert.ok(again.deviceKeys);
    assert.notEqual(again.deviceKeys, before);
    const kept = readdirSync(path.dirname(keyFile())).sort();
    assert.equal(kept.length, 2);
    assert.deepEqual(readFileSync(path.join(path.dirname(keyFile()), kept[0]!)), locked);
    assert.deepEqual(readFileSync(path.join(path.dirname(keyFile()), kept[1]!)), broken);
    one.chromiumWrites();
    assert.equal(await again.kept(), true);
    assert.equal(here((await open()).keys).deviceKeys, again.deviceKeys);
  });

  test('the file is gone: new ones, and nothing else', async () => {
    const before = await made();
    rmSync(keyFile());
    const again = here((await open()).keys);
    assert.ok(again.deviceKeys);
    assert.notEqual(again.deviceKeys, before);
  });

  test('a file that cannot be read just now: none in this run, and it is never replaced', async () => {
    const before = await made();
    const locked = readFileSync(keyFile());
    rmSync(keyFile());
    mkdirSync(keyFile());
    assert.equal(here((await open()).keys).deviceKeys, null);
    rmSync(keyFile(), { recursive: true });
    writeFileSync(keyFile(), locked);
    assert.equal(here((await open()).keys).deviceKeys, before, 'the next start has them again');
  });

  test("Chromium's own file cannot be read: none in this run; it is put back for the next one, whatever Chromium wrote", async () => {
    const before = await made();
    const good = readFileSync(state);
    rmSync(state);
    mkdirSync(state);
    const one = await open();
    assert.equal(one.unlock.unreadable, true);
    assert.equal(here(one.keys).deviceKeys, null);
    rmSync(state, { recursive: true });
    writeFileSync(state, good);
    await new Promise((done) => setTimeout(done, 400));
    one.chromiumWrites();
    assert.notDeepEqual(readFileSync(state), good);
    assert.equal(one.unlock.onDisk(), false, 'a change cannot be told from what was there');
    assert.equal(here((await open()).keys).deviceKeys, before);
  });
});

describe('secrets', () => {
  test('stored only once the unlocking key is on disk; not stored, it says so', async () => {
    const one = await start();
    const vault = secretVault(home, one.unlock, one.lock);
    await assert.rejects(vault.put('ONE', 'first'), NotKept);
    assert.equal(await vault.get('ONE'), undefined);
    const putting = vault.put('ONE', 'second');
    one.chromiumWrites();
    await putting;
    const next = await start();
    assert.equal(await secretVault(home, next.unlock, next.lock).get('ONE'), 'second');
  });

  test('one that cannot be opened any more is as good as none, and stays until it is typed again', async () => {
    const one = await start();
    one.chromiumWrites();
    await secretVault(home, one.unlock, one.lock).put('ONE', 'first');
    writeFileSync(state, JSON.stringify({ os_crypt: { encrypted_key: 'bad' } }));
    const next = run();
    assert.equal(await secretVault(home, next.unlock, next.lock).get('ONE'), undefined);
    assert.equal(readdirSync(path.join(home, 'state', 'secrets')).length, 1);
  });
});
