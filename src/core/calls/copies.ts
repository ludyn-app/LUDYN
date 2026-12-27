import { existsSync, lstatSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { CliId } from '../../shared/api-types.ts';
import { isConversationId } from './call-args.ts';

// Where a CLI keeps a conversation, in the folder of one of LUDYN's sign-ins: Claude Code in
// projects/<folder>/<id>.jsonl (https://code.claude.com/docs/en/sessions), with a folder of the same name beside it when it
// kept more; Codex in sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl. Looked for by its ID only; never opened.

const folders = (at: string): string[] => {
  try {
    return readdirSync(at, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => path.join(at, one.name));
  } catch {
    return [];
  }
};

/** Something is removed only for an ID as both CLIs give them. */
const isUuid = (id: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

function placesOf(cli: CliId, home: string, id: string): string[] {
  if (cli === 'claude-code') return folders(path.join(home, 'projects')).flatMap((folder) => [path.join(folder, `${id}.jsonl`), path.join(folder, id)]).filter((one) => existsSync(one));
  if (cli !== 'codex') return [];
  const days = folders(path.join(home, 'sessions')).flatMap(folders).flatMap(folders);
  return days.flatMap((day) => readdirSync(day).filter((name) => name.startsWith('rollout-') && name.endsWith(`-${id}.jsonl`)).map((name) => path.join(day, name)));
}

/** When something was last written into a conversation; null when it is not on the disk. */
export function lastWritten(cli: CliId, home: string, id: string): Date | null {
  if (!isConversationId(id)) return null;
  const file = placesOf(cli, home, id).find((one) => one.endsWith('.jsonl'));
  return file ? statSync(file).mtime : null;
}

/** Whether `child` is really in `parent`, links followed. */
function isIn(parent: string, child: string): boolean {
  const from = path.relative(realpathSync(parent), realpathSync(child));
  return from !== '' && !from.startsWith('..') && !path.isAbsolute(from);
}

/**
 * Removes what a copy left on the disk: only what carries the copy's own ID, only in the folder of the sign-in it ran on,
 * and only when that is under LUDYN's own (`root`). Never the member's conversation. Returns what was removed.
 */
export function removeCopy(root: string, signIn: string, cli: CliId, copyId: string, memberConversationId: string): string[] {
  if (!/^sin_[A-Za-z0-9]+$/.test(signIn) || !isUuid(copyId) || copyId.toLowerCase() === memberConversationId.toLowerCase()) return [];
  const home = path.join(root, signIn);
  if (!existsSync(home) || !isIn(root, home)) return [];
  const gone: string[] = [];
  for (const one of placesOf(cli, home, copyId)) {
    // A link would lead somewhere else: left alone.
    if (lstatSync(one).isSymbolicLink() || !isIn(home, one)) continue;
    rmSync(one, { recursive: true, force: true });
    gone.push(one);
  }
  return gone;
}
