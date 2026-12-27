import { screen, type BrowserWindow } from 'electron';
import type { LastWindowSpot, Workspace } from '../shared/api-types.ts';
import type { ApiAccess } from '../shared/shell-api.ts';

// Opening the window where the user left it. What is needed, and how each is met:
//   1. back where it was when LUDYN was closed: written when the window closes;
//   2. not far off after a forced end either: also written each time the user lets go of the
//      window after moving or resizing it (Electron reports that moment once on Windows);
//   3. reachable when its screen is gone: opened as it was only if its title bar can be grabbed.
// It goes through the API like everything else, so it is in the same database.

async function request(access: ApiAccess, method: 'GET' | 'PATCH', body?: unknown): Promise<Workspace | null> {
  try {
    const response = await fetch(`${access.baseUrl}/workspace`, {
      method,
      headers: {
        Authorization: `Bearer ${access.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.ok ? ((await response.json()) as Workspace) : null;
  } catch {
    return null;
  }
}

/** How far into the window the title bar is looked for, and how much of its ends is left out (buttons, edges). */
const TITLE_BAR_DEPTH = 16;
const TITLE_BAR_INSET = 60;

/** Some point of the title bar is inside the usable area of a connected screen, so it can be dragged. */
function titleBarReachable(place: LastWindowSpot): boolean {
  const y = place.y + TITLE_BAR_DEPTH;
  const left = place.x + Math.min(TITLE_BAR_INSET, place.width / 4);
  const right = place.x + place.width - Math.min(TITLE_BAR_INSET, place.width / 4);
  for (let x = left; x <= right; x += Math.max(1, (right - left) / 8)) {
    const point = { x: Math.round(x), y: Math.round(y) };
    const { workArea } = screen.getDisplayNearestPoint(point);
    if (point.x >= workArea.x && point.x < workArea.x + workArea.width && point.y >= workArea.y && point.y < workArea.y + workArea.height) return true;
  }
  return false;
}

/**
 * Where to open the window: as it was, if its title bar can still be grabbed; otherwise the same
 * size (no larger than the main screen allows) in the middle of the main screen. Null: never saved.
 */
export async function loadPlacement(access: ApiAccess): Promise<LastWindowSpot | null> {
  const saved = (await request(access, 'GET'))?.window ?? null;
  if (!saved || titleBarReachable(saved)) return saved;
  const { workArea } = screen.getPrimaryDisplay();
  const width = Math.min(saved.width, workArea.width);
  const height = Math.min(saved.height, workArea.height);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
    maximized: saved.maximized,
  };
}

/** The last write still on its way. */
let lastWrite: Promise<unknown> = Promise.resolve();
let writeNow: () => void = () => {};
/**
 * Writes the place down now and resolves once it is stored. Quitting waits for this before the
 * database closes, whether the windows close before or after the app is told to quit.
 */
export function placementWritten(): Promise<unknown> {
  writeNow();
  return lastWrite;
}

/** Writes down where the window is when the user lets go of it, and when it closes. */
export function trackPlacement(window: BrowserWindow, access: ApiAccess): void {
  const write = () => {
    if (window.isDestroyed()) return;
    // The size it goes back to: the same whether it is maximized or minimized right now.
    const normal = window.getNormalBounds();
    lastWrite = request(access, 'PATCH', {
      window: { x: normal.x, y: normal.y, width: normal.width, height: normal.height, maximized: window.isMaximized() },
    });
  };
  writeNow = write;
  window.on('moved', write);
  window.on('resized', write);
  window.on('close', write);
}
