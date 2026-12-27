import path from 'node:path';
import { neverAutoAllowed } from './always-allow.ts';
import { FILE_TOOLS, judgePermission, realPath, suspiciousPath } from './heavy.ts';

// A file change the user already said yes to: they agreed to a plan of automatic hand-out, and the member holds one of
// its parts. Only Claude Code's own file tools name the file they change; a command never counts, whatever it does. The
// file's real place decides, and what the always-allow list keeps for the user is kept here too, whether that list is on
// or not.

/** One part of a plan in a member's hands, as far as its files go. */
export interface PlanPart {
  /** The big card the plan is for. */
  title: string;
  /** Where the member works on it: the project's folder, or the folder of the quest's own branch. */
  base: string;
  /** Folders under `base` the plan names; '' is the whole project. */
  folders: readonly string[];
}

/** More folders and files whose change is asked about: Claude Code protects them itself, or something else runs what is in them. */
const KEPT_FOLDERS = new Set(['.github', '.vscode', '.idea', '.husky', '.cargo', '.devcontainer', '.yarn', '.mvn', '.config']);
const KEPT_FILES = new Set(['.gitconfig', '.gitmodules', '.gitattributes', '.envrc', '.bashrc', '.bash_profile', '.zshrc', '.zprofile', '.profile', '.claude.json']);

const inside = (folder: string, target: string): boolean => {
  const relative = path.relative(folder.toLowerCase(), target.toLowerCase());
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** Whether this change needs no more asking under `part`. Anything not understood does. */
export function planCovers(part: PlanPart, tool: string, input: unknown, cwd: string | null): boolean {
  if (!FILE_TOOLS.has(tool)) return false;
  const fields = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const file = fields['file_path'] ?? fields['notebook_path'];
  if (typeof file !== 'string' || file === '' || suspiciousPath(file) || (cwd !== null && suspiciousPath(cwd))) return false;
  if (judgePermission(tool, input, part.base, cwd).heavy) return false;
  const base = realPath(part.base);
  const real = realPath(path.resolve(cwd ?? part.base, file));
  if (neverAutoAllowed(base, real)) return false;
  const parts = path.relative(base, real).toLowerCase().split(/[\\/]/).filter(Boolean);
  if (parts.some((one) => KEPT_FOLDERS.has(one)) || KEPT_FILES.has(parts.at(-1) ?? '')) return false;
  return part.folders.some((folder) => !folder.split(/[\\/]/).includes('..') && !suspiciousPath(folder) && inside(base, realPath(path.join(base, folder))) && inside(realPath(path.join(base, folder)), real));
}
