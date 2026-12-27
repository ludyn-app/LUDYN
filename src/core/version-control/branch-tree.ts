import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BranchTree, TreeBranch, TreeCommit } from '../../shared/api-types.ts';
import { runGit } from '../people/git.ts';

// The branch tree. Only reads git. The one thing that could write — the merge simulation — writes its objects into a
// folder of LUDYN's own, with the repository's objects as an alternate, and that folder is removed afterwards: the
// user's repository gets no new object.

/** The main branch's newest commits drawn. */
export const MAIN_COMMITS = 60;
/** Merged branches are drawn when they were merged within this many days. */
export const MERGED_DAYS = 30;
/** At most this many branches are drawn; the rest are counted. */
export const MAX_BRANCHES = 40;
/** The trailer that names the member (H1). */
export const MEMBER_TRAILER = 'LUDYN-Member';

const read = (folder: string, args: string[], env?: Record<string, string>) =>
  runGit(folder, ['--no-optional-locks', ...args], { profile: 'user', timeoutMs: 30_000, ...(env ? { env } : {}) });
const text = (buffer: Buffer) => buffer.toString('utf8').trim();

/** Merge simulations, by "<main head> <branch head>": the answer does not change while neither head does. */
export type SimulationCache = Map<string, TreeBranch['conflict']>;

/** Which branch is the main one: the remote's default when it exists here, else main, else master, else the current. */
async function mainOf(folder: string, local: string[], current: string | null): Promise<string | null> {
  const remotes = text((await read(folder, ['remote'])).stdout).split('\n').filter(Boolean);
  for (const remote of remotes.includes('origin') ? ['origin', ...remotes.filter((one) => one !== 'origin')] : remotes) {
    const head = await read(folder, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
    const name = head.code === 0 ? text(head.stdout).slice(remote.length + 1) : '';
    if (name && local.includes(name)) return name;
  }
  for (const name of ['main', 'master']) if (local.includes(name)) return name;
  return current && local.includes(current) ? current : (local[0] ?? null);
}

/** The member a trailer names, only when the name is on the roster (anything else counts as no trailer). */
function memberOf(trailers: string, roster: readonly string[]): string | null {
  for (const value of trailers.split('\x1d').map((one) => one.trim()).filter(Boolean)) if (roster.includes(value)) return value;
  return null;
}

/** Commits as git log writes them with LOG_FORMAT. */
const LOG_FORMAT = `--format=%H%x1f%s%x1f%an%x1f%cI%x1f%(trailers:key=${MEMBER_TRAILER},valueonly,separator=%x1d)%x1e`;
function parseLog(output: Buffer, roster: readonly string[]): TreeCommit[] {
  return output
    .toString('utf8')
    .split('\x1e')
    .map((record) => record.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((record) => {
      const [sha = '', subject = '', author = '', at = '', trailers = ''] = record.split('\x1f');
      return { sha, subject, author, at, member: memberOf(trailers, roster) };
    });
}

/** Files git sees as changed in a working folder (new files too). */
async function uncommittedIn(folder: string): Promise<number | null> {
  const result = await read(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (result.code !== 0) return null;
  const parts = result.stdout.toString('utf8').split('\0');
  let count = 0;
  for (let index = 0; index < parts.length; index++) {
    const entry = parts[index]!;
    if (entry.length < 4) continue;
    count++;
    // A rename or copy lists its old name next: the same file, counted once.
    if (entry[0] === 'R' || entry[0] === 'C') index++;
  }
  return count;
}

/** Each branch checked out in a working folder of its own (`git worktree list`), with that folder. */
async function worktrees(folder: string): Promise<Map<string, string>> {
  const result = await read(folder, ['worktree', 'list', '--porcelain']);
  const out = new Map<string, string>();
  if (result.code !== 0) return out;
  let at = '';
  for (const line of result.stdout.toString('utf8').split('\n')) {
    if (line.startsWith('worktree ')) at = line.slice(9).trim();
    else if (line.startsWith('branch refs/heads/') && at) out.set(line.slice(18).trim(), at);
  }
  return out;
}

/**
 * Would merging `branch` into `main` conflict? `git merge-tree --write-tree` with its objects in a temporary folder of
 * LUDYN's own (the repository's objects as an alternate), removed afterwards. Exit 1: conflicts; 0: none; anything else
 * (128 without a common ancestor, an old git without --write-tree): cannot tell, with git's message.
 */
export async function simulateMerge(folder: string, commonDir: string, main: string, branch: string): Promise<TreeBranch['conflict']> {
  const objects = mkdtempSync(path.join(os.tmpdir(), 'ludyn-merge-objects-'));
  try {
    const result = await read(folder, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', main, branch], {
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(commonDir, 'objects'),
    });
    if (result.code === 0) return { state: 'clean', files: [], detail: '' };
    // -z: the tree, then each conflicted file, each ending in NUL; an empty field ends the list. git also exits with 1 when
    // it could not start (a name that is not a commit), with no tree written: that is "cannot tell", not a conflict.
    const fields = result.stdout.toString('utf8').split('\0');
    if (result.code === 1 && /^[0-9a-f]{40,64}$/.test(fields[0] ?? '')) {
      const files: string[] = [];
      for (const field of fields.slice(1)) {
        if (field === '') break;
        if (!files.includes(field)) files.push(field);
      }
      return { state: 'conflict', files, detail: '' };
    }
    return { state: 'unknown', files: [], detail: (result.stderr || `exit code ${result.code}`).trim() };
  } finally {
    removeObjects(objects);
  }
}

/**
 * Removes the simulation's object folder. git writes its objects read-only, and on Windows a read-only file cannot be
 * deleted from Electron's process as it is: each is made writable first. A folder that still cannot go is left in the
 * system's temporary folder rather than failing the read (it holds only copies of the repository's content).
 */
function removeObjects(folder: string): void {
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else chmodSync(full, 0o666);
    }
  };
  try {
    walk(folder);
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Left behind; see above.
  }
}

