import path from 'node:path';

// LUDYN's own shortcut in the Start menu. Windows takes a notification's name and picture, and the taskbar's, from the
// Start menu shortcut with the program's AppUserModelID. Electron 45 writes one itself as soon as a Notification is
// made or isSupported() is asked (windows_toast_activator.cc, EnsureShortcut): Programs\<the exe's ProductName>.lnk,
// over whatever is there. It leaves one alone only if its target, working folder, AppUserModelID and CLSID are already
// right, and writes nothing when the folder is missing. So:
//   - the exe's ProductName is `LUDYN\<name>`: the shortcut is in a folder of LUDYN's own and can never land on another
//     program's Programs\LUDYN.lnk (scripts/package-app.mjs, scripts/dev-electron.mjs);
//   - LUDYN writes it first, with its icon, and makes a Notification only once the one on disk is right.

/** The folder the development run's own copy of Electron is in (scripts/dev-electron.mjs). */
export const DEV_ELECTRON_FOLDER = '.ludyn-electron';

export interface Identity {
  /** AppUserModelID: the taskbar groups by it, and finds the shortcut by it. */
  appId: string;
  /** The shortcut's name under Programs\LUDYN, and what a notification says it is from. Null: no shortcut, no notification. */
  name: string | null;
  clsid: string;
}

/** A packaged LUDYN, the update test package, the development run's own Electron, or Electron's own electron.exe (tests, smokes). */
export function identityOf(run: { packaged: boolean; testPackage: boolean; execPath: string }): Identity {
  if (run.testPackage) return { appId: 'app.ludyn.update-test', name: null, clsid: '' };
  if (run.packaged) return { appId: 'app.ludyn.windows', name: 'LUDYN', clsid: '{AAD533EE-8A0F-4E5D-B656-2E97C8B19964}' };
  const own = path.win32.normalize(run.execPath).toLowerCase().split('\\').includes(DEV_ELECTRON_FOLDER);
  return { appId: 'app.ludyn.windows.dev', name: own ? 'LUDYN 開發版' : null, clsid: '{B0BEE812-2A76-4916-8230-A53AB619F3DD}' };
}

export interface Link {
  target: string;
  args?: string;
  cwd?: string;
  description?: string;
  icon?: string;
  iconIndex?: number;
  appUserModelId?: string;
  toastActivatorClsid?: string;
}

/** The disk, so the rules below can be tested without a Start menu. */
export interface Links {
  exists(file: string): boolean;
  /** Throws when it cannot be read. */
  read(file: string): Link;
  write(file: string, link: Link, operation: 'create' | 'replace'): boolean;
}

export const shortcutFile = (appData: string, name: string): string =>
  path.win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'LUDYN', `${name}.lnk`);

const same = (one: string | undefined, other: string | undefined): boolean => (one ?? '').toLowerCase() === (other ?? '').toLowerCase();

/** What Electron checks before it leaves a shortcut alone (ExistingShortcutValid). */
const right = (found: Link, wanted: Link): boolean =>
  same(found.target, wanted.target) && same(found.cwd, wanted.cwd) && same(found.appUserModelId, wanted.appUserModelId) && same(found.toastActivatorClsid, wanted.toastActivatorClsid);

/**
 * Makes the shortcut, or points it at where LUDYN is now (the folder was moved). One that is another program's, or cannot
 * be read, is left as it is. `mayWrite` is false for a run with a profile of its own (tests): it only looks.
 * True: the one on disk is right, so a Notification changes nothing on disk.
 */
export function keepShortcut(links: Links, file: string, wanted: Link, mayWrite: boolean): boolean {
  try {
    const there = links.exists(file);
    if (there) {
      const found = links.read(file);
      if (!same(found.appUserModelId, wanted.appUserModelId)) return false;
      if (right(found, wanted)) return true;
    }
    if (!mayWrite || !links.write(file, wanted, there ? 'replace' : 'create')) return false;
    return right(links.read(file), wanted);
  } catch {
    return false;
  }
}
