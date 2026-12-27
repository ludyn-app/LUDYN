import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gitFolderOf } from '../design/watch.ts';

// Whether a repository's branches may have moved, from its files alone: the same mark, and HEAD, the branch it is on,
// the main branch and the remotes are where they were, so git need not be asked again.

const line = (file: string): string => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
};

/** '' when the folder is in no repository: then nothing is known. */
export function gitMark(folder: string): string {
  const own = gitFolderOf(folder);
  if (!own) return '';
  // A worktree keeps its own HEAD; its branches are with the repository it came from.
  const common = line(path.join(own, 'commondir'));
  const shared = common === '' ? own : path.resolve(own, common);
  const head = line(path.join(own, 'HEAD'));
  const upstream = line(path.join(shared, 'refs', 'remotes', 'origin', 'HEAD'));
  const refs = [head, upstream].flatMap((text) => (text.startsWith('ref: ') ? [text.slice(5)] : []));
  const files = [path.join(own, 'HEAD'), path.join(own, 'logs', 'HEAD'), ...['packed-refs', 'config', path.join('reftable', 'tables.list'), ...refs, 'refs/heads/main', 'refs/heads/master', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master'].map((name) => path.join(shared, name))];
  return files
    .map((file) => {
      try {
        const stat = statSync(file, { bigint: true });
        return `${stat.size}:${stat.mtimeNs}`;
      } catch {
        return '-';
      }
    })
    .join('|') + `|${head}|${upstream}`;
}

/** What is known of a folder's branches, and the mark when it was asked; '' to ask again next time. */
export interface Branches {
  mark: string;
  unmerged: string[];
  branch: string;
}

/**
 * As known while the mark is the same; else asked. What got no answer stays as last known and is asked again next time;
 * the files only while the branch is the same one, and a branch name that was answered always counts.
 */
export async function branchesNow(known: Branches | null, mark: string, ask: () => Promise<{ unmerged: string[] | null; branch: string | null }>): Promise<Branches> {
  if (mark !== '' && known?.mark === mark) return known;
  const facts = await ask();
  const branch = facts.branch ?? known?.branch ?? '';
  const unmerged = facts.unmerged ?? (known?.branch === branch ? known.unmerged : []);
  return { mark: facts.branch === null || facts.unmerged === null ? '' : mark, unmerged, branch };
}
