import os from 'node:os';
import path from 'node:path';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, shell } from 'electron';
import { closingLog, noteStillThere, startClosingLog } from '../core/closing-log.ts';
import { placesIn, PROFILE_SWITCH, resolveProfile } from '../core/config.ts';
import { makeToast, prepareToasts, tellWindowsWhoThisIs, type Toast } from './call-toast.ts';
import { asGlobalAccelerator } from '../shared/key-binding.ts';
import { SHELL_CHANNELS, type Call, type CallAnswer } from '../shared/shell-api.ts';
import { CoreHost, type CoreHostOptions } from './core-host.ts';
import { openDeviceKeys } from './device-keys.ts';
import { UnlockKey } from './unlock-key.ts';
import { windowsLock } from './windows-lock.ts';
import type { LastWindowSpot } from '../shared/api-types.ts';
import { registerSchemes, resolveRendererSource } from './renderer-source.ts';
import { CLOSING_NOTICE_AFTER_MS, pageSaved, showClosingNotice } from './closing-notice.ts';
import { registerQuickNote } from './quick-note.ts';
import { DeskPet } from './desk-pet.ts';
import { DEV_KEYS, DEV_SWITCHES, FEEDBACK_URL, MAILBOX_URL, RELEASES, TEST_GITHUB, TEST_PACKAGE, UPDATE_PUBLIC_KEY } from './build-constants.ts';
import { formalMailboxUrl } from '../core/phone/mailbox.ts';
import { extensionFolderFor } from './extension-folder.ts';
import type { UpdateConfig } from '../core/update/update.ts';
import { startApplyHelper } from './update-apply.ts';
import { secretVault } from './secret-vault.ts';
import { PlayWindowHost } from './play-window.ts';
import { putOver } from './window-picture.ts';
import { mkdirSync, renameSync, writeFileSync as writeFileNow } from 'node:fs';
import { askForScreenRegion, registerCaptureChannels } from './screen-capture.ts';
import { htmlToPdf } from './save-pdf.ts';
import { drawSvg } from './draw-svg.ts';
import { runInRoom } from './sim-room.ts';
import { startFailureWords } from './start-failure.ts';
import { loadPlacement, placementWritten, trackPlacement } from './last-window-spot.ts';
import { ART_MODEL_EXTENSIONS, CLIP_HTML_MAX, sourceOfClipboardHtml } from '../shared/art-paste.ts';
import { BROWSER_GATE_PORT } from '../shared/browser-ext.ts';

// The developer's key for fetching fix notes 回報 is on the developer's computer only, in the user's own environment. It is
// taken out of this process's before anything is started, so no member's CLI and no other program gets it; only core is
// told (feedback() below). Never logged.
const feedbackKey = process.env['LUDYN_FEEDBACK_KEY'] ?? '';
delete process.env['LUDYN_FEEDBACK_KEY'];

// The update test package has a name and id of its own; it is never released.
app.setName(TEST_PACKAGE ? 'LUDYN-UPDATE-TEST' : 'LUDYN');
tellWindowsWhoThisIs();

// Everything LUDYN stores is in one profile folder (core/config.ts says what is in it and why
// it is under %LOCALAPPDATA%). `--profile=<folder>` on the command line chooses another one.
// The browser engine's files go in a subfolder.
const home = resolveProfile(process.argv, process.env['LOCALAPPDATA'] ?? path.join(os.homedir(), 'AppData', 'Local'));
app.setPath('userData', home);
app.setPath('sessionData', placesIn(home).browserDir);
/** What opens the keys and secrets LUDYN locks: looked at here, before Electron is ready and may write its own. */
const unlockKey = new UnlockKey(home);

registerSchemes();
// The spell checker may fetch dictionaries from the network by itself: off in every session there will be, and in every
// window's own webPreferences too (tests/main/spellcheck.test.ts).
app.on('session-created', (session) => session.setSpellCheckerEnabled(false));

let mainWindow: BrowserWindow | null = null;
// The play window's pages: made once core is up, since every page action goes through core.
let playHost: PlayWindowHost | null = null;
let playPorts: number[] = [];
let coreHost: CoreHost | null = null;
let quitting = false;
let deskPet: DeskPet | null = null;

/**
 * Where a development build run unpackaged saves without asking (the test save folder from the environment): the
 * smokes cannot press the system's save dialog. Gone from a formal build (DEV_KEYS false; scripts/check-formal-build.mjs).
 */
function testSavePath(suggestedName: string): string | null {
  if (DEV_KEYS && !app.isPackaged) {
    const folder = process.env['LUDYN_TEST_SAVE_DIR'];
    if (folder) return path.join(folder, path.basename(suggestedName));
  }
  return null;
}

