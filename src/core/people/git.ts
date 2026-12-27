import { execFile } from 'node:child_process';
import { endChild, whenEnded } from '../process-tree.ts';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// LUDYN's use of git for the team data. It never touches the user's working tree, index or
// branches: the team data lives in its own ref and is built with git's plumbing commands.
// Every call is non-interactive: if git would have to ask for a password, it fails and the
// board shows git's own message.

export interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  /** git has ended, but something it started (a hook's program) still held the output: what came later is not here. */
  outputHeld?: true;
}

export class GitError extends Error {
  readonly args: readonly string[];
  readonly result: GitResult;
  constructor(args: readonly string[], result: GitResult) {
    super(`git ${args[0] ?? ''} failed: ${result.stderr.trim() || `exit code ${result.code}`}`);
    this.args = args;
    this.result = result;
  }
}

const QUIET_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  // Messages in English so LUDYN can tell kinds of failure apart.
  LC_ALL: 'C',
  LANG: 'C',
  // The team commits carry no one's name.
  GIT_AUTHOR_NAME: 'LUDYN team data',
  GIT_AUTHOR_EMAIL: 'team-data@ludyn.invalid',
  GIT_COMMITTER_NAME: 'LUDYN team data',
  GIT_COMMITTER_EMAIL: 'team-data@ludyn.invalid',
};

/**
 * The user's own version control: nothing about who commits or how git logs in is set, so the user's git settings and
 * credential helper apply. Only git's own text questions are turned off: LUDYN has no terminal to answer them. No
 * locale either: hooks inherit the environment and run the user's own programs.
 */
const USER_ENV = { GIT_TERMINAL_PROMPT: '0' };

/** How many git processes LUDYN has started that have not ended yet (to tell whether closing left any running). */
const running = new Set<string>();
/** The git commands still running, as "<folder name>: git <first two arguments>". */
export const runningGitProcesses = (): string[] => [...running];
/** How many git processes LUDYN has started so far: only ever grows (a test waits while it still does). */
let started = 0;
export const gitProcessesStarted = (): number => started;

export function runGit(
  cwd: string,
  args: readonly string[],
  options: {
    input?: string | Buffer;
    env?: Record<string, string>;
    timeoutMs?: number;
    /** 'roster' (default): the team data's settings; 'user': the user's own version control. */
    profile?: 'roster' | 'user';
  } = {},
): Promise<GitResult> {
  const label = `${path.basename(cwd)}: git ${args.slice(0, 2).join(" ")} #${Math.random().toString(36).slice(2, 6)}`;
  running.add(label);
  started++;
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      args as string[],
      {
        cwd,
        env: { ...process.env, ...(options.profile === 'user' ? USER_ENV : QUIET_ENV), ...options.env },
        encoding: 'buffer',
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 1) : 0;
        running.delete(label);
        resolve({ code, stdout: stdout ?? Buffer.alloc(0), stderr: (stderr ?? Buffer.alloc(0)).toString('utf8') });
      },
    );
    // Out of time: the whole tree of that one git ends (a hook's own programs too), and nothing else.
    const timer = setTimeout(() => endChild(child), options.timeoutMs ?? 60_000);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => err.push(chunk));
    whenEnded(
      child,
      (code, outputHeld) => {
        // Otherwise execFile's own answer above is the result (it comes with the same 'close').
        if (!outputHeld) return;
        running.delete(label);
        resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8'), outputHeld: true });
      },
      () => clearTimeout(timer),
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}


async function git(cwd: string, args: readonly string[], options?: Parameters<typeof runGit>[2]): Promise<Buffer> {
  const result = await runGit(cwd, args, options);
  if (result.code !== 0) throw new GitError(args, result);
  return result.stdout;
}

const text = (buffer: Buffer) => buffer.toString('utf8').trim();

export async function isRepository(folder: string): Promise<boolean> {
  return (await runGit(folder, ['rev-parse', '--git-dir'])).code === 0;
}

export async function remoteUrl(folder: string, remote = 'origin'): Promise<string | undefined> {
  const result = await runGit(folder, ['remote', 'get-url', remote]);
  return result.code === 0 ? text(result.stdout) : undefined;
}

