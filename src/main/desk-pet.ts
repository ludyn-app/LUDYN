import path from 'node:path';
import { BrowserWindow, ipcMain, Menu, screen } from 'electron';
import type { DeskPetSpot, Workspace } from '../shared/api-types.ts';
import type { ApiAccess, DeskPetMenuItem } from '../shared/shell-api.ts';
import { SHELL_CHANNELS } from '../shared/shell-api.ts';
import { PowerShellFullscreenWatch, type FullscreenWatch } from './fullscreen-watch.ts';

// The desk pet (桌寵). A small window of its own that stays on the desktop. It shows the 3D office of one project: the
// one in front in the main window, or, with none in front, the one that needs the user most. The rules it keeps:
// - it never takes the keyboard and never brings the main window forward by itself: the window cannot be focused at
//   all (focusable: false) and is shown without activating; only a click of the user's on a member goes there;
// - it shows and goes, nothing else: no answering, approving or sending, and nothing it does writes to a terminal;
// - transparent parts let the mouse through; it hides while the window in front is full screen (the FullscreenWatch
//   layer) and comes back after; its place, size and whether it is a light are remembered.

const LIGHT = 44;
// The office's width range for the wheel and the edge (280 to 720 px); its height follows the width.
const MIN_WIDTH = 280;
const MAX_WIDTH = 720;
const DEFAULT = { width: 420, height: 286 };
const MARGIN = 16;

export interface DeskPetOptions {
  pageUrl: string;
  language(): string;
  access(): ApiAccess | null;
  mainWindow(): BrowserWindow | null;
  showMainWindow(): void;
  /** The test tools of a development build: the page may show its preview of looks, and the full-screen answer can be pretended. */
  testTools: boolean;
  /** The full-screen layer; replaceable. */
  makeWatch?(): FullscreenWatch;
}