/**
 * The browser extension's entrance port: fixed. Only a development build run unpackaged may move it (smokes, so a LUDYN
 * already open keeps its own); gone from a formal build (DEV_SWITCHES false; scripts/check-formal-build.mjs).
 */
function browserGatePort(): number {
  if (DEV_SWITCHES && !app.isPackaged) {
    const port = process.env['LUDYN_TEST_BROWSER_GATE_PORT'] ?? '';
    if (/^\d{4,5}$/.test(port)) return Number(port);
  }
  return BROWSER_GATE_PORT;
}

/**
 * The phone's mailbox: the product's one, built in (empty until the mailbox is deployed). A development build run
 * unpackaged may point at a local fake mailbox instead (smokes, scripts/phone-smoke.mjs); gone from a formal build
 * (DEV_SWITCHES false; scripts/check-formal-build.mjs).
 */
function phoneMailbox(): string {
  if (DEV_SWITCHES && !app.isPackaged) {
    const url = process.env['LUDYN_TEST_MAILBOX'] ?? '';
    if (/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(url)) return url;
  }
  // https only: a build made with any other address has no phone, rather than send keys in the clear.
  const url = formalMailboxUrl(MAILBOX_URL);
  if (url === '' && MAILBOX_URL !== '') console.error('[main] the phone is off: the built-in mailbox address is not https');
  return url;
}

/**
 * Where fix notes 回報 are sent (docs/api/feedback.md): the address built in, https only; none, and nothing is ever sent.
 * A development build run unpackaged may point at the service on this computer instead (scripts/smoke-feedback.mjs).
 */
function feedback(): NonNullable<CoreHostOptions['feedback']> | null {
  if (DEV_SWITCHES && !app.isPackaged) {
    const url = process.env['LUDYN_TEST_FEEDBACK_URL'] ?? '';
    const every = Number(process.env['LUDYN_TEST_FEEDBACK_EVERY_MS'] ?? '');
    if (/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(url)) return { url, key: feedbackKey, ...(every > 0 ? { devEveryMs: every } : {}) };
  }
  const url = formalMailboxUrl(FEEDBACK_URL);
  return url === '' ? null : { url, key: feedbackKey };
}

/**
 * A stand-in for Tripo on this computer, for scripts/smoke-assets.mjs: only a development build run unpackaged takes one,
 * and only on 127.0.0.1 (gone from a formal build, like the mailbox above).
 */
function tripoStandIn(): string | null {
  if (DEV_SWITCHES && !app.isPackaged) {
    const url = process.env['LUDYN_TEST_TRIPO'] ?? '';
    if (/^http:\/\/127\.0\.0\.1:\d{2,5}\/v3$/.test(url)) return url;
  }
  return null;
}

/**
 * What answers for the world outside in the smokes: a file for the market's sources, one for robots.txt, one that says
 * whether a repository is public, and a program in
 * place of the Unity CLI ({ command, prefix }, with the test tools only). As above, only in a development build.
 */
function outsideStandIns(): Pick<CoreHostOptions, 'marketStandIn' | 'robotsStandIn' | 'publicRepoStandIn' | 'unityCli'> {
  if (DEV_SWITCHES && !app.isPackaged) {
    const env = process.env;
    return {
      ...(env['LUDYN_MARKET_FIXTURE'] ? { marketStandIn: env['LUDYN_MARKET_FIXTURE'] } : {}),
      ...(env['LUDYN_ROBOTS_FIXTURE'] ? { robotsStandIn: env['LUDYN_ROBOTS_FIXTURE'] } : {}),
      ...(env['LUDYN_PUBLIC_REPO_FIXTURE'] ? { publicRepoStandIn: env['LUDYN_PUBLIC_REPO_FIXTURE'] } : {}),
      ...(env['LUDYN_TEST_TOOLS'] === '1' && env['LUDYN_UNITY_FIXTURE'] ? { unityCli: JSON.parse(env['LUDYN_UNITY_FIXTURE']) } : {}),
    };
  }
  return {};
}

async function askWhereToSave(window: BrowserWindow, suggestedName: string, inFolder?: string): Promise<string | null> {
  const result = await dialog.showSaveDialog(window, { defaultPath: inFolder ? path.join(inFolder, path.basename(suggestedName)) : path.basename(suggestedName) });
  return result.canceled || !result.filePath ? null : result.filePath;
}

/** A stand-in for GitHub on this computer, and only there: the tests' key is never taken to the real one. */
const releasesAt = (address: string) => `${address}/test/LUDYN/releases`;
const onThisComputer = (address: string | undefined): address is string => /^http:\/\/127\.0\.0\.1:\d+$/.test(address ?? '');

