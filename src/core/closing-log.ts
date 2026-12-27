import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEV_BUILD } from './dev-build.ts';

// How far closing got, in <home>/state/closing-log.txt. Always written, in every build: the time and a step's name from
// the list below, so nothing of the user's (a project, a path, a word) can be in it. The next start says in one line
// when the last closing did not get to its end.
//
// Details with project ids, paths and errors are for finding a fault: only in a development build, and only with
// LUDYN_LOG_CLOSING=1.

export type ClosingStep =
  | 'started'
  | 'window closed'
  | 'quitting'
  | 'page saved'
  | 'window place written'
  | 'asking core to stop'
  | 'core did not exit in time: killed'
  | 'core exited'
  | 'will quit'
  | 'process ending'
  | 'close started'
  | 'shift notes done'
  | 'embedding model closed'
  | 'roster closed'
  | 'sessions told to end (the CLIs are not waited for)'
  | 'browser entrance closed'
  | 'phone closed'
  | 'server closed'
  | 'server and database closed';

export interface ClosingLog {
  step(name: ClosingStep): void;
  detail(text: string): void;
}

const LAST: ClosingStep = 'process ending';
const LINES_KEPT = 200;
const fileOf = (home: string): string => path.join(home, 'state', 'closing-log.txt');
/** The main process's id, to see at the next start whether it is still there. */
const pidFileOf = (home: string): string => path.join(home, 'state', 'main-process.txt');
/** Where the last run got to; null when there was none, or the line is not one of these. */
const stepOf = (line: string | undefined): string | null => /^\S+Z \+\d+ms (?:main|core): (.+)$/.exec(line ?? '')?.[1] ?? null;

export function closingLog(home: string, env: NodeJS.ProcessEnv = process.env, who: 'core' | 'main' = 'core'): ClosingLog {
  const started = Date.now();
  const write = (text: string) => {
    try {
      mkdirSync(path.dirname(fileOf(home)), { recursive: true });
      appendFileSync(fileOf(home), `${new Date().toISOString()} +${Date.now() - started}ms ${who}: ${text}\n`);
    } catch {
      // A log that cannot be written must not stop closing.
    }
  };
  return { step: write, detail: DEV_BUILD && env['LUDYN_LOG_CLOSING'] === '1' ? write : () => {} };
}

function linesOf(home: string): string[] {
  try {
    return readFileSync(fileOf(home), 'utf8').split('\n').filter((line) => line !== '');
  } catch {
    return [];
  }
}

/** LUDYN starts: the old lines go, and it is said when the run before did not close to the end. */
export function startClosingLog(home: string): void {
  const lines = linesOf(home);
  const last = stepOf(lines.at(-1));
  if (last !== null && last !== LAST) lines.push(`${new Date().toISOString()} the run before did not close to the end; its last step: ${last}`);
  try {
    mkdirSync(path.dirname(fileOf(home)), { recursive: true });
    writeFileSync(fileOf(home), lines.slice(-LINES_KEPT).map((line) => `${line}\n`).join(''));
  } catch {
    // As above.
  }
  closingLog(home, {}, 'main').step('started');
  try {
    writeFileSync(pidFileOf(home), String(process.pid));
  } catch {
    // Then the next start cannot tell whether this one is still there.
  }
}

/**
 * LUDYN starts, before it asks for its place: if the one before has begun to close and its process is still there, that is
 * a closing that does not end, which that process cannot write down itself. It has to be now: asking for the place makes
 * Chromium end a process that no longer answers (its result code 2), and then nothing is left to see.
 */
export function noteStillThere(home: string): void {
  const last = linesOf(home).at(-1);
  const step = stepOf(last);
  if (step === null || step === 'started') return;
  try {
    // Throws when there is no such process any more.
    process.kill(Number(readFileSync(pidFileOf(home), 'utf8')), 0);
    const seconds = Math.round((Date.now() - Date.parse(last!.split(' ', 1)[0]!)) / 1000);
    appendFileSync(fileOf(home), `${new Date().toISOString()} started again while the one before is still there, ${seconds} s after its last step: ${step}\n`);
  } catch {
    // It has ended, as it should; or nothing can be written.
  }
}