async function workspace(access: ApiAccess, method: 'GET' | 'PATCH', body?: unknown): Promise<Workspace | null> {
  try {
    const response = await fetch(`${access.baseUrl}/workspace`, {
      method,
      headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.ok ? ((await response.json()) as Workspace) : null;
  } catch {
    return null;
  }
}

/** The middle of the place is on a connected screen's usable area (a screen unplugged since: no). */
function reachable(spot: DeskPetSpot): boolean {
  const point = { x: Math.round(spot.x + spot.width / 2), y: Math.round(spot.y + spot.height / 2) };
  const { workArea } = screen.getDisplayNearestPoint(point);
  return point.x >= workArea.x && point.x < workArea.x + workArea.width && point.y >= workArea.y && point.y < workArea.y + workArea.height;
}

/** Bottom right of the main screen, just above the taskbar. */
function defaultSpot(): DeskPetSpot {
  const { workArea } = screen.getPrimaryDisplay();
  return { x: workArea.x + workArea.width - DEFAULT.width - MARGIN, y: workArea.y + workArea.height - DEFAULT.height - MARGIN, ...DEFAULT, light: false };
}

export class DeskPet {
  #o: DeskPetOptions;
  #window: BrowserWindow | null = null;
  /** The open size and place (also while it is a light: the light sits at its bottom right). */
  #spot: DeskPetSpot = defaultSpot();
  #watch: FullscreenWatch | null = null;
  #fullscreen = false;
  /** The project in front in the main window; told to the page when it opens and whenever it changes. */
  #front: string | null = null;

  constructor(options: DeskPetOptions) {
    this.#o = options;
  }

  get isOpen(): boolean {
    return this.#window !== null && !this.#window.isDestroyed();
  }

  /** The pet window's process id, for measurements. */
  get window(): BrowserWindow | null {
    return this.isOpen ? this.#window : null;
  }

  #bounds(): Electron.Rectangle {
    const spot = this.#spot;
    return spot.light ? { x: spot.x + spot.width - LIGHT, y: spot.y + spot.height - LIGHT, width: LIGHT, height: LIGHT } : { x: spot.x, y: spot.y, width: spot.width, height: spot.height };
  }

  #save(): void {
    const access = this.#o.access();
    if (access) void workspace(access, 'PATCH', { deskPet: this.#spot });
  }

  #tellMain(open: boolean): void {
    const main = this.#o.mainWindow();
    if (main && !main.isDestroyed()) main.webContents.send(SHELL_CHANNELS.deskPetOpened, open);
  }

  /** Shown or hidden for the full-screen answer; never activated. */
  #applyFullscreen(full: boolean): void {
    this.#fullscreen = full;
    const window = this.window;
    if (!window) return;
    if (full) window.hide();
    else if (!window.isVisible()) window.showInactive();
  }

  async open(): Promise<void> {
    if (this.isOpen) return;
    const access = this.#o.access();
    const saved = access ? ((await workspace(access, 'GET'))?.deskPet ?? null) : null;
    this.#spot = saved && reachable(saved) ? saved : saved ? { ...defaultSpot(), light: saved.light } : defaultSpot();
    const window = new BrowserWindow({
      ...this.#bounds(),
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      title: 'LUDYN',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    this.#window = window;
    window.setIgnoreMouseEvents(true, { forward: true });
    window.once('ready-to-show', () => {
      if (!this.#fullscreen) window.showInactive();
      window.webContents.send(SHELL_CHANNELS.deskPetLight, this.#spot.light);
      window.webContents.send(SHELL_CHANNELS.deskPetFront, this.#front);
    });
    window.on('closed', () => {
      if (this.#window === window) this.#window = null;
      this.#watch?.stop();
      this.#watch = null;
      this.#fullscreen = false;
      this.#tellMain(false);
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    const query = new URLSearchParams({ language: this.#o.language(), ...(this.#o.testTools ? { testTools: '1' } : {}) });
    void window.loadURL(`${this.#o.pageUrl}?${query.toString()}`);
    // The full-screen layer runs only while the pet is open.
    this.#watch = (this.#o.makeWatch ?? (() => new PowerShellFullscreenWatch()))();
    this.#watch.start((full) => this.#applyFullscreen(full));
    this.#tellMain(true);
  }

  close(): void {
    const window = this.window;
    if (!window) return;
    this.#save();
    window.close();
  }

  async toggle(): Promise<void> {
    if (this.isOpen) this.close();
    else await this.open();
  }

  /** Ends everything it started (LUDYN is closing): the window and the watch's child. */
  end(): void {
    this.#watch?.stop();
    this.#watch = null;
    const window = this.window;
    if (window) window.destroy();
  }

  register(fromMainWindow: (event: Electron.IpcMainInvokeEvent) => boolean): void {
    const fromPet = (event: Electron.IpcMainInvokeEvent) => this.window !== null && event.sender === this.window.webContents;
    const pet = (event: Electron.IpcMainInvokeEvent) => {
      if (!fromPet(event)) throw new Error('Not available.');
      return this.window!;
    };

    ipcMain.handle(SHELL_CHANNELS.deskPetToggle, (event) => {
      if (!fromMainWindow(event)) throw new Error('Not available.');
      return this.toggle();
    });
    ipcMain.handle(SHELL_CHANNELS.deskPetTestFullscreen, (event, full: unknown) => {
      if (!fromMainWindow(event) || !this.#o.testTools) throw new Error('Not available.');
      this.#applyFullscreen(full === true);
    });

    // The user clicked a member: the only way the pet ever brings the main window forward.
    ipcMain.handle(SHELL_CHANNELS.deskPetGo, (event, place: unknown) => {
      pet(event);
      const value = place as { projectId?: unknown; memberId?: unknown } | null;
      if (!value || typeof value.projectId !== 'string' || typeof value.memberId !== 'string') throw new Error('Bad arguments.');
      this.#o.showMainWindow();
      const main = this.#o.mainWindow();
      if (main && !main.isDestroyed()) main.webContents.send(SHELL_CHANNELS.deskPetWent, { projectId: value.projectId, memberId: value.memberId });
    });

    // Taller with more members, its bottom edge staying put, at most half the work area (the revision 1).
    ipcMain.handle(SHELL_CHANNELS.deskPetFit, (event, height: unknown) => {
      const window = pet(event);
      if (typeof height !== 'number' || !Number.isFinite(height) || this.#spot.light) return;
      const { workArea } = screen.getDisplayMatching(window.getBounds());
      const next = Math.round(Math.max(60, Math.min(height, workArea.height / 2)));
      if (next === this.#spot.height) return;
      const bottom = this.#spot.y + this.#spot.height;
      this.#spot = { ...this.#spot, y: Math.max(workArea.y, bottom - next), height: next };
      window.setBounds(this.#bounds());
    });

    ipcMain.handle(SHELL_CHANNELS.deskPetMoveBy, (event, dx: unknown, dy: unknown) => {
      const window = pet(event);
      if (typeof dx !== 'number' || typeof dy !== 'number') return;
      this.#spot = { ...this.#spot, x: Math.round(this.#spot.x + dx), y: Math.round(this.#spot.y + dy) };
      window.setBounds(this.#bounds());
    });

    // Wider to the left by dragging the left edge; the right edge stays.
    ipcMain.handle(SHELL_CHANNELS.deskPetResizeBy, (event, dx: unknown) => {
      const window = pet(event);
      if (typeof dx !== 'number' || this.#spot.light) return;
      const { workArea } = screen.getDisplayMatching(window.getBounds());
      const width = Math.round(Math.max(MIN_WIDTH, Math.min(this.#spot.width - dx, MAX_WIDTH, workArea.width * 0.8)));
      const right = this.#spot.x + this.#spot.width;
      this.#spot = { ...this.#spot, x: right - width, width };
      window.setBounds(this.#bounds());
    });

    // The main window says which project is in front; the pet follows it.
    ipcMain.handle(SHELL_CHANNELS.deskPetFront, (event, projectId: unknown) => {
      if (!fromMainWindow(event)) throw new Error('Not available.');
      this.#front = typeof projectId === 'string' ? projectId : null;
      const window = this.window;
      if (window) window.webContents.send(SHELL_CHANNELS.deskPetFront, this.#front);
    });

    // The right-click menu, drawn by the system so it is not cut off by the small window; the page gives the words.
    ipcMain.handle(SHELL_CHANNELS.deskPetMenu, (event, items: unknown) => {
      const window = pet(event);
      if (!Array.isArray(items)) throw new Error('Bad arguments.');
      return new Promise<string | null>((resolve) => {
        let chosen: string | null = null;
        const template = (items as DeskPetMenuItem[]).slice(0, 20).map((item): Electron.MenuItemConstructorOptions => {
          if (item.kind === 'separator') return { type: 'separator' };
          if (item.kind === 'heading') return { label: String(item.label), enabled: false };
          const id = String(item.id);
          return { label: String(item.label), type: item.checked === undefined ? 'normal' : 'checkbox', checked: item.checked === true, click: () => (chosen = id) };
        });
        Menu.buildFromTemplate(template).popup({ window, callback: () => setImmediate(() => resolve(chosen)) });
      });
    });

    ipcMain.handle(SHELL_CHANNELS.deskPetDragEnd, (event) => {
      pet(event);
      this.#save();
    });

    ipcMain.handle(SHELL_CHANNELS.deskPetLight, (event, light: unknown) => {
      const window = pet(event);
      this.#spot = { ...this.#spot, light: light === true };
      window.setBounds(this.#bounds());
      window.webContents.send(SHELL_CHANNELS.deskPetLight, this.#spot.light);
      this.#save();
    });

    ipcMain.handle(SHELL_CHANNELS.deskPetClose, (event) => {
      pet(event);
      this.close();
    });

    ipcMain.handle(SHELL_CHANNELS.deskPetSolid, (event, solid: unknown) => {
      const window = pet(event);
      window.setIgnoreMouseEvents(solid !== true, { forward: true });
    });
  }

  /** For the API access check in main: whether this call came from the pet's page. */
  isPetSender(sender: Electron.WebContents): boolean {
    return this.window !== null && sender === this.window.webContents;
  }
}
