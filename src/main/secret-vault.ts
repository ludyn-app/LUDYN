import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { vaultNameOk } from '../shared/vault-names.ts';
import { writeWhole, type Lock, type UnlockKey } from './unlock-key.ts';

// The secrets of own tools and the keys of service members LUDYN calls itself: Electron's safeStorage, which on Windows
// is DPAPI (tied to this Windows user). Each value is kept encrypted in the profile (state/secrets/<name in hex>.bin);
// it is decrypted only here, in main, and handed to core in memory when a server is started. When safeStorage is not
// available nothing is stored: never a value in clear. A value is stored only once what opens it is on disk
// (unlock-key.ts).

/** The value was not stored: what opens it did not get to the disk. */
export class NotKept extends Error {
  readonly code = 'keys_not_kept';
  constructor() {
    super('What opens this is not on the disk yet, so it was not stored.');
  }
}

export interface VaultOps {
  available(): Promise<boolean>;
  put(name: string, value: string): Promise<void>;
  /** Undefined: there is none, or it cannot be opened any more and has to be typed again. Throws when the file cannot be read just now. */
  get(name: string): Promise<string | undefined>;
  remove(name: string): Promise<void>;
}

export function secretVault(home: string, unlock: UnlockKey, lock: Lock): VaultOps {
  const folder = path.join(home, 'state', 'secrets');
  const fileOf = (name: string) => {
    if (!vaultNameOk(name)) throw new Error('A secret needs a plain name.');
    return path.join(folder, `${Buffer.from(name, 'utf8').toString('hex')}.bin`);
  };
  return {
    available: () => lock.available(),
    async put(name, value) {
      const file = fileOf(name);
      if (!(await lock.available())) throw new Error('Secrets cannot be kept safely on this computer.');
      if (!(await unlock.waitForDisk())) throw new NotKept();
      writeWhole(file, await lock.lock(value));
    },
    async get(name) {
      const file = fileOf(name);
      if (!existsSync(file) || !(await lock.available())) return undefined;
      const data = readFileSync(file);
      try {
        const value = await lock.open(data);
        unlock.opened();
        return value;
      } catch {
        // Chromium could not read its own file, so it runs with another key: the value may open again next time.
        if (unlock.unreadable) throw new Error('What opens this secret could not be read just now.');
        return undefined;
      }
    },
    async remove(name) {
      rmSync(fileOf(name), { force: true });
    },
  };
}
