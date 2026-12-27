import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Ends a process and everything it started, and nothing else. On Windows, taskkill /T /F on that one process id;
 * elsewhere a kill of the process.
 */
export function endTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

// Once a program has ended, its process id can be given to another one, and endTree would end that one. LUDYN keeps the
// id reserved only until it hears of the end ('exit'). What the program left running can keep its output open for long
// after that, so 'close' is no sign of it.

/** How long the rest of the output may take once the program has ended; the same for every caller. */
export const OUTPUT_WAIT_MS = 2000;

/** endTree for a program LUDYN started and holds: nothing at all once it has ended. */
export function endChild(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null) endTree(child.pid);
}

/**
 * Calls `done` once, when the program has ended and its output is all here, or OUTPUT_WAIT_MS after its end when
 * something it left running still holds the output (`outputHeld`: what comes later is not collected). That program goes
 * on: its output is read and dropped, so that it does not stop on a full or a broken pipe. `ended` is called at the end
 * itself, before any waiting: the place to clear a time limit.
 */
export function whenEnded(child: ChildProcess, done: (code: number | null, outputHeld: boolean) => void, ended: () => void = () => {}): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const settle = (code: number | null, outputHeld: boolean) => {
    if (settled) return;
    settled = true;
    clearTimeout(waiting);
    if (outputHeld) {
      for (const stream of [child.stdout, child.stderr]) {
        stream?.removeAllListeners('data');
        stream?.resume();
        (stream as { unref?(): void } | null)?.unref?.();
      }
    }
    done(code, outputHeld);
  };
  child.once('exit', (code) => {
    ended();
    if (!settled) waiting = setTimeout(() => settle(code, true), OUTPUT_WAIT_MS);
  });
  child.once('close', (code) => {
    ended();
    settle(code, false);
  });
}
