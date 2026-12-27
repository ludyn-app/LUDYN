import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { BranchTree, FileGroups, GitBranches, GitDiff, GitFile, GitOutcome, GitStatus } from '../../shared/api-types.ts';
import { MEMBER_TRAILER, readBranchTree, type SimulationCache } from './branch-tree.ts';
import type { FileMarks } from './file-marks.ts';
import type { Origins } from './origins.ts';
import { ApiError, conflict, unprocessable } from '../errors.ts';
import { runGit, type GitResult } from '../people/git.ts';

// The user's own version control in LUDYN. Every step is the user's git, run with the user's settings, hooks and
// credential helper; LUDYN never handles credentials. Nothing here can lose work: no discard, reset, stash, clean,
// branch deletion, force push or rebase.

const SECOND = 1000;
const LIMIT = { read: 15 * SECOND, commit: 10 * 60 * SECOND, network: 5 * 60 * SECOND };
/** Above this a diff is not shown, only its size. */
export const DIFF_LIMIT_BYTES = 1024 * 1024;

const decode = (buffer: Buffer) => buffer.toString('utf8');
/** What git said, as it said it: the panel shows this. */
const said = (result: GitResult) => [decode(result.stdout), result.stderr].filter((part) => part.trim() !== '').join('\n').trim();

/** The remotes are read again after this long, or at once after a push, pull, fetch or branch change. */
const REMOTES_FOR_MS = 10 * SECOND;

interface ProjectGit {
  queue: Promise<unknown>;
  /**
   * Kept between reads so a status read is one git process (each process costs about 30 ms of CPU on Windows, mostly
   * starting up): where the repository's git folder is, and its remotes for a while.
   */
  gitDir: string | null;
  remotes: { names: string[]; at: number } | null;
  /** The status read under way, shared by everyone who asks meanwhile, so reads never pile up. */
  reading: Promise<GitStatus> | null;
}

export class VersionControl {
  #folderOf: (projectId: string) => string;
  /** The names on a project's roster: a LUDYN-Member trailer counts only when it names one of them. */
  #rosterOf: (projectId: string) => string[];
  /** Merge simulations, per project (branch-tree.ts). */
  #simulations = new Map<string, SimulationCache>();
  /** Who changed which file (file-marks.ts); absent in tests that do not need it. */
  #marks: FileMarks | null;
  /** The setting git.memberTrailer for a project. */
  #trailerOn: (projectId: string) => boolean;
  /** A member's name on a project's roster, or undefined. */
  #memberName: (projectId: string, memberId: string) => string | undefined;
  /** A line's origin (自研點子 2.6): told of each commit made here; set once both exist. */
  #origins: Origins | null = null;
  #projects = new Map<string, ProjectGit>();
  #fetched = new Set<string>();

  constructor(
    folderOf: (projectId: string) => string,
    rosterOf: (projectId: string) => string[] = () => [],
    more: { marks?: FileMarks; trailerOn?(projectId: string): boolean; memberName?(projectId: string, memberId: string): string | undefined } = {},
  ) {
    this.#folderOf = folderOf;
    this.#rosterOf = rosterOf;
    this.#marks = more.marks ?? null;
    this.#trailerOn = more.trailerOn ?? (() => true);
    this.#memberName = more.memberName ?? (() => undefined);
  }

  /** Set once, after the origins record is made (it works in this queue). */
  useOrigins(origins: Origins): void {
    this.#origins = origins;
  }

