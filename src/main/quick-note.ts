import path from 'node:path';
import { BrowserWindow, globalShortcut, ipcMain, screen } from 'electron';
import { asGlobalAccelerator } from '../shared/key-binding.ts';
import type { ApiAccess } from '../shared/shell-api.ts';
import { SHELL_CHANNELS } from '../shared/shell-api.ts';

// A drawer note from any program (ability three). The key brings up a small borderless window
// with one line to type in; Enter puts the line in the drawer and the window goes away, so the
// program the user was in has the keyboard again. LUDYN's main window is not brought forward.

let window: BrowserWindow | null = null;
let registered: string | null = null;

export interface QuickNoteOptions {
  pageUrl: string;
  access(): ApiAccess | null;
  language(): string;
}

function open(options: QuickNoteOptions): void {
  if (window && !window.isDestroyed()) {
    window.focus();
    return;
  }
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = 520;
  const height = 64;
  window = new BrowserWindow({
    x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
    y: Math.round(display.workArea.y + display.workArea.height * 0.28),
    width,
    height,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    show: false,
    backgroundColor: '#fbf6ec',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  const shown = window;
  shown.once('ready-to-show', () => {
    shown.show();
    shown.focus();
  });
  // Clicking elsewhere puts it away, like any small box that pops up. Only once it has had the
  // keyboard: Windows does not always let a new window take the focus straight away, and a box
  // that closed before the user could type in it would be lost.
  let hadFocus = false;
  shown.on('focus', () => {
    hadFocus = true;
  });
  shown.on('blur', () => {
    if (hadFocus && !shown.isDestroyed()) shown.close();
  });
  shown.on('closed', () => {
    if (window === shown) window = null;
  });
  void shown.loadURL(`${options.pageUrl}?language=${encodeURIComponent(options.language())}`);
}

export function registerQuickNote(options: QuickNoteOptions, fromMainWindow: (event: Electron.IpcMainInvokeEvent) => boolean): void {
  const fromNoteWindow = (event: Electron.IpcMainInvokeEvent) => window !== null && !window.isDestroyed() && event.sender === window.webContents;

  ipcMain.handle(SHELL_CHANNELS.noteSave, async (event, text: unknown) => {
    if (!fromNoteWindow(event)) throw new Error('Not available.');
    const access = options.access();
    const line = typeof text === 'string' ? text.trim() : '';
    if (access && line !== '') {
      await fetch(`${access.baseUrl}/drawer`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: line, parse: true }),
      });
    }
    window?.close();
  });

  ipcMain.handle(SHELL_CHANNELS.noteCancel, (event) => {
    if (!fromNoteWindow(event)) throw new Error('Not available.');
    window?.close();
  });

  ipcMain.handle(SHELL_CHANNELS.setDrawerKey, (event, binding: unknown) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    if (registered) globalShortcut.unregister(registered);
    registered = null;
    if (typeof binding !== 'string' || binding === '') return 'none';
    const accelerator = asGlobalAccelerator(binding);
    if (accelerator === null) return 'unusable';
    let ok = false;
    try {
      ok = globalShortcut.register(accelerator, () => open(options));
    } catch {
      return 'unusable';
    }
    if (!ok) return 'taken';
    registered = accelerator;
    return 'ok';
  });

  // For the smoke test and the development panel: open the box as the key would.
  ipcMain.handle(SHELL_CHANNELS.openQuickNote, (event) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    open(options);
  });
}
