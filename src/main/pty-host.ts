import { execFile, spawnSync } from 'node:child_process';
import path from 'node:path';
import * as pty from 'node-pty';
import type { TerminalHost, TerminalProcess, TerminalSpawn } from '../core/terminal/host.ts';

// Real terminals, through node-pty (Windows ConPTY). No Electron in this file, so the same
// host also serves the automated tests.

const TASKKILL = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe');

/** After a successful taskkill, how long to wait for the exit before tidying up by handle anyway. */
export const TIDY_FALLBACK_MS = 3000;

/**
 * Ends a terminal and everything started inside it.
 *
 * On Windows the whole process tree is ended by process ID with taskkill, while it is still running (so the ID is still
 * its own). node-pty's kill() is not called after that: it would ask a helper which programs are attached to the
 * console of that ID and signal each one, and by then the program has ended and the ID may belong to another program
 * (the helper fails with "AttachConsole failed" and node-pty then signals the ended ID). The exit that follows tidies
 * up by handle (tidyAfterExit); if it has not come within TIDY_FALLBACK_MS, the same handle-only tidy-up runs anyway.
 * When taskkill fails, the program may already have ended (taskkill finds nothing: the case seen in the full test run)
 * or may refuse it; asking which would again go by process ID, so the handle-only tidy-up runs at once: closing the
 * pseudoconsole ends what is attached to it. On Windows node-pty's kill() is never used.
 *
 * `wait`: LUDYN is quitting. taskkill runs to the end and the tidy-up runs at once, so quitting waits for no exit.
 */
export function endTree(terminal: pty.IPty, wait: boolean, ended: () => boolean, tidy: (terminal: pty.IPty) => void = tidyAfterExit): void {
  const kill = () => {
    try {
      terminal.kill();
    } catch {
      // Already gone.
    }
  };
  if (process.platform !== 'win32') return kill();
  const args = ['/PID', String(terminal.pid), '/T', '/F'];
  if (wait) {
    spawnSync(TASKKILL, args, { stdio: 'ignore', windowsHide: true });
    tidy(terminal);
    return;
  }
  execFile(TASKKILL, args, { windowsHide: true }, (error) => {
    if (error) {
      if (!ended()) tidy(terminal);
      return;
    }
    const fallback = setTimeout(() => {
      if (!ended()) tidy(terminal);
    }, TIDY_FALLBACK_MS);
    fallback.unref();
  });
}

/**
 * After the program in a terminal ended by itself, frees what node-pty 1.1.0 frees only in kill(): the pseudoconsole,
 * the thread reading its output and, once that thread has ended, the input pipe. Without this the Node process never
 * exits and every ended terminal leaks a thread.
 *
 * kill() itself is not used here: it asks a helper which programs are attached to the console of the terminal's
 * process ID and sends each one a signal, and after an exit that ID may already belong to another program. These steps
 * use handles only and send nothing to any process ID (scripts/pty-exit-check.mjs natural-tidy: no helper, no
 * process.kill). They reach into node-pty's internals, so they are checked to exist; check again when node-pty changes.
 */
const tidied = new WeakSet<pty.IPty>();

export function tidyAfterExit(terminal: pty.IPty): void {
  if (process.platform !== 'win32' || tidied.has(terminal)) return;
  tidied.add(terminal);
  const agent = (terminal as unknown as { _agent?: Record<string, any> })._agent;
  if (!agent || typeof agent['_ptyNative']?.kill !== 'function') return;
  // The input pipe is destroyed only after node-pty's output thread has ended. Destroyed at once while output was
  // still flowing, it made that thread write into a pipe whose other end node-pty had already closed (11 of 15
  // rounds in scripts/diagnostics/conout-after-kill.mjs). Not destroyed at all, it never closes and every ended
  // terminal would keep one pipe handle (scripts/diagnostics/input-pipe-close.mjs).
  const input = agent['_inSocket'] as { destroy(): void } | undefined;
  const destroyInput = () => {
    try {
      input?.destroy();
    } catch {
      // Already closed.
    }
  };
  const outputThread = agent['_conoutSocketWorker']?.['_worker'] as { once?: (event: 'exit', listener: () => void) => void; threadId?: number } | undefined;
  try {
    agent['_ptyNative'].kill(agent['_pty'], agent['_useConptyDll']);
  } catch {
    // Already closed.
  }
  try {
    agent['_conoutSocketWorker']?.dispose();
  } catch {
    // Already gone.
  }
  // dispose() ends the thread about a second later. A thread that has already ended (threadId -1) sends no exit.
  if (typeof outputThread?.once === 'function' && outputThread.threadId !== -1) outputThread.once('exit', destroyInput);
  else destroyInput();
}