  /** The changed files in groups by who changed them (priority 2-2). */
  async groups(projectId: string): Promise<FileGroups> {
    const status = await this.status(projectId);
    if (!status.repository || !this.#marks) return { several: [], members: [], unrecorded: status.repository ? status.files.map((file) => file.path) : [] };
    return this.#marks.groups(projectId, status.files.map((file) => ({ path: file.path, from: file.from ?? null })));
  }

  /** The user says who changed a file ("分給誰…"). */
  assign(projectId: string, input: Record<string, unknown>): void {
    const file = typeof input['path'] === 'string' ? input['path'] : '';
    const memberId = typeof input['memberId'] === 'string' ? input['memberId'] : '';
    if (file === '' || file.includes('\0')) throw unprocessable('invalid_paths', 'path must be a file path.');
    if (!this.#marks || this.#memberName(projectId, memberId) === undefined) throw unprocessable('invalid_member', 'That member is not in this project.');
    this.#marks.assign(projectId, file, memberId);
  }

  /**
   * "Commit this group": only these files, whatever else is staged. A rename's old name goes in too. The author is the
   * user's own git settings; with git.memberTrailer on, the last line names the member (`git commit --trailer`).
   */
  commitGroup(projectId: string, input: Record<string, unknown>): Promise<GitOutcome> {
    const files = pathsInput(input['paths']);
    const message = input['message'];
    if (typeof message !== 'string' || message.trim() === '') throw unprocessable('invalid_message', 'Write a commit message first.');
    if (message.length > 20_000) throw unprocessable('invalid_message', 'The commit message must be at most 20,000 characters.');
    const memberId = typeof input['memberId'] === 'string' ? input['memberId'] : null;
    const name = memberId ? this.#memberName(projectId, memberId) : undefined;
    if (memberId && name === undefined) throw unprocessable('invalid_member', 'That member is not in this project.');
    // A name on one line: a line break would start a line of its own in the message.
    const trailer = name !== undefined && this.#trailerOn(projectId) ? name.replace(/[\r\n]+/g, ' ').trim() : '';
    return this.#change(projectId, async (folder) => {
      const status = await this.#readStatus(folder, this.#state(projectId));
      if (!status.repository) throw conflict('git_not_a_repository', 'LUDYN found no git history in this folder. Run git init there first, then try again.');
      const all = [...new Set(files.flatMap((file) => [file, ...status.files.filter((one) => one.path === file && one.from).map((one) => one.from!)]))];
      // Only what has changes not staged yet is added (a deleted file too); a rename already staged is in the index with
      // both names, and its old name is no longer anywhere git add could find it.
      const toAdd = files.filter((file) => status.files.some((one) => one.path === file && (one.unstaged !== null || one.untracked)));
      if (toAdd.length > 0) {
        const added = await this.#run(folder, ['add', '-A', '--', ...toAdd], LIMIT.read);
        if (added.code !== 0) return outcome(added);
      }
      const args = ['commit', '--only', '-F', '-', ...(trailer ? ['--trailer', `${MEMBER_TRAILER}: ${trailer}`] : []), '--', ...all];
      const quests = this.#origins?.questsBefore(projectId, all) ?? [];
      const result = await this.#run(folder, args, LIMIT.commit, message);
      if (result.code === 0) await this.#origins?.committed(projectId, folder, { memberId, quests }).catch(() => {});
      return outcome(result);
    });
  }

