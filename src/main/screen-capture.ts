import path from 'node:path';
import { BrowserWindow, desktopCapturer, ipcMain, screen, type NativeImage } from 'electron';
import { SHELL_CHANNELS } from '../shared/shell-api.ts';

// "Drag a rectangle on the screen". How it works:
// 1. LUDYN's window steps aside, so what the user wants to show is not covered by it.
// 2. The screen under the pointer is photographed once.
// 3. A borderless window covering that screen shows the photograph; the user drags on it.
// 4. The dragged part is cut out of the photograph and returned. LUDYN's window comes back.
// The user drags on a still picture, so what they outline is exactly what they get.

const SETTLE_MS = 220;

interface Capture {
  overlay: BrowserWindow;
  image: NativeImage;
  scale: number;
  finish(result: string | null): void;
}
let current: Capture | null = null;

export function registerCaptureChannels(): void {
  const fromOverlay = (event: Electron.IpcMainInvokeEvent) =>
    current !== null && !current.overlay.isDestroyed() && event.sender === current.overlay.webContents;

  ipcMain.handle(SHELL_CHANNELS.captureImage, (event) => {
    if (!fromOverlay(event)) throw new Error('Not available.');
    return current!.image.toDataURL();
  });

  ipcMain.handle(SHELL_CHANNELS.captureFinish, (event, rectangle: unknown) => {
    if (!fromOverlay(event)) throw new Error('Not available.');
    const capture = current!;
    const box = rectangle as { x: number; y: number; width: number; height: number } | null;
    if (
      box === null ||
      ![box.x, box.y, box.width, box.height].every((value) => typeof value === 'number' && Number.isFinite(value)) ||
      box.width < 4 ||
      box.height < 4
    ) {
      capture.finish(null);
      return;
    }
    const size = capture.image.getSize();
    const x = Math.max(0, Math.round(box.x * capture.scale));
    const y = Math.max(0, Math.round(box.y * capture.scale));
    const cut = capture.image.crop({
      x,
      y,
      width: Math.min(size.width - x, Math.round(box.width * capture.scale)),
      height: Math.min(size.height - y, Math.round(box.height * capture.scale)),
    });
    capture.finish(cut.toDataURL());
  });
}

/** `overlayUrl` is the capture page of the renderer build. Resolves to a PNG data: URL or null. */
export async function askForScreenRegion(mainWindow: BrowserWindow, overlayUrl: string): Promise<string | null> {
  if (current) return null;

  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  mainWindow.hide();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

  let image: NativeImage | undefined;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.size.width * display.scaleFactor),
        height: Math.round(display.size.height * display.scaleFactor),
      },
    });
    image = (sources.find((source) => source.display_id === String(display.id)) ?? sources[0])?.thumbnail;
  } catch (error) {
    console.error('[main] could not photograph the screen', error);
  }
  if (!image || image.isEmpty()) {
    mainWindow.show();
    return null;
  }

  const overlay = new BrowserWindow({
    ...display.bounds,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    show: false,
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      current = null;
      if (!overlay.isDestroyed()) overlay.destroy();
      if (!mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
      resolve(result);
    };
    current = { overlay, image: image!, scale: image!.getSize().width / display.size.width, finish };
    overlay.on('closed', () => finish(null));
    overlay.once('ready-to-show', () => {
      overlay.show();
      overlay.focus();
    });
    void overlay.loadURL(overlayUrl).catch(() => finish(null));
  });
}