/**
 * Updating LUDYN itself: the update key and where the new versions are, built in. A development build run unpackaged
 * may take a test key with a stand-in for GitHub, and quicker checks, from the environment (gone from a formal build).
 */
function updateConfig(): UpdateConfig {
  const config: UpdateConfig = { publicKey: UPDATE_PUBLIC_KEY, releases: RELEASES, appVersion: app.getVersion(), electronVersion: process.versions.electron ?? '0', canApply: app.isPackaged };
  if (DEV_KEYS && !app.isPackaged) {
    const env = process.env;
    const at = env['LUDYN_TEST_UPDATE_GITHUB'];
    if (onThisComputer(at) && env['LUDYN_TEST_UPDATE_PUBLIC_KEY']) {
      config.publicKey = env['LUDYN_TEST_UPDATE_PUBLIC_KEY'];
      config.releases = releasesAt(at);
    }
    if (env['LUDYN_TEST_UPDATE_FIRST_MS']) config.devFirstCheckMs = Number(env['LUDYN_TEST_UPDATE_FIRST_MS']);
    // The smoke presses "Restart and update" in a development run: core goes as far as the backup and closing; with no
    // install to swap, main then only closes (the swap itself: scripts/smoke-update-swap.mjs on a test package).
    if (env['LUDYN_TEST_UPDATE_CAN_APPLY'] === '1') config.canApply = true;
  }
  // The test package asks its test's stand-in, soon after starting so the test does not wait a minute.
  if (TEST_PACKAGE) {
    config.devFirstCheckMs = 3000;
    if (onThisComputer(TEST_GITHUB)) config.releases = releasesAt(TEST_GITHUB);
    else config.publicKey = '';
  }
  return config;
}

/** The update to apply once LUDYN has closed ("Restart and update"). */
let pendingUpdate: { version: string; zip: string } | null = null;

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** Main windows whose closing already waited for their page. */
const closeAsked = new WeakSet<BrowserWindow>();

function createMainWindow(url: string, placement: LastWindowSpot | null): BrowserWindow {
  const window = new BrowserWindow({
    width: placement?.width ?? 1280,
    height: placement?.height ?? 820,
    ...(placement ? { x: placement.x, y: placement.y } : {}),
    minWidth: 860,
    minHeight: 540,
    show: false,
    title: 'LUDYN',
    // No Windows title bar and no menu bar (they break the look): LUDYN's own 44 px petrol top bar is the title bar.
    // The minimise, maximise and close buttons stay Windows' own (snap layouts keep working), drawn over the top
    // bar's right end in its colours.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#183b3e', symbolColor: '#fbf6ec', height: 44 },
    autoHideMenuBar: true,
    backgroundColor: '#183b3e',
    // A packaged build takes its icon from the executable.
    icon: app.isPackaged ? undefined : path.join(app.getAppPath(), 'assets/branding/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  window.once('ready-to-show', () => {
    if (placement?.maximized) window.maximize();
    window.show();
  });
  window.on('focus', () => window.flashFrame(false));
  // Closing waits (at most WINDOW_CLOSE_WAIT_MS) for the page to send what it has not saved yet.
  window.on('close', (event) => {
    // Quitting asks the page in before-quit, before core stops; a window closing then goes straight on.
    if (quitting || closeAsked.has(window)) return;
    event.preventDefault();
    closeAsked.add(window);
    void pageSaved(window).then(() => {
      if (!window.isDestroyed()) window.close();
    });
  });
  // Whether the window can be seen, for work that only matters while it can (the Git page's reads).
  const tellShown = (shown: boolean) => {
    if (!window.isDestroyed()) window.webContents.send(SHELL_CHANNELS.windowShown, shown);
  };
  window.on('minimize', () => tellShown(false));
  window.on('hide', () => tellShown(false));
  window.on('restore', () => tellShown(true));
  window.on('show', () => tellShown(true));
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
    // The desk pet does not keep LUDYN open on its own.
    deskPet?.end();
  });

  // The window only ever shows LUDYN's own page. Links open in the system browser.
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  // The window crashed or its page loads again (a reload): a pairing code shown in its dialog must not outlive the
  // dialog, so core ends it.
  window.webContents.on('render-process-gone', () => coreHost?.send({ type: 'window.reset' }));
  window.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) coreHost?.send({ type: 'window.reset' });
  });
  window.webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== new URL(url).origin) event.preventDefault();
  });

  void window.loadURL(url);
  return window;
}

/** Text files the user may pick for import: settings exports are small. */
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