export async function readRef(folder: string, ref: string): Promise<string | undefined> {
  const result = await runGit(folder, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return result.code === 0 ? text(result.stdout) : undefined;
}

/** path → blob id of every file in a commit. */
export async function listTree(folder: string, commit: string): Promise<Map<string, string>> {
  const out = await git(folder, ['ls-tree', '-r', '-z', commit]);
  const files = new Map<string, string>();
  for (const line of out.toString('utf8').split('\0')) {
    if (line === '') continue;
    const tab = line.indexOf('\t');
    const [, type, id] = line.slice(0, tab).split(' ');
    if (type === 'blob' && id) files.set(line.slice(tab + 1), id);
  }
  return files;
}

/** Reads many blobs with one git process. */
export async function readBlobs(folder: string, ids: readonly string[]): Promise<Map<string, Buffer>> {
  const blobs = new Map<string, Buffer>();
  if (ids.length === 0) return blobs;
  const out = await git(folder, ['cat-file', '--batch'], { input: `${ids.join('\n')}\n` });
  let at = 0;
  while (at < out.length) {
    const end = out.indexOf(0x0a, at);
    if (end < 0) break;
    const [id, type, size] = out.subarray(at, end).toString('utf8').split(' ');
    at = end + 1;
    if (type === 'missing' || size === undefined) continue;
    const length = Number(size);
    blobs.set(id!, out.subarray(at, at + length));
    at += length + 1;
  }
  return blobs;
}

export async function writeBlob(folder: string, data: string | Buffer): Promise<string> {
  return text(await git(folder, ['hash-object', '-w', '--stdin'], { input: data }));
}

/** Builds a tree from path → blob id without going near the user's index. */
export async function writeTree(folder: string, files: ReadonlyMap<string, string>): Promise<string> {
  const indexFile = path.join(os.tmpdir(), `ludyn-team-index-${randomBytes(6).toString('hex')}`);
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    const lines = [...files].map(([file, id]) => `100644 blob ${id}\t${file}\n`).join('');
    await git(folder, ['update-index', '--add', '--index-info'], { input: lines, env });
    return text(await git(folder, ['write-tree'], { env }));
  } finally {
    rmSync(indexFile, { force: true });
  }
}

export async function commitTree(folder: string, tree: string, parents: readonly string[], message: string): Promise<string> {
  return text(await git(folder, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message]));
}

export async function updateRef(folder: string, ref: string, commit: string): Promise<void> {
  await git(folder, ['update-ref', ref, commit]);
}

/**
 * Moves `ref` to `commit` only if it still points at `old` (undefined: only if it does not exist yet). "Does not exist"
 * uses update-ref's own `create` command, not an all-zero id, so it works whatever the length of the repository's ids
 * (SHA-1 or SHA-256).
 */
export async function updateRefIf(folder: string, ref: string, commit: string, old: string | undefined): Promise<boolean> {
  const command = old === undefined ? `create ${ref} ${commit}\n` : `update ${ref} ${commit} ${old}\n`;
  return (await runGit(folder, ['update-ref', '--stdin'], { input: command })).code === 0;
}

/** Deletes `ref` only if it still points at `old`. */
export async function deleteRefIf(folder: string, ref: string, old: string): Promise<boolean> {
  return (await runGit(folder, ['update-ref', '-d', ref, old])).code === 0;
}

export async function deleteRef(folder: string, ref: string): Promise<void> {
  await runGit(folder, ['update-ref', '-d', ref]);
}

export async function isAncestor(folder: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await runGit(folder, ['merge-base', '--is-ancestor', ancestor, descendant])).code === 0;
}

/** Which of the given refs the remote has, and at which commit. */
export async function remoteRefs(folder: string, refs: readonly string[], remote = 'origin'): Promise<Map<string, string>> {
  const out = await git(folder, ['ls-remote', remote, ...refs], { timeoutMs: 60_000 });
  const found = new Map<string, string>();
  for (const line of text(out).split('\n')) {
    const [id, ref] = line.split('\t');
    if (id && ref) found.set(ref, id);
  }
  return found;
}

/** Copies the remote's ref to a local one, even when the remote's history was rewritten. */
export async function fetchRef(folder: string, remoteRef: string, localRef: string, remote = 'origin'): Promise<void> {
  await git(folder, ['fetch', '--no-tags', '--no-write-fetch-head', remote, `+${remoteRef}:${localRef}`], { timeoutMs: 120_000 });
}

export type PushOutcome = 'ok' | 'behind' | 'refused';

/**
 * Pushes without force. 'behind' means someone else pushed first (fetch, merge and try
 * again); 'refused' means the host would not take the ref at all.
 */
export async function pushRef(folder: string, commit: string, remoteRef: string, remote = 'origin'): Promise<{ outcome: PushOutcome; message: string }> {
  const result = await runGit(folder, ['push', '--no-verify', '--porcelain', remote, `${commit}:${remoteRef}`], { timeoutMs: 120_000 });
  const message = `${result.stdout.toString('utf8')}\n${result.stderr}`.trim();
  if (result.code === 0) return { outcome: 'ok', message };
  if (/non-fast-forward|fetch first|\[rejected\].*(behind|stale)|failed to update ref|cannot lock ref/i.test(message)) return { outcome: 'behind', message };
  if (/deny|denied|refus|protected|not allowed|hook declined|forbidden|invalid refname/i.test(message) && !/could not read|authentication|permission to .* denied to|repository not found|terminal prompts disabled/i.test(message)) {
    return { outcome: 'refused', message };
  }
  throw new GitError(['push'], result);
}

