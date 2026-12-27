import path from 'node:path';
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { SHELL_CHANNELS } from '../shared/shell-api.ts';

// While LUDYN closes it may still be leaving automatic shift notes. The main window is already gone by then,
// so if closing takes longer than two seconds a small borderless window says "leaving a shift note…", and it
// goes away with the process. Nothing to click: it only shows that LUDYN is not stuck.

export const CLOSING_NOTICE_AFTER_MS = 2_000;

/** How long the main window waits for its page to send what is still unsaved before it closes anyway. */
export const WINDOW_CLOSE_WAIT_MS = 3_000;

/**
 * Asks the window's page to send what is still waiting to be saved (the napkin's last strokes) and waits for its answer,
 * at most WINDOW_CLOSE_WAIT_MS. Asked once per window: closing it after that goes straight on.
 */
const asked = new WeakSet<BrowserWindow>();
export function pageSaved(window: BrowserWindow | null): Promise<void> {
  if (!window || window.isDestroyed() || asked.has(window)) return Promise.resolve();
  asked.add(window);
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      ipcMain.removeListener(SHELL_CHANNELS.closingDone, answered);
      resolve();
    };
    const answered = (event: Electron.IpcMainEvent) => {
      if (!window.isDestroyed() && event.sender === window.webContents) finish();
    };
    const timer = setTimeout(finish, WINDOW_CLOSE_WAIT_MS);
    ipcMain.on(SHELL_CHANNELS.closingDone, answered);
    window.webContents.send(SHELL_CHANNELS.closing);
  });
}

export function showClosingNotice(pageUrl: string, language: string): BrowserWindow {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = 360;
  const height = 72;
  const notice = new BrowserWindow({
    x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
    y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
    width,
    height,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    fullscreenable: false,
    show: false,
    title: 'LUDYN',
    // It has a button on the taskbar. A packaged build takes its icon from the executable.
    icon: app.isPackaged ? undefined : path.join(app.getAppPath(), 'assets/branding/icon.ico'),
    backgroundColor: '#fbf6ec',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  notice.once('ready-to-show', () => notice.showInactive());
  void notice.loadURL(`${pageUrl}?language=${encodeURIComponent(language)}`);
  return notice;
}