function registerShellAbilities(captureUrl: string, noteUrl: string, petUrl: string): void {
  const fromMainWindow = (event: Electron.IpcMainInvokeEvent) =>
    mainWindow !== null && event.sender === mainWindow.webContents;

  // The play window: only the main window places tabs, opens the boss's own and leaves for a browser.
  const play = (event: Electron.IpcMainInvokeEvent) => {
    if (!fromMainWindow(event) || !playHost) throw new Error('Not available.');
    return playHost;
  };
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  ipcMain.handle(SHELL_CHANNELS.playLayout, (event, layout: { projectId?: unknown; tabId?: unknown; bounds?: unknown; visible?: unknown }) => {
    const bounds = layout?.bounds as { x: number; y: number; width: number; height: number } | null;
    const good = bounds !== null && typeof bounds === 'object' && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite((bounds as Record<string, unknown>)[key]));
    play(event).layout({ tabId: text(layout?.tabId) || null, bounds: good ? bounds : null, visible: layout?.visible === true }, text(layout?.projectId) || null);
  });
  ipcMain.handle(SHELL_CHANNELS.playOpenBossTab, (event, url: unknown) => play(event).openBossTab(text(url)));
  ipcMain.handle(SHELL_CHANNELS.playGoBoss, (event, tabId: unknown, url: unknown) => play(event).goBoss(text(tabId), text(url)));
  ipcMain.handle(SHELL_CHANNELS.playCloseBossTab, (event, tabId: unknown) => {
    if (text(tabId).startsWith('boss-')) play(event).close(text(tabId));
  });
  ipcMain.handle(SHELL_CHANNELS.playAnswerAuth, (event, requestId: unknown, answer: unknown) => {
    const given = answer as { user?: unknown; password?: unknown } | null;
    play(event).answerAuth(text(requestId), given && typeof given === 'object' ? { user: text(given.user), password: text(given.password) } : null);
  });
  ipcMain.handle(SHELL_CHANNELS.playBossTabs, (event) => play(event).bossTabs());
  ipcMain.handle(SHELL_CHANNELS.playOpenExternal, (event, tabId: unknown) => play(event).openExternal(text(tabId)));
  ipcMain.handle(SHELL_CHANNELS.playSetViewport, (event, tabId: unknown, preset: unknown) => play(event).setViewport(text(tabId), text(preset)));
  // Art references, second version: the context menu's words, and what the pin pane needs (only for the window's own page).
  ipcMain.handle(SHELL_CHANNELS.playSetPinLabel, (event, label: unknown) => play(event).setPinLabel(text(label)));
  ipcMain.handle(SHELL_CHANNELS.playPinFacts, (event, tabId: unknown, src: unknown) => play(event).pinFacts(text(tabId), typeof src === 'string' && src !== '' ? src : null));

  ipcMain.handle(SHELL_CHANNELS.getApiAccess, (event) => {
    // The main window, and the desk pet (it reads the same data; it never writes to a terminal).
    if ((!fromMainWindow(event) && !deskPet?.isPetSender(event.sender)) || !coreHost) throw new Error('Not available.');
    return coreHost.access;
  });

  ipcMain.handle(SHELL_CHANNELS.askForFolder, async (event) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle(SHELL_CHANNELS.askToSaveText, async (event, suggestedName: unknown, content: unknown) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    if (typeof suggestedName !== 'string' || typeof content !== 'string') throw new Error('Bad arguments.');
    const file = testSavePath(suggestedName) ?? (await askWhereToSave(mainWindow, suggestedName));
    if (!file) return false;
    await writeFile(file, content, 'utf8');
    return true;
  });

  ipcMain.handle(SHELL_CHANNELS.askToSaveTextAt, async (event, suggestedName: unknown, content: unknown) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    if (typeof suggestedName !== 'string' || typeof content !== 'string') throw new Error('Bad arguments.');
    // Offered in Documents, not wherever the dialog was last: the exported stamps name members, quests and files, and
    // are meant to stay out of the project and its git (evidence-gap.md).
    const file = testSavePath(suggestedName) ?? (await askWhereToSave(mainWindow, suggestedName, app.getPath('documents')));
    if (!file) return null;
    await writeFile(file, content, 'utf8');
    return file;
  });

  // The napkin's PNG export: a PNG only, judged by its first bytes.
  ipcMain.handle(SHELL_CHANNELS.askToSavePng, async (event, suggestedName: unknown, base64: unknown) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    if (typeof suggestedName !== 'string' || typeof base64 !== 'string') throw new Error('Bad arguments.');
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Not a PNG.');
    const file = testSavePath(suggestedName) ?? (await askWhereToSave(mainWindow, suggestedName));
    if (!file) return false;
    await writeFile(file, bytes);
    return true;
  });

  // The design doc as PDF. Asked where to save first, so nothing is drawn when the user cancels; then the HTML is
  // drawn in a hidden window and printed (save-pdf.ts).
  ipcMain.handle(SHELL_CHANNELS.askToSavePdf, async (event, suggestedName: unknown, html: unknown) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    if (typeof suggestedName !== 'string' || typeof html !== 'string') throw new Error('Bad arguments.');
    const file = testSavePath(suggestedName) ?? (await askWhereToSave(mainWindow, suggestedName));
    if (!file) return false;
    await writeFile(file, await htmlToPdf(html));
    return true;
  });

  // The design doc's "⋯" → 在檔案總管打開資料夾: only a folder that exists, opened by the system (never a file, so
  // nothing is run).
  ipcMain.handle(SHELL_CHANNELS.showFolder, async (event, folder: unknown) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) return false;
    const found = await stat(folder).catch(() => null);
    if (!found?.isDirectory()) return false;
    return (await shell.openPath(folder)) === '';
  });

  // The GDD's 在 Obsidian 開啟: only a folder or an .md file that exists, handed to Obsidian through its public address;
  // LUDYN installs nothing and writes no Obsidian settings. No program for obsidian:// → false.
  ipcMain.handle(SHELL_CHANNELS.openInObsidian, async (event, target: unknown) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    if (typeof target !== 'string' || !path.isAbsolute(target)) return false;
    const found = await stat(target).catch(() => null);
    if (!found || !(found.isDirectory() || (found.isFile() && target.toLowerCase().endsWith('.md')))) return false;
    if (app.getApplicationNameForProtocol('obsidian://') === '') return false;
    await shell.openExternal(`obsidian://open?path=${encodeURIComponent(target)}`);
    return true;
  });

  // Art references (first version): pictures and 3D files the user picks; only their paths go back, core copies them.
  ipcMain.handle(SHELL_CHANNELS.askForArtFiles, async (event) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Pictures, 3D', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', ...ART_MODEL_EXTENSIONS.map((extension) => extension.slice(1))] }] });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle(SHELL_CHANNELS.askForTextFile, async (event) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'] });
    const file = result.canceled ? undefined : result.filePaths[0];
    if (!file) return null;
    const bytes = await readFile(file);
    if (bytes.length > MAX_TEXT_FILE_BYTES) throw new Error('The file is too large.');
    return { name: path.basename(file), content: bytes.toString('utf8') };
  });

  ipcMain.handle(SHELL_CHANNELS.askForScreenRegion, (event) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    return askForScreenRegion(mainWindow, captureUrl);
  });

  // A part of the main window as it looks now (art references, batch 3: an embed viewer's angle). Only the main window
  // asks, only for a rectangle inside itself, at least 16 x 16.
  ipcMain.handle(SHELL_CHANNELS.captureRegion, async (event, rectangle: unknown) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    const box = rectangle as Record<string, unknown> | null;
    let [x, y, width, height] = ['x', 'y', 'width', 'height'].map((key) => (box && typeof box === 'object' ? Number(box[key]) : NaN)).map(Math.round) as [number, number, number, number];
    const [windowWidth, windowHeight] = mainWindow.getContentSize() as [number, number];
    // At 125% and 150% the page's own size and the window's can be a pixel apart.
    if (x + width === windowWidth + 1) width -= 1;
    if (y + height === windowHeight + 1) height -= 1;
    const whole = x === 0 && y === 0 && width >= windowWidth - 1 && height >= windowHeight - 1;
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width < 16 || height < 16 || x + width > windowWidth || y + height > windowHeight) throw new Error('The rectangle must be inside the window.');
    // The whole window (a fix note): the play window's page is a view of its own, so it is taken too and put in its place.
    const [image, playing] = await Promise.all([mainWindow.webContents.capturePage({ x, y, width, height }), whole ? (playHost?.pictureShown() ?? null) : null]);
    if (!playing || image.isEmpty()) return image.toDataURL();
    const size = image.getSize();
    const scale = size.width / width;
    const at = { x: Math.round(playing.bounds.x * scale), y: Math.round(playing.bounds.y * scale), width: Math.round(playing.bounds.width * scale), height: Math.round(playing.bounds.height * scale) };
    const page = playing.image.getSize().width === at.width && playing.image.getSize().height === at.height ? playing.image : playing.image.resize({ width: at.width, height: at.height });
    const base = { ...size, bytes: image.toBitmap() };
    putOver(base, { ...page.getSize(), bytes: page.toBitmap() }, at.x, at.y);
    return nativeImage.createFromBitmap(base.bytes, size).toDataURL();
  });

  ipcMain.handle(SHELL_CHANNELS.askForProgram, async (event) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // ---- calling the user -------------------------------------------------------------------------------------------
  // When to call, and whether LUDYN is in front, is decided in the renderer (Caller.tsx): it knows which member is on
  // screen. Here a call is only shown, replaced or withdrawn.
  const calls = new Map<string, Toast>();
  const withdraw = (id: string) => {
    calls.get(id)?.close();
    calls.delete(id);
  };

  // Art references, pasting (fourth version, 2.1): the page address in the clipboard HTML's header (Windows CF_HTML,
  // "SourceURL:"), read only when the user pastes on the art tab. Electron 44 and later: clipboard.read() in the main
  // process; a platform format with no MIME mapping comes as 'electron application/osclipboard;format="HTML Format"'
  // (official docs, api/clipboard). Whether CF_HTML is mapped to text/html instead is not said there, so both are tried;
  // only the header's SourceURL line is handed back, an http or https address, else null (the source stays unknown).
  ipcMain.handle(SHELL_CHANNELS.clipboardSource, async (event) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    if (process.platform !== 'win32') return null;
    try {
      const wanted = ['electron application/osclipboard;format="HTML Format"', 'text/html'];
      for (const item of await clipboard.read()) {
        for (const type of wanted.filter((one) => item.types.includes(one))) {
          const blob = (await item.getType(type)) as Blob;
          const found = sourceOfClipboardHtml(await blob.slice(0, CLIP_HTML_MAX).text());
          if (found) return found;
        }
      }
    } catch {
      // Unreadable: no address, never a guess.
    }
    return null;
  });

  ipcMain.handle(SHELL_CHANNELS.pasteHere, (event) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    event.sender.paste();
  });

  ipcMain.handle(SHELL_CHANNELS.isInFront, (event) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    return mainWindow.isFocused() && !mainWindow.isMinimized();
  });

  ipcMain.handle(SHELL_CHANNELS.showCall, (event, call: Call) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    const window = mainWindow;
    const id = String(call.id).slice(0, 80);
    const actions = (Array.isArray(call.actions) ? call.actions : [])
      .filter((action) => action.id === 'go' || action.id === 'break')
      .slice(0, 2);
    // The same ID is the same notification to Windows: the new one takes the old one's place.
    withdraw(id);
    const toast = makeToast({
      id,
      title: String(call.title).slice(0, 120),
      body: String(call.body).slice(0, 300),
      // The sound is LUDYN's own, played by the renderer, so its volume can be set.
      silent: true,
      actions: actions.map((action) => ({ type: 'button' as const, text: String(action.text).slice(0, 40) })),
    });
    if (!toast) return false;
    const answer = (chosen: CallAnswer) => {
      if (calls.get(id) === toast) calls.delete(id);
      if (chosen === 'go') showMainWindow();
      if (!window.isDestroyed()) window.webContents.send(SHELL_CHANNELS.callAnswered, id, chosen);
    };
    toast.on('click', () => answer('go'));
    toast.on('action', (details, index) => {
      // Older Electron hands the index as the second argument, newer in the details.
      const at = typeof index === 'number' ? index : (details as { actionIndex?: number }).actionIndex;
      const chosen = actions[at ?? 0];
      if (chosen) answer(chosen.id);
    });
    calls.set(id, toast);
    toast.show();
    return true;
  });

  ipcMain.handle(SHELL_CHANNELS.withdrawCall, (event, id: unknown) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    withdraw(String(id));
  });

  // The taskbar icon says that someone stands still, or has crashed. Never how many.
  ipcMain.handle(SHELL_CHANNELS.setTaskbarSign, (event, sign: unknown, picture: unknown, description: unknown) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    if ((sign !== 'hand' && sign !== 'fallen') || typeof picture !== 'string' || !picture.startsWith('data:image/png;base64,')) {
      mainWindow.setOverlayIcon(null, '');
    } else {
      mainWindow.setOverlayIcon(nativeImage.createFromDataURL(picture), String(description).slice(0, 80));
    }
  });

  // Flashes until the user comes back (stopped on focus, above).
  ipcMain.handle(SHELL_CHANNELS.flashTaskbar, (event) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    if (!mainWindow.isFocused() || mainWindow.isMinimized()) mainWindow.flashFrame(true);
  });

  // YOLO on: the top bar turns mint, and Windows' own buttons drawn over its right end follow (the colours of
  // tokens.css: petrol and ivory as at the start, mint and ink while YOLO is on).
  ipcMain.handle(SHELL_CHANNELS.setTitleBar, (event, look: unknown) => {
    if (!fromMainWindow(event) || !mainWindow) throw new Error('Not available.');
    mainWindow.setTitleBarOverlay(look === 'yolo' ? { color: '#6fb7ab', symbolColor: '#0d0c0b' } : { color: '#183b3e', symbolColor: '#fbf6ec' });
  });

  // ---- the roll call from other programs (part two) ------------------------------------------
  let summonKey: string | null = null;
  ipcMain.handle(SHELL_CHANNELS.setSummonKey, (event, binding: unknown) => {
    if (!fromMainWindow(event)) throw new Error('Not available.');
    if (summonKey) globalShortcut.unregister(summonKey);
    summonKey = null;
    if (typeof binding !== 'string' || binding === '') return 'none';
    const accelerator = asGlobalAccelerator(binding);
    if (accelerator === null) return 'unusable';
    let registered = false;
    try {
      registered = globalShortcut.register(accelerator, () => {
        showMainWindow();
        mainWindow?.webContents.send(SHELL_CHANNELS.summoned);
      });
    } catch {
      return 'unusable';
    }
    // Windows gives no error when another program holds the key: registering just fails.
    if (!registered) return 'taken';
    summonKey = accelerator;
    return 'ok';
  });

  deskPet = new DeskPet({
    pageUrl: petUrl,
    language: () => (app.getLocale().toLowerCase().startsWith('zh') ? 'zh-TW' : 'en'),
    access: () => coreHost?.access ?? null,
    mainWindow: () => mainWindow,
    showMainWindow,
    testTools: DEV_SWITCHES && process.env['LUDYN_TEST_TOOLS'] === '1',
  });
  deskPet.register(fromMainWindow);

  registerCaptureChannels();
  registerQuickNote(
    {
      pageUrl: noteUrl,
      access: () => coreHost?.access ?? null,
      language: () => (app.getLocale().toLowerCase().startsWith('zh') ? 'zh-TW' : 'en'),
    },
    fromMainWindow,
  );
}

