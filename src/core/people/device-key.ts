import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeDeviceKeys, readDeviceKeys, type DeviceKeys } from './crypto.ts';

/** Where main keeps the device keys, encrypted with Electron's safeStorage. */
export const protectedKeyFile = (home: string) => path.join(home, 'people', 'device-key.protected');

/**
 * Core started without keys from main (tests, or core run from source): the keys are kept
 * without protection in the profile, under a name that says so. LUDYN as shipped never does this.
 */
export function unprotectedKeys(home: string): DeviceKeys {
  const file = path.join(home, 'people', 'device-key.unprotected.json');
  if (existsSync(file)) return readDeviceKeys(readFileSync(file, 'utf8'));
  const keys = makeDeviceKeys();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(keys), 'utf8');
  return keys;
}
