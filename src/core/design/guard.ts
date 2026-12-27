import { existsSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OTHER, type Language } from './say.ts';

// Claude Code's PreToolUse hook on its file-writing tools: a write whose target is inside the project's design doc
// folder is answered "deny" with the reason, so the member uses propose_design_edit instead. This is not the
// guarantee: Bash commands that write files cannot be recognised, and Codex and Antigravity CLI have no such hook from
// LUDYN. The guarantee stays: whatever is written outside LUDYN does not count until the user accepts it.

/** The tools whose input names the file they write (Claude Code's own tool names and fields). */
export const FILE_WRITING_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const;
export const FILE_WRITING_MATCHER = FILE_WRITING_TOOLS.join('|');

/** A path's real place, also for a file that does not exist yet (its nearest existing folder is resolved). */
function realPlace(target: string): string {
  let existing = target;
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) return path.resolve(target);
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  try {
    return path.join(realpathSync.native(existing), ...rest);
  } catch {
    return path.resolve(target);
  }
}

const inside = (folder: string, target: string) => {
  const relative = path.relative(folder.toLowerCase(), target.toLowerCase());
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * The hook's answer for one tool call: a deny with the reason when the target is in the design doc folder (its real
 * place, so a junction into it counts, and a path that only looks like it does not), otherwise nothing (the call goes
 * on as usual). `designFolder` is null when the project has no design doc.
 */
export function guardDecision(body: Record<string, unknown>, designFolder: string | null, language: Language, identityOf: (place: string) => string | null = fileIdentity): Record<string, unknown> {
  if (!designFolder || !existsSync(designFolder)) return {};
  const tool = body['tool_name'];
  if (typeof tool !== 'string' || !(FILE_WRITING_TOOLS as readonly string[]).includes(tool)) return {};
  const input = (body['tool_input'] && typeof body['tool_input'] === 'object' ? body['tool_input'] : {}) as Record<string, unknown>;
  const given = typeof input['file_path'] === 'string' ? input['file_path'] : typeof input['notebook_path'] === 'string' ? input['notebook_path'] : null;
  if (!given) return {};
  const cwd = typeof body['cwd'] === 'string' ? body['cwd'] : process.cwd();
  const written = localForm(path.isAbsolute(given) || given.startsWith('\\\\') ? given : path.join(cwd, given));
  const deny = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: OTHER.hookDeny[language] } };
  // 1. By path: the target's real place inside the folder's real place.
  if (inside(realPlace(designFolder), realPlace(written))) return deny;
  // 2. By file identity: a path that names the same folder another way (a share pointing back at
  // this computer, for instance) is caught when the target, or its nearest existing folder, or any folder above that,
  // is the design doc folder itself.
  const folderIdentity = identityOf(designFolder);
  if (folderIdentity !== null) {
    // Every level from the target up: a share's folders may not be checkable for existence, so each is asked.
    for (let up = written; ; up = path.dirname(up)) {
      if (identityOf(up) === folderIdentity) return deny;
      if (path.dirname(up) === up) break;
    }
  }
  return {};
}

/** A file or folder's identity on this computer (volume and file index), or null when it cannot be read. */
export function fileIdentity(place: string): string | null {
  try {
    const stat = statSync(place, { bigint: true });
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

/**
 * The local form of a Windows path written another way: \\?\C:\… without its prefix, \\?\UNC\host\share\… as a share,
 * and a share on this very computer (\\localhost, \\127.x.x.x, \\[::1], \\.\, or this computer's name) to a drive's
 * administrative share (C$) as that drive's path. Other paths come back as they are.
 */
export function localForm(given: string): string {
  let p = given.replace(/\//g, '\\');
  // Windows drops dots and spaces at the end of each name ("design-doc." is "design-doc") unless the path starts with
  // \\?\, which turns that off (a trailing dot used to get past).
  const literal = /^\\\\\?\\/.test(p);
  if (/^\\\\\?\\UNC\\/i.test(p)) p = `\\\\${p.slice(8)}`;
  else if (/^\\\\[?.]\\[a-zA-Z]:/.test(p)) p = p.slice(4);
  if (!literal) p = p.split('\\').map((part) => (part === '.' || part === '..' ? part : part.replace(/[. ]+$/, ''))).join('\\');
  const share = /^\\\\([^\\]+)\\([a-zA-Z])\$(\\.*)?$/.exec(p);
  if (share) {
    const host = share[1]!.toLowerCase().replace(/^\[|\]$/g, '');
    const local = host === 'localhost' || host === '::1' || host === '.' || /^127\.\d+\.\d+\.\d+$/.test(host) || host === os.hostname().toLowerCase();
    if (local) return `${share[2]!.toUpperCase()}:${share[3] ?? '\\'}`;
  }
  return p;
}