async function launch(): Promise<void> {
  await app.whenReady();
  prepareToasts(process.argv.some((argument) => argument.startsWith(PROFILE_SWITCH)));
  if (app.isPackaged) Menu.setApplicationMenu(null);

  const renderer = resolveRendererSource(
    app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'],
  );

  const keys = await openDeviceKeys(home, unlockKey, windowsLock);
  if (keys === 'start-anew') {
    app.relaunch();
    app.exit(0);
    return;
  }
  // New keys are written as soon as they may be.
  void keys.kept();

  coreHost = new CoreHost({
    home,
    ...keys,
    update: updateConfig(),
    // A development run may pretend safeStorage is missing, so the smoke can show what is said then (gone from a
    // formal build).
    vault: secretVault(home, unlockKey, DEV_KEYS && !app.isPackaged && process.env['LUDYN_TEST_NO_SAFE_STORAGE'] === '1' ? { ...windowsLock, available: async () => false } : windowsLock),
    // The GDD's art thumbnails: PNG, the longer side at most 480 px; a picture nativeImage cannot read (WebP, GIF on
    // some systems) gets none.
    makeThumb: (source, target, size) => {
      const picture = nativeImage.createFromPath(source);
      if (picture.isEmpty()) return false;
      const { width, height } = picture.getSize();
      const scale = Math.min(1, size / Math.max(width, height));
      const small = scale < 1 ? picture.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }) : picture;
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileNow(`${target}.tmp`, small.toPNG());
      renameSync(`${target}.tmp`, target);
      return true;
    },
    drawSvg,
    runInRoom: (job) => runInRoom(job),
    onUpdateApply: (info) => {
      // Only an installed LUDYN swaps its files (core refuses otherwise); closing goes as it always does.
      pendingUpdate = info;
      app.quit();
    },
    allowedOrigins: [renderer.origin],
    appVersion: app.getVersion(),
    // Packaged: next to the app archive. From source: where `npm run licenses` writes them.
    resourcesDir: app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'dist', 'third-party'),
    // Packaged: beside the archive with the other unpacked files, so that an update brings them too.
    skillsBuiltinDir: path.join(app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked'), 'assets', 'skills'),
    // The browser extension's entrance: its fixed port; a run from source may move it (smokes, so a LUDYN already open
    // keeps its own). The extension folder ships beside the app archive (package-app.mjs).
    browserGate: {
      port: browserGatePort(),
      ...extensionFolderFor({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
    },
    // The phone's mailbox: none until the mailbox is deployed, unless a development run points at a fake one.
    ...(phoneMailbox() ? { phoneMailbox: phoneMailbox() } : {}),
    ...(feedback() ? { feedback: feedback()! } : {}),
    ...(tripoStandIn() ? { tripoTestBase: tripoStandIn()! } : {}),
    ...outsideStandIns(),
    onPlay: (message) => {
      // Core says its ports as it opens them, before there is a play window.
      if (message.type === 'play.ports') playPorts = message.ports;
      return playHost?.handle(message) ?? message.type === 'play.ports';
    },
    onUnexpectedExit: (code) => {
      if (quitting) return;
      dialog.showErrorBox('LUDYN', `The local service stopped unexpectedly (code ${code}).`);
      app.quit();
    },
  });

  let access;
  try {
    access = await coreHost.start();
  } catch (error) {
    dialog.showErrorBox('LUDYN', startFailureWords(error, app.getLocale().toLowerCase().startsWith('zh') ? 'zh-TW' : 'en'));
    app.exit(1);
    return;
  }

  registerShellAbilities(new URL('capture.html', renderer.url).toString(), new URL('note.html', renderer.url).toString(), new URL('pet.html', renderer.url).toString());
  rendererUrl = renderer.url;
  playHost = new PlayWindowHost({
    window: () => mainWindow,
    toCore: (message) => coreHost?.send(message),
    toScreen: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(SHELL_CHANNELS.playEvent, event);
    },
  });
  playHost.handle({ type: 'play.ports', ports: playPorts });
  mainWindow = createMainWindow(renderer.url, await loadPlacement(access));
  trackPlacement(mainWindow, access);
  // This version started: the update program waits for this file before it removes the old files.
  try {
    const updates = path.join(home, 'state', 'updates');
    mkdirSync(updates, { recursive: true });
    // Its process id first: the swap test waits for exactly this process (and nothing found by name).
    writeFileNow(path.join(updates, `started-${app.getVersion()}`), [process.pid, new Date().toISOString(), ''].join('\n'));
  } catch {
    // Not fatal: the update program then puts the old files back, and that is said in its own way.
  }
  // The update test package's own check of a swap: the version its test names closes again once started (never released).
  if (TEST_PACKAGE && process.env['LUDYN_UPDATE_TEST_QUIT_AFTER_START'] === app.getVersion()) setTimeout(() => app.quit(), 3000);
  // The setting "open the desk pet when LUDYN starts" (#48).
  void fetch(`${access.baseUrl}/settings?scope=global`, { headers: { Authorization: `Bearer ${access.token}` } })
    .then((response) => response.json() as Promise<{ items: Array<{ key: string; value: unknown }> }>)
    .then((answer) => {
      if (answer.items.some((entry) => entry.key === 'deskPet.openAtStart' && entry.value === true)) void deskPet?.open();
    })
    .catch(() => {});
}

