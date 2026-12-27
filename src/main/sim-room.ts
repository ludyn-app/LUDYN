import { randomUUID } from 'node:crypto';
import { app, BrowserWindow, session, type Session } from 'electron';
import { roomPage, type RoomAnswer, type RoomJob } from '../core/simulation/room-code.ts';

// The sealed room a member's simulation file runs in. The file is code LUDYN did not write and nobody looked at, so
// it gets nothing but arithmetic:
// - a hidden window of its own for each job, in Chromium's sandbox: no Node, no preload, no line to LUDYN. Main asks the
//   page with executeJavaScript and reads the answer as text;
// - a session of its own kept only in memory, where every request, permission and download is refused, and a proxy that
//   leads nowhere behind that;
// - an empty page whose CSP allows only the worker LUDYN makes from the file, with no connection and no eval;
// - its time and memory are watched from here: past either, its process is ended. One job at a time.

export const ROOM_TIMEOUT_MS = 20_000;
export const ROOM_MEMORY_BYTES = 512 * 1024 * 1024;
/** A job that would wait longer than this for its turn is told so instead (the member's call must not hang). */
export const ROOM_WAIT_MS = 25_000;
/** How often the room's memory is looked at. */
const WATCH_MS = 100;
/** Past the page's own time limit by this much, the page itself does not answer: its process is ended. */
const PAGE_GRACE_MS = 2_000;

const CSP = "default-src 'none'; script-src blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${CSP}"><title>LUDYN</title>`)}`;

export interface RoomLimits {
  timeoutMs?: number;
  memoryBytes?: number;
  waitMs?: number;
  /** Only for the check of the room (scripts/check-sim-room.mjs): the file without LUDYN's prelude in front. */
  bare?: boolean;
}

function sealedSession(): Session {
  // No "persist:": nothing of it is written to disk. A new name each time: no job finds anything of another.
  const own = session.fromPartition(`sim-room-${randomUUID()}`, { cache: false });
  own.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !details.url.startsWith('blob:') && !details.url.startsWith('data:') }));
  own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  own.on('will-download', (event) => event.preventDefault());
  return own;
}

async function runAlone(job: RoomJob, timeoutMs: number, memoryBytes: number, bare: boolean): Promise<RoomAnswer> {
  const own = sealedSession();
  await own.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:9', proxyBypassRules: '<-loopback>' });
  const window = new BrowserWindow({
    show: false,
    width: 200,
    height: 100,
    webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, webviewTag: false, spellcheck: false, backgroundThrottling: false },
  });
  const contents = window.webContents;
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  let watch: ReturnType<typeof setInterval> | undefined;
  let last: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<RoomAnswer>((resolve) => {
      const broke = (problem: 'timeout' | 'memory' | 'room_broke', detail = '') => resolve({ ok: false, problem, detail });
      // A page out of memory ends by itself before the watch sees it: that is the same answer.
      contents.once('render-process-gone', (_event, gone) => broke(gone.reason === 'oom' ? 'memory' : 'room_broke', gone.reason));
      last = setTimeout(() => broke('timeout'), timeoutMs + PAGE_GRACE_MS);
      watch = setInterval(() => {
        const pid = contents.isDestroyed() ? 0 : contents.getOSProcessId();
        const used = pid === 0 ? undefined : app.getAppMetrics().find((one) => one.pid === pid)?.memory;
        if (used && Math.max(used.workingSetSize, used.privateBytes ?? 0) * 1024 > memoryBytes) broke('memory');
      }, WATCH_MS);
      contents
        .loadURL(PAGE)
        .then(() => contents.executeJavaScript(roomPage(job, timeoutMs, bare)))
        .then((text: unknown) => resolve(JSON.parse(String(text)) as RoomAnswer))
        .catch((error: unknown) => broke('room_broke', error instanceof Error ? error.message : String(error)));
    });
  } finally {
    clearInterval(watch);
    clearTimeout(last);
    // Ended, not asked: a worker that never stops would keep the process busy.
    if (!contents.isDestroyed()) contents.forcefullyCrashRenderer();
    if (!window.isDestroyed()) window.destroy();
  }
}

let turn: Promise<unknown> = Promise.resolve();

/** Runs one job when the ones before it are done. Never throws: whatever goes wrong is an answer. */
export async function runInRoom(job: RoomJob, limits: RoomLimits = {}): Promise<RoomAnswer> {
  let waited = false;
  let mine = false;
  const before = turn;
  let finished!: () => void;
  turn = Promise.all([before, new Promise<void>((resolve) => (finished = resolve))]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      before.then(() => (mine = true)),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => ((waited = true), resolve()), limits.waitMs ?? ROOM_WAIT_MS);
      }),
    ]);
    if (waited && !mine) return { ok: false, problem: 'busy', detail: '' };
    return await runAlone(job, limits.timeoutMs ?? ROOM_TIMEOUT_MS, limits.memoryBytes ?? ROOM_MEMORY_BYTES, limits.bare ?? false);
  } catch (error) {
    return { ok: false, problem: 'room_broke', detail: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
    finished();
  }
}
