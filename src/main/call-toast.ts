import { EventEmitter } from 'node:events';
import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { app, Notification, shell } from 'electron';
import { DEV_SWITCHES, TEST_PACKAGE } from './build-constants.ts';
import { identityOf, keepShortcut, shortcutFile, type Links } from './start-menu.ts';

// LUDYN's Windows notifications. Electron's Notification is touched only here, and only once LUDYN's own Start menu
// shortcut is right (start-menu.ts says why).

const identity = identityOf({ packaged: app.isPackaged, testPackage: TEST_PACKAGE, execPath: process.execPath });

/** Before the app is ready: who this program is to Windows. */
export function tellWindowsWhoThisIs(): void {
  app.setAppUserModelId(identity.appId);
  if (identity.name) app.setToastActivatorCLSID(identity.clsid);
}

const links: Links = {
  exists: existsSync,
  read: (file) => shell.readShortcutLink(file),
  write: (file, link, operation) => {
    mkdirSync(path.dirname(file), { recursive: true });
    return shell.writeShortcutLink(file, operation, link);
  },
};

let ready = false;

/** Once, as LUDYN starts. `ownProfile`: started with --profile, so nothing is written to the user's Start menu. */
export function prepareToasts(ownProfile: boolean): void {
  if (!identity.name) return;
  const exe = process.execPath;
  ready = keepShortcut(
    links,
    shortcutFile(app.getPath('appData'), identity.name),
    {
      target: exe,
      cwd: path.dirname(exe),
      // A development run's Electron needs to be told which LUDYN.
      ...(app.isPackaged ? {} : { args: `"${app.getAppPath()}"` }),
      description: identity.name,
      icon: exe,
      iconIndex: 0,
      appUserModelId: identity.appId,
      toastActivatorClsid: identity.clsid,
    },
    !ownProfile,
  );
}

/** Shows nothing: says so on `app` instead, so the smokes can follow a call without a notification or a shortcut. */
class SilentToast extends EventEmitter {
  readonly title: string;
  readonly body: string;
  readonly actions: Electron.NotificationAction[];
  constructor(options: Electron.NotificationConstructorOptions) {
    super();
    this.title = options.title ?? '';
    this.body = options.body ?? '';
    this.actions = options.actions ?? [];
  }
  show(): void {
    (app as EventEmitter).emit('ludyn-toast-shown', this);
  }
  close(): void {
    (app as EventEmitter).emit('ludyn-toast-closed', this);
  }
}

export type Toast = EventEmitter & { show(): void; close(): void };

/** Null when this LUDYN cannot show one. */
export function makeToast(options: Electron.NotificationConstructorOptions): Toast | null {
  if (ready && Notification.isSupported()) return new Notification({ ...options, icon: path.join(app.getAppPath(), 'assets/branding/icon.png') });
  return DEV_SWITCHES && !app.isPackaged ? new SilentToast(options) : null;
}