export async function readBranchTree(folder: string, roster: readonly string[], cache: SimulationCache, now = Date.now()): Promise<BranchTree> {
  const empty: BranchTree = { main: null, commits: [], branches: [], unrelated: [], more: 0, mainDirty: null };
  const inside = await read(folder, ['rev-parse', '--git-common-dir']);
  if (inside.code !== 0) return empty;
  const commonDir = path.resolve(folder, text(inside.stdout));
  // Branch names hold no spaces (git refuses them): the object name, a space, the name.
  const heads = text((await read(folder, ['for-each-ref', '--format=%(objectname) %(refname:short)', 'refs/heads'])).stdout)
    .split('\n')
    .filter(Boolean)
    .map((line) => [line.slice(line.indexOf(' ') + 1), line.slice(0, line.indexOf(' '))] as [string, string]);
  const local = heads.map(([name]) => name);
  const currentResult = await read(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const current = currentResult.code === 0 ? text(currentResult.stdout) : null;
  const main = await mainOf(folder, local, current);
  const dirtyHere = await uncommittedIn(folder);
  if (!main) return { ...empty, mainDirty: dirtyHere === null ? null : dirtyHere > 0 };
  const mainHead = heads.find(([name]) => name === main)![1];
  const commits = parseLog((await read(folder, ['log', `-${MAIN_COMMITS}`, '--first-parent', LOG_FORMAT, main, '--'])).stdout, roster);
  const folders = await worktrees(folder);

  const branches: TreeBranch[] = [];
  const unrelated: string[] = [];
  for (const [name, head] of heads) {
    if (name === main) continue;
    const baseResult = await read(folder, ['merge-base', main, name]);
    if (baseResult.code !== 0) {
      unrelated.push(name);
      continue;
    }
    let base = text(baseResult.stdout);
    const merged = (await read(folder, ['merge-base', '--is-ancestor', name, main])).code === 0;
    const counts = text((await read(folder, ['rev-list', '--left-right', '--count', `${main}...${name}`])).stdout).split(/\s+/).map(Number);
    const behind = counts[0] ?? 0;
    const ahead = counts[1] ?? 0;
    let mergedInto: string | null = null;
    let mergedAt: string | null = null;
    if (merged) {
      // The first merge commit on the main branch whose history holds the branch; a fast-forward has none: the head itself.
      const merges = text((await read(folder, ['rev-list', '--first-parent', '--merges', '--reverse', '--ancestry-path', `${head}..${main}`])).stdout).split('\n').filter(Boolean);
      mergedInto = merges[0] ?? head;
      mergedAt = text((await read(folder, ['show', '-s', '--format=%cI', mergedInto])).stdout);
      if (now - Date.parse(mergedAt) > MERGED_DAYS * 86_400_000) continue;
      // Once merged, merge-base is the branch's own head; where it really branched off is found from the merge commit's
      // first parent (the main branch before the merge). A fast-forward leaves no trace of that: its head stays the base.
      if (mergedInto !== head) {
        const fork = await read(folder, ['merge-base', `${mergedInto}^1`, head]);
        if (fork.code === 0) base = text(fork.stdout);
      }
    }
    const own = merged ? [] : parseLog((await read(folder, ['log', '-30', LOG_FORMAT, `${main}..${name}`, '--'])).stdout, roster);
    // The member most named in the trailers of the commits not merged yet (甲); for a merged branch, of the commits it
    // had (from where it branched off), so it keeps its colour, faint. None: not known.
    const named = merged ? parseLog((await read(folder, ['log', '-30', LOG_FORMAT, `${base}..${head}`, '--'])).stdout, roster) : own;
    const tally = new Map<string, number>();
    for (const commit of named) if (commit.member) tally.set(commit.member, (tally.get(commit.member) ?? 0) + 1);
    const member = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    let conflict: TreeBranch['conflict'] = { state: 'clean', files: [], detail: '' };
    if (!merged && ahead > 0) {
      const key = `${mainHead} ${head}`;
      conflict = cache.get(key) ?? (await simulateMerge(folder, commonDir, main, name));
      cache.set(key, conflict);
    }
    const workFolder = name === current ? folder : folders.get(name);
    branches.push({
      name,
      head,
      base,
      merged,
      mergedInto,
      mergedAt,
      ahead,
      behind,
      member,
      conflict,
      uncommitted: workFolder ? await uncommittedIn(workFolder) : null,
      current: name === current,
      commits: named,
    });
  }
  // Not merged first, then the most recently merged; at most MAX_BRANCHES drawn.
  branches.sort((a, b) => Number(a.merged) - Number(b.merged) || (b.mergedAt ?? '').localeCompare(a.mergedAt ?? '') || a.name.localeCompare(b.name));
  return {
    main: { name: main, head: mainHead, current: main === current },
    commits,
    branches: branches.slice(0, MAX_BRANCHES),
    unrelated,
    more: Math.max(0, branches.length - MAX_BRANCHES),
    mainDirty: dirtyHere === null ? null : dirtyHere > 0,
  };
}
