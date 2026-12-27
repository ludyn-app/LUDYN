import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

// The Codex session file, the fallback for Codex usage. Its place and format are not documented: it was measured as
// <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl. Anything not found is "not reported".
// Only this folder is read; never auth.json or any other file of Codex's (#33 check 3).

/** The sign-in's own folder; without one there is none: the user's is never looked at. */
export function codexSessionsFolder(env: NodeJS.ProcessEnv): string | null {
  return env['CODEX_HOME'] ? path.join(env['CODEX_HOME'], 'sessions') : null;
}

/** The file of this thread, looked for in the day folders from `since` until today (local dates, as Codex names them). */
export function findCodexSessionFile(env: NodeJS.ProcessEnv, threadId: string, since: Date, now = new Date()): string | null {
  if (!/^[A-Za-z0-9-]+$/.test(threadId)) return null;
  const root = codexSessionsFolder(env);
  if (root === null) return null;
  const day = new Date(now);
  const first = new Date(since);
  first.setHours(0, 0, 0, 0);
  // A thread resumed from an older day keeps its first day's file: look back up to a week before `since`.
  first.setDate(first.getDate() - 7);
  for (let tries = 0; day >= first && tries < 60; tries++) {
    const folder = path.join(root, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
    if (existsSync(folder)) {
      const name = readdirSync(folder).find((file) => file.startsWith('rollout-') && file.endsWith(`${threadId}.jsonl`));
      if (name) return path.join(folder, name);
    }
    day.setDate(day.getDate() - 1);
  }
  return null;
}

/** The last part of the file (a long thread's file is large; the newest records are at the end). */
export function readTail(file: string, bytes = 512 * 1024): string {
  try {
    const size = statSync(file).size;
    const length = Math.min(size, bytes);
    const handle = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(length);
      readSync(handle, buffer, 0, length, size - length);
      return buffer.toString('utf8');
    } finally {
      closeSync(handle);
    }
  } catch {
    return '';
  }
}