  #state(projectId: string): ProjectGit {
    let state = this.#projects.get(projectId);
    if (!state) this.#projects.set(projectId, (state = { queue: Promise.resolve(), reading: null, gitDir: null, remotes: null }));
    return state;
  }

  /** A read: never takes git's optional locks, so a member's own git in the same folder is never blocked by it. */
  #read(folder: string, args: string[], timeoutMs = LIMIT.read) {
    return runGit(folder, ['--no-optional-locks', ...args], { profile: 'user', timeoutMs });
  }

  /** A change: one at a time per project. */
  #change<T>(projectId: string, work: (folder: string) => Promise<T>): Promise<T> {
    const state = this.#state(projectId);
    const run = async () => {
      try {
        return await work(this.#folderOf(projectId));
      } finally {
        state.remotes = null;
      }
    };
    const next = state.queue.then(run, run);
    state.queue = next.catch(() => {});
    return next;
  }

  /** Work on a project's git that another part of LUDYN does (a quest's own branch), in turn with these. */
  inTurn<T>(projectId: string, work: (folder: string) => Promise<T>): Promise<T> {
    return this.#change(projectId, work);
  }

  #run(folder: string, args: string[], timeoutMs: number, input?: string) {
    return runGit(folder, args, { profile: 'user', timeoutMs, ...(input === undefined ? {} : { input }) });
  }

  // ---- reading ---------------------------------------------------------------------------------

  status(projectId: string): Promise<GitStatus> {
    const state = this.#state(projectId);
    if (state.reading) return state.reading;
    const reading = this.#readStatus(this.#folderOf(projectId), state).finally(() => {
      state.reading = null;
    });
    state.reading = reading;
    return reading;
  }

  /** When the newest commit here was made, or null when there is none (the progress page). */
  async lastCommitAt(projectId: string): Promise<string | null> {
    const log = await this.#read(this.#folderOf(projectId), ['log', '-1', '--format=%cI']);
    return log.code === 0 ? decode(log.stdout).trim() || null : null;
  }

  async #readStatus(folder: string, state: ProjectGit): Promise<GitStatus> {
    if (state.gitDir === null) {
      // Not known yet (or not a repository last time): one process tells both whether it is one and where its git folder is.
      const found = await this.#read(folder, ['rev-parse', '--is-inside-work-tree', '--absolute-git-dir']);
      const [inside, gitDir] = decode(found.stdout).split('\n').map((line) => line.trim());
      if (found.code !== 0 || inside !== 'true' || !gitDir) return { repository: false };
      state.gitDir = gitDir;
    }
    // Taken now: a change finishing meanwhile clears what is kept, and this read must not answer with no remotes.
    const gitDir = state.gitDir;
    const kept = state.remotes;
    const remotesStale = kept === null || Date.now() - kept.at > REMOTES_FOR_MS;
    const [status, remotes] = await Promise.all([
      this.#read(folder, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
      remotesStale ? this.#read(folder, ['remote']) : Promise.resolve(null),
    ]);
    if (status.code !== 0) {
      // The folder may have stopped being a repository: find out afresh next time.
      state.gitDir = null;
      state.remotes = null;
      const again = await this.#read(folder, ['rev-parse', '--is-inside-work-tree']);
      if (again.code !== 0) return { repository: false };
      throw gitFailed(status);
    }
    const names = remotes ? decode(remotes.stdout).split('\n').map((line) => line.trim()).filter(Boolean) : (kept?.names ?? []);
    if (remotes) state.remotes = { names, at: Date.now() };
    const parsed = parseStatus(status.stdout);
    // A merge under way leaves MERGE_HEAD in the git folder (a worktree's own folder for a worktree).
    const merging = existsSync(path.join(gitDir, 'MERGE_HEAD'));
    return { repository: true, ...parsed, merging, remotes: names };
  }

  async diff(projectId: string, file: string, staged: boolean): Promise<GitDiff> {
    const folder = this.#folderOf(projectId);
    const status = await this.status(projectId);
    if (!status.repository) throw conflict('git_not_a_repository', 'LUDYN found no git history in this folder. Run git init there first, then try again.');
    const entry = status.files.find((one) => one.path === file);
    if (!entry) throw unprocessable('git_no_such_change', 'This file has no change.');
    // Size first: a big file is not diffed at all.
    const size = staged ? await this.#stagedSize(folder, file) : fileSize(path.join(folder, file));
    if (size > DIFF_LIMIT_BYTES) return { path: file, staged, binary: false, tooLarge: true, size, text: '' };
    if (entry.untracked) {
      // git diff --no-index exits with 1 when the files differ; that is the normal case here.
      const result = await this.#read(folder, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--numstat', '--', nullDevice(), file]);
      if (isBinary(result.stdout)) return { path: file, staged, binary: true, tooLarge: false, size, text: '' };
      const text = await this.#read(folder, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--', nullDevice(), file]);
      return { path: file, staged, binary: false, tooLarge: false, size, text: decode(text.stdout) };
    }
    const base = ['diff', '--no-color', '--no-ext-diff', ...(staged ? ['--cached'] : [])];
    const numstat = await this.#read(folder, [...base, '--numstat', '--', file]);
    if (isBinary(numstat.stdout)) return { path: file, staged, binary: true, tooLarge: false, size, text: '' };
    const result = await this.#read(folder, [...base, '--', file]);
    if (result.code !== 0) throw gitFailed(result);
    return { path: file, staged, binary: false, tooLarge: false, size, text: decode(result.stdout) };
  }

  async #stagedSize(folder: string, file: string): Promise<number> {
    const result = await this.#read(folder, ['cat-file', '-s', `:${file}`]);
    return result.code === 0 ? Number(decode(result.stdout).trim()) || 0 : 0;
  }

  /** The branch tree (priority 2-1): read only; the merge simulation leaves no object in the repository. */
  branchTree(projectId: string): Promise<BranchTree> {
    let cache = this.#simulations.get(projectId);
    if (!cache) this.#simulations.set(projectId, (cache = new Map()));
    if (cache.size > 500) cache.clear();
    return readBranchTree(this.#folderOf(projectId), this.#rosterOf(projectId), cache);
  }

  async branches(projectId: string): Promise<GitBranches> {
    const folder = this.#folderOf(projectId);
    const result = await this.#read(folder, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
    if (result.code !== 0) throw gitFailed(result);
    return { branches: decode(result.stdout).split('\n').map((line) => line.trim()).filter(Boolean) };
  }

  // ---- changing --------------------------------------------------------------------------------

  stage(projectId: string, paths: unknown): Promise<GitOutcome> {
    const files = pathsInput(paths);
    return this.#change(projectId, async (folder) => outcome(await this.#run(folder, ['add', '--', ...files], LIMIT.read)));
  }

  /** Only takes the files out of the next commit; their contents stay as they are. */
  unstage(projectId: string, paths: unknown): Promise<GitOutcome> {
    const files = pathsInput(paths);
    return this.#change(projectId, async (folder) => outcome(await this.#run(folder, ['restore', '--staged', '--', ...files], LIMIT.read)));
  }

  /** The message goes in through stdin, never on the command line; the user's hooks run as usual. */
  commit(projectId: string, message: unknown): Promise<GitOutcome> {
    if (typeof message !== 'string' || message.trim() === '') throw unprocessable('invalid_message', 'Write a commit message first.');
    if (message.length > 20_000) throw unprocessable('invalid_message', 'The commit message must be at most 20,000 characters.');
    return this.#change(projectId, async (folder) => {
      const result = await this.#run(folder, ['commit', '-F', '-'], LIMIT.commit, message);
      if (result.code === 0) await this.#origins?.committed(projectId, folder, { memberId: null, quests: [] }).catch(() => {});
      return outcome(result);
    });
  }

  /** Never with a force option; a refusal is shown as git wrote it. Without an upstream: -u to the first remote. */
  push(projectId: string): Promise<GitOutcome> {
    return this.#change(projectId, async (folder) => {
      const status = await this.#readStatus(folder, this.#state(projectId));
      if (!status.repository) throw conflict('git_not_a_repository', 'LUDYN found no git history in this folder. Run git init there first, then try again.');
      if (status.detached || !status.branch) throw conflict('git_detached', 'There is no branch to push (detached HEAD).');
      if (status.remotes.length === 0) throw conflict('git_no_remote', 'This project has no remote.');
      const remote = status.remotes.includes('origin') ? 'origin' : status.remotes[0]!;
      const args = status.upstream ? ['push', '--porcelain'] : ['push', '--porcelain', '-u', remote, status.branch];
      return outcome(await this.#run(folder, args, LIMIT.network));
    });
  }

  /** Only a fast-forward; anything else is git's own message and the terminal's job. */
  pull(projectId: string): Promise<GitOutcome> {
    return this.#change(projectId, async (folder) => outcome(await this.#run(folder, ['pull', '--ff-only'], LIMIT.network)));
  }

  fetch(projectId: string): Promise<GitOutcome> {
    return this.#change(projectId, async (folder) => {
      const done = outcome(await this.#run(folder, ['fetch'], LIMIT.network));
      if (done.ok) this.#fetched.add(projectId);
      return done;
    });
  }

  /**
   * Whether the user pressed Fetch on the Git page for this project in this run and it worked: the design doc compares
   * with the upstream only then (LUDYN never fetches in the background).
   */
  fetchedThisRun(projectId: string): boolean {
    return this.#fetched.has(projectId);
  }

  /** Creates and switches to a new branch, or switches to an existing one. The name is checked by git first. */
  branch(projectId: string, input: Record<string, unknown>): Promise<GitOutcome> {
    const name = typeof input['name'] === 'string' ? input['name'].trim() : '';
    if (name === '' || name.length > 200) throw unprocessable('invalid_branch', 'Give the branch a name.', { name });
    // A leading dash could be read as an option; git refuses such branch names anyway.
    if (name.startsWith('-')) throw unprocessable('invalid_branch', 'A branch name cannot start with a dash.', { name });
    const create = input['create'] === true;
    return this.#change(projectId, async (folder) => {
      const check = await this.#run(folder, ['check-ref-format', '--branch', name], LIMIT.read);
      if (check.code !== 0) throw unprocessable('invalid_branch', `git does not accept this branch name: ${name}`, { name });
      if (!create) {
        const known = (await this.branches(projectId)).branches;
        if (!known.includes(name)) throw unprocessable('git_no_such_branch', `There is no branch called ${name}.`, { name });
      }
      // "--" ends the options: a name can never be read as one.
      return outcome(await this.#run(folder, create ? ['switch', '-c', name, '--'] : ['switch', name, '--'], LIMIT.read));
    });
  }
}