// ---- the user's own work, read only ----------------------------------------------------------

/** Files changed but not committed (including new files), relative to the project folder. */
export async function uncommittedFiles(folder: string): Promise<string[]> {
  // A read: never takes git's optional locks.
  const out = await git(folder, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const files: string[] = [];
  const parts = out.toString('utf8').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    files.push(entry.slice(3));
    // A rename lists the old name next; it is not being worked on any more.
    if (entry[0] === 'R' || entry[0] === 'C') i++;
  }
  return files;
}

const MAIN_BRANCHES = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'];

/**
 * The branch the user is on, and the files changed by its commits that the main branch (what origin/HEAD points at,
 * else main or master) does not have yet. null: git gave no answer (a lock, no time), so that one is not known and is
 * asked again.
 */
export async function branchFacts(folder: string): Promise<{ unmerged: string[] | null; branch: string | null }> {
  const on = await runGit(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  // Exit 1: on no branch (a commit is checked out), which is an answer.
  const branch = on.code === 0 ? text(on.stdout) : on.code === 1 ? 'HEAD' : null;
  return { unmerged: await unmergedFiles(folder), branch };
}

async function unmergedFiles(folder: string): Promise<string[] | null> {
  const refs = await runGit(folder, ['for-each-ref', '--format=%(refname) %(symref)', 'refs/remotes/origin/HEAD', ...MAIN_BRANCHES]);
  if (refs.code !== 0) return null;
  const found = new Map(text(refs.stdout).split('\n').map((line) => line.trim().split(' ')).map(([name, target]) => [name ?? '', target] as const));
  const main = found.get('refs/remotes/origin/HEAD') ?? MAIN_BRANCHES.find((name) => found.has(name));
  if (!main) return [];
  const diff = await runGit(folder, ['diff', '--name-only', '-z', `${main}...HEAD`]);
  if (diff.code === 0) return diff.stdout.toString('utf8').split('\0').filter((file) => file !== '');
  // Exit 1: the two branches have nothing in common, so there is nothing to compare; that is an answer too.
  return (await runGit(folder, ['merge-base', main, 'HEAD'])).code === 1 ? [] : null;
}

export async function currentBranch(folder: string): Promise<string> {
  const result = await runGit(folder, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return result.code === 0 ? text(result.stdout) : '';
}

// ---- git LFS file locks ----------------------------------------------------

export interface LfsLock {
  id: string;
  path: string;
  owner: string;
  lockedAt: string;
}

/** Whether the repository stores anything with LFS (its .gitattributes mentions filter=lfs). */
export function usesLfs(folder: string): boolean {
  try {
    return /filter=lfs/.test(readFileSync(path.join(folder, '.gitattributes'), 'utf8'));
  } catch {
    return false;
  }
}

/** The host's locks, or the reason there are none (no LFS, host without locking, …). */
export async function lfsLocks(folder: string): Promise<{ locks: LfsLock[] } | { unavailable: string }> {
  const result = await runGit(folder, ['lfs', 'locks', '--json'], { timeoutMs: 60_000 });
  if (result.code !== 0) return { unavailable: result.stderr.trim() || `git lfs locks exit code ${result.code}` };
  try {
    const list = JSON.parse(result.stdout.toString('utf8')) as Array<{ id: string; path: string; owner?: { name?: string }; locked_at?: string }>;
    return { locks: list.map((lock) => ({ id: String(lock.id), path: lock.path, owner: lock.owner?.name ?? '', lockedAt: lock.locked_at ?? '' })) };
  } catch {
    return { unavailable: 'git lfs locks did not answer in JSON' };
  }
}

export async function lfsLock(folder: string, file: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await runGit(folder, ['lfs', 'lock', '--json', '--', file], { timeoutMs: 60_000 });
  return result.code === 0 ? { ok: true } : { ok: false, message: result.stderr.trim() || result.stdout.toString('utf8').trim() };
}

export async function lfsUnlock(folder: string, file: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await runGit(folder, ['lfs', 'unlock', '--json', '--', file], { timeoutMs: 60_000 });
  return result.code === 0 ? { ok: true } : { ok: false, message: result.stderr.trim() || result.stdout.toString('utf8').trim() };
}