/**
 * What the error listener on node-pty's output thread has caught: how many times, and when relative to the
 * terminal's exit; `missing` counts terminals where the thread was not found. Kept so that a caught error is
 * recorded, not silently dropped.
 */
export const outputThreadErrors: { count: number; last: { message: string; msAfterExit: number | null } | null; missing: number } = {
  count: 0,
  last: null,
  missing: 0,
};

/**
 * node-pty 1.1.0 reads a terminal's output in a worker thread that pipes it to the main thread, and that thread has no
 * error listener: a write after the main thread's end has closed becomes an uncaught exception in whatever runs next.
 * This listens on that thread and takes only that write (code EPIPE: "write EPIPE", or "This socket has been ended by
 * the other party"), recording each one; anything else is thrown on, as before. The thread is a private field: when it
 * is not there (another node-pty version), this records that and changes nothing. Returns whether the listener was
 * added.
 */
export function guardOutputThread(terminal: pty.IPty, exitedAt: () => number | null): boolean {
  if (process.platform !== 'win32') return false;
  const worker = (terminal as unknown as { _agent?: { _conoutSocketWorker?: { _worker?: { on?: unknown } } } })._agent?._conoutSocketWorker?._worker;
  if (!worker || typeof worker.on !== 'function') {
    outputThreadErrors.missing++;
    console.warn('[pty] node-pty output thread not found; its errors are not guarded (check src/main/pty-host.ts guardOutputThread)');
    return false;
  }
  (worker as { on(event: 'error', listener: (error: Error & { code?: string }) => void): void }).on('error', (error) => {
    if (error?.code !== 'EPIPE') throw error;
    const exited = exitedAt();
    const after = exited === null ? null : Date.now() - exited;
    outputThreadErrors.count++;
    outputThreadErrors.last = { message: error.message, msAfterExit: after };
    console.warn(`[pty] output thread wrote after its pipe closed (${error.message}; ${after === null ? 'before the exit' : `${after} ms after the exit`}; ${outputThreadErrors.count} so far)`);
  });
  return true;
}

export class NodePtyHost implements TerminalHost {
  #running = new Set<pty.IPty>();

  spawn(options: TerminalSpawn): TerminalProcess {
    const terminal = pty.spawn(options.file, options.args, {
      name: 'xterm-256color',
      cols: options.columns,
      rows: options.rows,
      cwd: options.cwd,
      env: options.env,
    });
    this.#running.add(terminal);
    let ended = false;
    let exitedAt: number | null = null;
    guardOutputThread(terminal, () => exitedAt);
    terminal.onExit(() => {
      ended = true;
      exitedAt = Date.now();
      this.#running.delete(terminal);
      tidyAfterExit(terminal);
    });

    return {
      write: (data) => {
        if (!ended) terminal.write(data);
      },
      resize: (columns, rows) => {
        if (ended) return;
        try {
          terminal.resize(columns, rows);
        } catch {
          // The program ended between the check and the call.
        }
      },
      kill: () => {
        if (!ended) endTree(terminal, false, () => ended);
      },
      onData: (listener) => {
        terminal.onData(listener);
      },
      onExit: (listener) => {
        terminal.onExit(({ exitCode }) => listener(exitCode));
      },
      onStarted: (listener) => {
        // node-pty may learn the process ID a moment after spawn() returns; until then it is 0.
        const ask = (tries: number) => {
          if (ended) return;
          if (terminal.pid > 0) listener(terminal.pid);
          else if (tries > 0) setTimeout(() => ask(tries - 1), 20);
        };
        ask(250);
      },
    };
  }

  /** The process IDs of the terminals still running (for tests and diagnostics). */
  runningPids(): number[] {
    return [...this.#running].map((terminal) => terminal.pid);
  }

  /** Ends everything still running, and waits until it is done. Called when LUDYN quits. */
  killAll(): void {
    for (const terminal of [...this.#running]) endTree(terminal, true, () => !this.#running.has(terminal));
  }
}
