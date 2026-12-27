import { existsSync, renameSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { makeDeviceKeys, readDeviceKeys } from '../core/people/crypto.ts';
import { protectedKeyFile, unprotectedKeys } from '../core/people/device-key.ts';
import { writeWhole, type Lock, type UnlockKey } from './unlock-key.ts';

/** The file could not be read just now (in use, not allowed): nothing is known to be wrong with it. */
export class KeysUnreadable extends Error {
  /** Trying again needs a new start: Chromium read its own file only once. */
  readonly needsRestart: boolean;
  constructor(needsRestart: boolean) {
    super("This profile's team keys could not be read just now.");
    this.needsRestart = needsRestart;
  }
}

/** The file is there and was read, and it cannot be opened on this computer. */
export class KeysCannotBeOpened extends Error {
  constructor() {
    super("This profile's team keys cannot be opened.");
  }
}

export interface DeviceKeysHere {
  /** null: the file could not be read just now, so this run signs nothing. */
  deviceKeys: string | null;
  keysProtected: boolean;
  /** Whether the keys are on disk and will open again. Waits for that; false when it could not be done for now. */
  kept(): Promise<boolean>;
}

/**
 * This profile's device keys, whatever state they are in; nobody is asked and LUDYN always opens. Cannot be opened any
 * more: new ones, and the files before them stay under another name. Cannot be read just now: none in this run, and
 * nothing is made in their place. 'start-anew': the same as new ones, but only a new start can make them.
 */
export async function openDeviceKeys(home: string, unlock: UnlockKey, lock: Lock): Promise<DeviceKeysHere | 'start-anew'> {
  await unlock.begin(lock);
  try {
    return await loadDeviceKeys(home, unlock, lock);
  } catch (error) {
    if (error instanceof KeysUnreadable) {
      if (error.needsRestart) unlock.keepForNextStart();
      return { deviceKeys: null, keysProtected: true, kept: async () => true };
    }
    if (!(error instanceof KeysCannotBeOpened)) throw error;
    setKeysAside(home, unlock);
    if (await lock.available()) return await loadDeviceKeys(home, unlock, lock);
    // Chromium has no use for the key in its file and leaves it there: without the file the next start makes one.
    unlock.setAside();
    return 'start-anew';
  }
}

/**
 * This profile's device keys for teams. Electron's safeStorage keeps them encrypted with a key Windows protects for the
 * signed-in user (DPAPI); only main can use it, so main opens them and hands them to core with the start message.
 *
 * New keys stay in memory until what opens them is on disk (unlock-key.ts). Closing waits for that when a team was told of
 * them; LUDYN killed before it, the next start is a first start again, and the team is asked to know this computer anew.
 *
 * If this computer cannot provide that protection, the keys are kept unprotected and the team board says so
 * (keysProtected = false).
 */
export async function loadDeviceKeys(home: string, unlock: UnlockKey, lock: Lock): Promise<DeviceKeysHere> {
  const file = protectedKeyFile(home);
  let data: Buffer | null = null;
  try {
    data = await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new KeysUnreadable(false);
  }
  const available = await lock.available();
  if (data) {
    let keys: string;
    try {
      if (!available) throw new Error('safeStorage is not available.');
      keys = JSON.stringify(readDeviceKeys(await lock.open(data)));
    } catch {
      // Chromium could not read its own file, so it runs with another key: that says nothing about ours.
      throw unlock.unreadable ? new KeysUnreadable(true) : new KeysCannotBeOpened();
    }
    unlock.opened();
    return { deviceKeys: keys, keysProtected: true, kept: async () => true };
  }
  if (!available) {
    return { deviceKeys: JSON.stringify(unprotectedKeys(home)), keysProtected: false, kept: async () => true };
  }

  // First start of this profile: new keys. Changing computer or reinstalling means knocking again.
  const deviceKeys = JSON.stringify(makeDeviceKeys());
  let written = false;
  const write = async () => {
    if (written) return;
    const locked = await lock.lock(deviceKeys);
    if (!written) writeWhole(file, locked);
    written = true;
  };
  return {
    deviceKeys,
    keysProtected: true,
    kept: async () => {
      if (!(await unlock.waitForDisk())) return false;
      try {
        await write();
      } catch {
        return false;
      }
      return written;
    },
  };
}

/** The files that cannot be opened stay, under another name. */
function setKeysAside(home: string, unlock: UnlockKey, now = new Date()): void {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const file = protectedKeyFile(home);
  unlock.keepCopy(`${file}.old-${stamp}.unlock`);
  if (existsSync(file)) renameSync(file, `${file}.old-${stamp}`);
}
