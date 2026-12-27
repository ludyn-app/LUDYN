import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { unprocessable } from '../errors.ts';

// Reading a simulation file from the project: its real place, links followed, must be inside the project's folder or
// the quest's own branch folder, like the pictures of a turn-in.

export const SCRIPT_MAX_BYTES = 256 * 1024;

const realOf = (file: string): string | null => {
  try {
    return realpathSync.native(file);
  } catch {
    return null;
  }
};

export interface ScriptFile {
  text: string;
  /** Its path from the folder it was found in, with "/": the same file in a branch is the same simulation. */
  relative: string;
}

export function readScript(given: string, projectFolder: string, ownFolder?: string): ScriptFile {
  const asked = given.trim();
  const roots = [...(ownFolder ? [ownFolder] : []), projectFolder];
  let outside = false;
  for (const from of roots) {
    const real = realOf(path.resolve(from, asked));
    if (real === null) continue;
    const home = roots.map(realOf).find((root) => {
      if (root === null) return false;
      const relative = path.relative(root, real);
      return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
    });
    if (!home) {
      outside = true;
      continue;
    }
    const stat = statSync(real);
    if (!stat.isFile() || !/\.(js|mjs)$/i.test(real)) throw unprocessable('script_not_js', 'A simulation is one .js file.');
    if (stat.size > SCRIPT_MAX_BYTES) throw unprocessable('script_too_big', 'A simulation file is at most 256 KB.');
    return { text: readFileSync(real, 'utf8'), relative: path.relative(home, real).split(path.sep).join('/') };
  }
  if (outside) throw unprocessable('script_outside', 'A simulation file must be inside the project folder.');
  throw unprocessable('script_not_found', 'There is no such file in the project.');
}