/** Where the renderer's pages are served from, once known (the closing notice uses it). */
let rendererUrl: string | null = null;

// One LUDYN per data folder: a second launch hands over to the first and leaves.
noteStillThere(home);
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  startClosingLog(home);
  const closing = closingLog(home, {}, 'main');
  app.on('second-instance', showMainWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    closing.step('will quit');
    globalShortcut.unregisterAll();
  });
  app.on('browser-window-created', (_event, window) => window.once('closed', () => (quitting || BrowserWindow.getAllWindows().length === 0) && closing.step('window closed')));
  process.on('exit', () => closing.step('process ending'));

  app.on('before-quit', (event) => {
    if (quitting || !coreHost) return;
    // Let core close the database before the process goes away.
    event.preventDefault();
    quitting = true;
    closing.step('quitting');
    // The desk pet and its full-screen child end with LUDYN (only what LUDYN started).
    deskPet?.end();
    // The window's place, written as it closed, is stored before the database closes. Closing may still be
    // leaving shift notes: past two seconds a small window says so, so LUDYN does not look stuck.
    let notice: BrowserWindow | null = null;
    const noticeTimer = setTimeout(() => {
      if (rendererUrl) notice = showClosingNotice(new URL('closing.html', rendererUrl).toString(), app.getLocale().toLowerCase().startsWith('zh') ? 'zh-TW' : 'en');
    }, CLOSING_NOTICE_AFTER_MS);
    // What the page has not saved yet goes to core before core stops.
    void pageSaved(mainWindow)
      .then(() => (closing.step('page saved'), placementWritten()))
      .then(() => (closing.step('window place written'), coreHost!.kept()))
      .then(() => coreHost!.stop())
      .finally(async () => {
        clearTimeout(noticeTimer);
        if (notice && !notice.isDestroyed()) notice.destroy();
        // "Restart and update": the update program takes over once this process has ended.
        if (pendingUpdate && app.isPackaged) {
          await startApplyHelper({
            pid: process.pid,
            installDir: path.dirname(process.execPath),
            exe: process.execPath,
            args: process.argv.slice(1).filter((arg) => arg.startsWith('--profile=')),
            zip: pendingUpdate.zip,
            marker: path.join(home, 'state', 'updates', `started-${pendingUpdate.version}`),
            log: path.join(home, 'state', 'updates', 'apply-log.txt'),
            result: path.join(home, 'state', 'updates', `result-${pendingUpdate.version}.txt`),
          });
        }
        app.quit();
      });
  });

  void launch();
}