/** git could not do a read: what it wrote goes to the window as it is. */
function gitFailed(result: GitResult): ApiError {
  return new ApiError(409, 'git_failed', said(result), { output: said(result) });
}

function outcome(result: GitResult): GitOutcome {
  return { ok: result.code === 0, output: said(result), ...(result.outputHeld ? { outputHeld: true as const } : {}) };
}

function pathsInput(input: unknown): string[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 10_000 || !input.every((item) => typeof item === 'string' && item !== '' && !item.includes('\0'))) {
    throw unprocessable('invalid_paths', 'paths must be a non-empty list of file paths.');
  }
  return input as string[];
}

const nullDevice = () => (process.platform === 'win32' ? 'NUL' : '/dev/null');

/** numstat writes "-\t-\t" for a file git sees as binary. */
const isBinary = (numstat: Buffer) => decode(numstat).startsWith('-\t-\t');

function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/** `git status --porcelain=v2 --branch -z`, read field by field (paths can hold any character but NUL). */
export function parseStatus(output: Buffer): Omit<Extract<GitStatus, { repository: true }>, 'repository' | 'merging' | 'remotes'> {
  const records = decode(output).split('\0');
  let branch: string | null = null;
  let detached = false;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let initial = false;
  const files: GitFile[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    if (record === '') continue;
    if (record.startsWith('# ')) {
      const [, key, ...rest] = record.split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') initial = value === '(initial)';
      else if (key === 'branch.head') {
        detached = value === '(detached)';
        branch = detached ? null : value;
      } else if (key === 'branch.upstream') upstream = value;
      else if (key === 'branch.ab') {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }
    const kind = record[0];
    if (kind === '?') files.push({ path: record.slice(2), staged: null, unstaged: null, untracked: true, conflicted: false, from: null });
    else if (kind === '1') {
      const fields = record.split(' ');
      files.push(changed(fields[1]!, fields.slice(8).join(' '), null));
    } else if (kind === '2') {
      const fields = record.split(' ');
      // The original path is the next NUL-separated field.
      files.push(changed(fields[1]!, fields.slice(9).join(' '), records[++index] ?? null));
    } else if (kind === 'u') {
      const fields = record.split(' ');
      files.push({ path: fields.slice(10).join(' '), staged: null, unstaged: null, untracked: false, conflicted: true, from: null });
    }
  }
  return { branch, detached, upstream, ahead, behind, initial, files };
}

function changed(xy: string, file: string, from: string | null): GitFile {
  const code = (letter: string | undefined) => (letter === undefined || letter === '.' ? null : letter);
  return { path: file, staged: code(xy[0]), unstaged: code(xy[1]), untracked: false, conflicted: false, from };
}
