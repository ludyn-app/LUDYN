import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FileOrigin, OriginCommit, OriginSide, RecentOrigins } from '../../shared/api-types.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import { runGit, type GitResult } from '../people/git.ts';
import { MEMBER_TRAILER } from './branch-tree.ts';
import type { FileMarks } from './file-marks.ts';

// A line's origin: which commit last changed a line (git blame), and which member and quest that commit belongs to,
// from what LUDYN recorded at the moment it happened. Nothing is guessed from times, author names or commit
// messages; what cannot be told is "not sure" with the reason. Nothing here changes git: the user's answer is only
// LUDYN's own record.
//
// Recorded (only ever added to, table commit_origins):
// - a member's turn: a member's terminal is started with GIT_REFLOG_ACTION=ludyn-<member ID> (reflogMarker), so git
//   writes that mark in HEAD's reflog for what is done from it. A commit made during the turn (its committer time in
//   the turn) under the member's own mark: that member. A commit made with `git commit` during the turn without any
//   mark (the user's own terminal, or a CLI that dropped the variable): not sure, "maybe" the members running then.
//   The Git page's commits and merges run in the same queue and are recorded first; pulls, checkouts, rebases, resets,
//   cherry-picks and reverts without the mark are never taken;
// - the Git page's commits: "commit this group" names the member, a plain commit names nobody; the quest when the
//   group's files all came from turns of one quest;
// - a quest's own branch merged back: its commits belong to that quest;
// - the user's own answer, which counts over the rest.

const SECOND = 1000;
const LIMIT = { read: 15 * SECOND, blame: 60 * SECOND };
/** Above this a file's origin is not read, as the Changes tab does not show its diff. */
export const ORIGIN_LIMIT_BYTES = 1024 * 1024;
/** Reflog entries looked at when a turn ends (newest first). */
const REFLOG_ENTRIES = 500;
/** Files in "changed lately". */
const RECENT_FILES = 30;
const ZERO = /^0{40}$/;

const decode = (buffer: Buffer) => buffer.toString('utf8');
const said = (result: GitResult) => [decode(result.stdout), result.stderr].filter((part) => part.trim() !== '').join('\n').trim();

type Basis = 'round' | 'running' | 'page' | 'group' | 'quest-branch' | 'group-quests' | 'user';

interface Row {
  id: number;
  sha: string;
  side: 'member' | 'quest';
  basis: Basis;
  member_id: string | null;
  member_name: string | null;
  quest_id: string | null;
  quest_title: string | null;
  detail: string;
  at: string;
}

export interface OriginsOptions {
  db: DatabaseSync;
  folderOf(projectId: string): string | undefined;
  projectOf(memberId: string): string | undefined;
  rosterOf(projectId: string): Array<{ id: string; name: string }>;
  memberName(memberId: string): string | undefined;
  /** A quest's main quest (a part reads its main quest's), when it is in this project. */
  mainQuest(projectId: string, questId: string): { id: string; title: string } | undefined;
  /** The working folders of a member's quest branches. */
  foldersOf(memberId: string): string[];
  /** Work on a project's git in turn with the Git page's changes (VersionControl.inTurn). */
  inTurn<T>(projectId: string, work: (folder: string) => Promise<T>): Promise<T>;
  marks?: FileMarks;
  clock?: () => number;
}

interface Running {
  projectId: string;
  start: number;
  /** Every other member of the project who ran at some time during this turn. */
  others: Set<string>;
}

const read = (folder: string, args: string[], timeoutMs = LIMIT.read) => runGit(folder, ['--no-optional-locks', ...args], { profile: 'user', timeoutMs });

/** A path inside the project, as git and the Changes tab write it (forward slashes), or a 422. */
function projectPath(input: unknown): string {
  if (typeof input !== 'string' || input.trim() === '' || input.includes('\0') || input.length > 4096) throw unprocessable('invalid_path', 'Give a file path inside the project.');
  const file = input.replace(/\\/g, '/');
  if (path.isAbsolute(file) || /^[a-zA-Z]:/.test(file) || file.split('/').some((part) => part === '..')) throw unprocessable('invalid_path', 'Give a file path inside the project.');
  return file.replace(/^\.\/+/, '');
}

function startsBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8000).includes(0);
}

function firstBytes(file: string): Buffer {
  const handle = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(8000);
    const length = readSync(handle, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, length);
  } finally {
    closeSync(handle);
  }
}

interface Blamed {
  lines: FileOrigin['lines'];
  commits: Map<string, { subject: string; author: string; at: string; previous: { sha: string; path: string } | null }>;
}

/** git blame --porcelain: a header line per line, the commit's details the first time it appears, then the text. */
export function parseBlame(output: string): Blamed {
  const lines: FileOrigin['lines'] = [];
  const commits: Blamed['commits'] = new Map();
  let current: { sha: string; from: number; n: number } | null = null;
  let details: { subject: string; author: string; at: string; previous: { sha: string; path: string } | null } | null = null;
  for (const line of output.split('\n')) {
    if (current === null) {
      const header = /^([0-9a-f]{40}) (\d+) (\d+)/.exec(line);
      if (!header) continue;
      current = { sha: header[1]!, from: Number(header[2]), n: Number(header[3]) };
      details = commits.has(current.sha) ? null : { subject: '', author: '', at: '', previous: null };
      continue;
    }
    if (line.startsWith('\t')) {
      const text = line.slice(1).replace(/\r$/, '');
      const committed = !ZERO.test(current.sha);
      lines.push({ n: current.n, text, sha: committed ? current.sha : null, from: committed ? current.from : null });
      if (details && committed) commits.set(current.sha, details);
      current = null;
      details = null;
      continue;
    }
    if (!details) continue;
    const space = line.indexOf(' ');
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? '' : line.slice(space + 1);
    if (key === 'summary') details.subject = value;
    else if (key === 'author') details.author = value;
    else if (key === 'author-time') details.at = new Date(Number(value) * SECOND).toISOString();
    else if (key === 'previous') {
      const at = value.indexOf(' ');
      if (at > 0) details.previous = { sha: value.slice(0, at), path: value.slice(at + 1) };
    }
  }
  return { lines, commits };
}

export class Origins {
  #o: OriginsOptions;
  #running = new Map<string, Running>();

  constructor(options: OriginsOptions) {
    this.#o = options;
  }

  #now(): number {
    return (this.#o.clock ?? Date.now)();
  }

  #insert(projectId: string, sha: string, row: Partial<Row> & { side: Row['side']; basis: Basis }): void {
    this.#o.db
      .prepare('INSERT INTO commit_origins (project_id, sha, side, basis, member_id, member_name, quest_id, quest_title, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(projectId, sha, row.side, row.basis, row.member_id ?? null, row.member_name ?? null, row.quest_id ?? null, row.quest_title ?? null, row.detail ?? '[]', new Date(this.#now()).toISOString());
  }

  #rows(projectId: string, shas: readonly string[]): Row[] {
    if (shas.length === 0) return [];
    const select = this.#o.db.prepare('SELECT * FROM commit_origins WHERE project_id = ? AND sha = ? ORDER BY id');
    return shas.flatMap((sha) => select.all(projectId, sha) as unknown as Row[]);
  }

  // ---- recording ---------------------------------------------------------------------------------

  /** A member's turn began. */
  turnBegan(memberId: string): void {
    const projectId = this.#o.projectOf(memberId);
    if (!projectId) return;
    const turn: Running = { projectId, start: this.#now(), others: new Set() };
    for (const [otherId, other] of this.#running) {
      if (other.projectId !== projectId || otherId === memberId) continue;
      other.others.add(memberId);
      turn.others.add(otherId);
    }
    this.#running.set(memberId, turn);
  }

  /** A member's turn ended: the commits made with `git commit` meanwhile are recorded (resolves once written). */
  async turnEnded(memberId: string): Promise<void> {
    const turn = this.#running.get(memberId);
    if (!turn) return;
    this.#running.delete(memberId);
    const end = this.#now();
    const projectFolder = this.#o.folderOf(turn.projectId);
    if (!projectFolder) return;
    const folders = [...new Set([projectFolder, ...this.#o.foldersOf(memberId)])];
    await this.#o.inTurn(turn.projectId, async () => {
      const marked = new Set<string>();
      const unmarked = new Set<string>();
      const replayed = new Set<string>();
      for (const folder of folders) {
        const made = await commitsMadeBetween(folder, turn.start, end, reflogMarker(memberId));
        for (const sha of made.marked) marked.add(sha);
        for (const sha of made.unmarked) unmarked.add(sha);
        for (const sha of made.replayed) replayed.add(sha);
      }
      const name = this.#o.memberName(memberId) ?? '';
      const others = [...turn.others].map((id) => this.#o.memberName(id)).filter((one): one is string => one !== undefined);
      const recorded = (sha: string) => this.#rows(turn.projectId, [sha]).some((row) => row.side === 'member');
      for (const sha of marked) if (!recorded(sha)) this.#insert(turn.projectId, sha, { side: 'member', basis: 'round', member_id: memberId, member_name: name });
      // From the member's terminal, but a merge or a commit made again from another (rebase, cherry-pick, revert): what
      // is in it may be someone else's work, so only a "maybe".
      for (const sha of replayed) if (!marked.has(sha) && !recorded(sha)) this.#insert(turn.projectId, sha, { side: 'member', basis: 'running', detail: JSON.stringify({ names: [name], from: 'replayed' }) });
      // Not made from a member's terminal as far as LUDYN can tell: who was running then is only a "maybe".
      for (const sha of unmarked) if (!marked.has(sha) && !recorded(sha)) this.#insert(turn.projectId, sha, { side: 'member', basis: 'running', detail: JSON.stringify([name, ...others]) });
    });
  }

  /** The quests of the turns that touched the files of a group, read before it is committed. */
  questsBefore(projectId: string, files: readonly string[]): Array<string | null> {
    return this.#o.marks?.questsFor(projectId, files) ?? [];
  }

  /**
   * A commit from the Git page went through (call inside the Git page's queue, so a turn ending meanwhile reads the
   * record): with a member ("commit this group"), that member and the quest its files all came from; without, nobody.
   */
  async committed(projectId: string, folder: string, how: { memberId: string | null; quests: Array<string | null> }): Promise<void> {
    const head = await read(folder, ['rev-parse', '--verify', '-q', 'HEAD']);
    const sha = decode(head.stdout).trim();
    if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return;
    if (how.memberId === null) {
      this.#insert(projectId, sha, { side: 'member', basis: 'page' });
      return;
    }
    this.#insert(projectId, sha, { side: 'member', basis: 'group', member_id: how.memberId, member_name: this.#o.memberName(how.memberId) ?? '' });
    if (how.quests.length === 0 || how.quests.some((quest) => quest === null)) return;
    const mains = [...new Map(how.quests.map((quest) => this.#o.mainQuest(projectId, quest!)).filter((one) => one !== undefined).map((one) => [one!.id, one!])).values()];
    if (mains.length === 1) this.#insert(projectId, sha, { side: 'quest', basis: 'group-quests', quest_id: mains[0]!.id, quest_title: mains[0]!.title });
    else if (mains.length > 1) this.#insert(projectId, sha, { side: 'quest', basis: 'group-quests', detail: JSON.stringify(mains.map((one) => one.title)) });
  }

  /** The commits a quest's branch would bring in, read before it is merged. */
  async beforeMerge(folder: string, base: string, branch: string): Promise<string[]> {
    const result = await read(folder, ['rev-list', '--max-count=2000', `refs/heads/${base}..refs/heads/${branch}`]);
    return result.code === 0 ? decode(result.stdout).split('\n').map((line) => line.trim()).filter((line) => /^[0-9a-f]{40}$/.test(line)) : [];
  }

  /** A quest's branch was merged back: its commits, and the merge itself, belong to the quest. */
  async merged(projectId: string, folder: string, questId: string, branch: string, shas: readonly string[]): Promise<void> {
    const quest = this.#o.mainQuest(projectId, questId);
    if (!quest) return;
    const head = await read(folder, ['rev-parse', '--verify', '-q', 'HEAD']);
    const merge = decode(head.stdout).trim();
    const all = [...shas];
    if (head.code === 0 && /^[0-9a-f]{40}$/.test(merge) && !all.includes(merge)) {
      all.push(merge);
      this.#insert(projectId, merge, { side: 'member', basis: 'page' });
    }
    for (const sha of all) this.#insert(projectId, sha, { side: 'quest', basis: 'quest-branch', quest_id: quest.id, quest_title: quest.title, detail: JSON.stringify([branch]) });
  }

  /** "分給誰…", "標成哪件差事…", "不對？改成…": LUDYN's own record only; git and the commit stay as they are. */
  async setByUser(projectId: string, input: Record<string, unknown>): Promise<void> {
    const sha = input['sha'];
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw unprocessable('invalid_sha', 'Give the commit as its full hash.');
    const hasMember = 'memberId' in input;
    const hasQuest = 'questId' in input;
    if (!hasMember && !hasQuest) throw unprocessable('invalid_origin', 'Give a member, a quest, or both.');
    let member: { id: string; name: string } | undefined;
    if (hasMember) {
      member = this.#o.rosterOf(projectId).find((one) => one.id === input['memberId']);
      if (!member) throw unprocessable('invalid_member', 'That member is not in this project.');
    }
    let quest: { id: string; title: string } | null | undefined;
    if (hasQuest) {
      const questId = input['questId'];
      if (questId === null) quest = null;
      else if (typeof questId !== 'string' || !(quest = this.#o.mainQuest(projectId, questId))) throw unprocessable('invalid_quest', 'That quest is not in this project.');
    }
    const folder = this.#folder(projectId);
    const exists = await read(folder, ['cat-file', '-e', `${sha}^{commit}`]);
    if (exists.code !== 0) throw notFound('commit_not_found', 'There is no such commit in this project.');
    if (member) this.#insert(projectId, sha, { side: 'member', basis: 'user', member_id: member.id, member_name: member.name });
    if (quest === null) this.#insert(projectId, sha, { side: 'quest', basis: 'user', detail: '["none"]' });
    else if (quest) this.#insert(projectId, sha, { side: 'quest', basis: 'user', quest_id: quest.id, quest_title: quest.title });
  }

  // ---- reading -----------------------------------------------------------------------------------

  #folder(projectId: string): string {
    const folder = this.#o.folderOf(projectId);
    if (!folder) throw notFound('project_not_found', 'There is no such project.');
    return folder;
  }

  async #repository(folder: string): Promise<void> {
    const found = await read(folder, ['rev-parse', '--is-inside-work-tree']);
    if (found.code !== 0 || decode(found.stdout).trim() !== 'true') throw conflict('git_not_a_repository', 'LUDYN found no git history in this folder. Run git init there first, then try again.');
  }

  /** Each line of a file with the commit that last changed it, and each commit's member and quest. */
  async file(projectId: string, query: { path: unknown; rev?: unknown }): Promise<FileOrigin> {
    const folder = this.#folder(projectId);
    const file = projectPath(query.path);
    const rev = query.rev === undefined || query.rev === null || query.rev === '' ? null : query.rev;
    if (rev !== null && (typeof rev !== 'string' || !/^[0-9a-f]{7,40}$/.test(rev))) throw unprocessable('invalid_rev', 'Give an earlier commit as its hash.');
    await this.#repository(folder);
    const empty = (size: number, binary: boolean, tooLarge: boolean): FileOrigin => ({ path: file, rev, binary, tooLarge, size, lines: [], commits: {}, uncommitted: null });
    let size: number;
    let tracked = true;
    if (rev === null) {
      const full = path.resolve(folder, file);
      const inside = path.relative(path.resolve(folder), full);
      if (inside.startsWith('..') || path.isAbsolute(inside)) throw unprocessable('invalid_path', 'Give a file path inside the project.');
      if (!existsSync(full) || !statSync(full).isFile()) throw notFound('file_not_found', 'There is no such file in this project.');
      size = statSync(full).size;
      if (size > ORIGIN_LIMIT_BYTES) return empty(size, false, true);
      if (startsBinary(firstBytes(full))) return empty(size, true, false);
      tracked = (await read(folder, ['ls-files', '--error-unmatch', '--', file])).code === 0;
      if (!tracked) {
        const text = readFileSync(full, 'utf8');
        const lines = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
        return { ...empty(size, false, false), lines: lines.map((one, index) => ({ n: index + 1, text: one, sha: null, from: null })), uncommitted: this.#uncommitted(projectId, file) };
      }
    } else {
      const sized = await read(folder, ['cat-file', '-s', `${rev}:./${file}`]);
      if (sized.code !== 0) throw notFound('file_not_found', 'There is no such file in that commit.');
      size = Number(decode(sized.stdout).trim()) || 0;
      if (size > ORIGIN_LIMIT_BYTES) return empty(size, false, true);
      const blob = await read(folder, ['cat-file', 'blob', `${rev}:./${file}`]);
      if (blob.code === 0 && startsBinary(blob.stdout)) return empty(size, true, false);
    }
    const blamed = await read(folder, ['blame', '--porcelain', '-M', ...(rev ? [rev] : []), '--', file], LIMIT.blame);
    if (blamed.code !== 0) throw new ApiError(502, 'git_failed', said(blamed) || 'git blame failed.');
    const { lines, commits } = parseBlame(decode(blamed.stdout));
    const shas = [...commits.keys()];
    const trailers = await this.#trailers(folder, shas);
    const rows = this.#rows(projectId, shas);
    const roster = this.#o.rosterOf(projectId);
    const out: Record<string, OriginCommit> = {};
    for (const [sha, details] of commits) {
      const mine = rows.filter((row) => row.sha === sha);
      out[sha] = { sha, ...details, member: this.#member(mine, trailers.get(sha) ?? [], roster), quest: this.#quest(projectId, mine) };
    }
    const anyUncommitted = lines.some((line) => line.sha === null);
    return { path: file, rev, binary: false, tooLarge: false, size, lines, commits: out, uncommitted: anyUncommitted && rev === null ? this.#uncommitted(projectId, file) : null };
  }

  #uncommitted(projectId: string, file: string): NonNullable<FileOrigin['uncommitted']> {
    const known = this.#o.marks?.ofFile(projectId, file) ?? { memberIds: [], at: null, byUser: false };
    return { members: known.memberIds.map((id) => ({ id, name: this.#o.memberName(id) ?? '' })), at: known.at, byUser: known.byUser };
  }

  /** The LUDYN-Member trailers of commits, in one git process per hundred. */
  async #trailers(folder: string, shas: readonly string[]): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>();
    for (let index = 0; index < shas.length; index += 100) {
      const some = shas.slice(index, index + 100);
      const result = await read(folder, ['show', '-s', '--no-color', `--format=%H%x1f%(trailers:key=${MEMBER_TRAILER},valueonly,separator=%x1d)%x1e`, ...some]);
      if (result.code !== 0) continue;
      for (const record of decode(result.stdout).split('\x1e')) {
        const [sha = '', values = ''] = record.trim().split('\x1f');
        if (sha) found.set(sha, values.split('\x1d').map((one) => one.trim()).filter(Boolean));
      }
    }
    return found;
  }

  #member(rows: Row[], trailers: string[], roster: Array<{ id: string; name: string }>): OriginSide {
    const mine = rows.filter((row) => row.side === 'member');
    const own = mine.filter((row) => row.basis === 'user').at(-1);
    const known = (row: Row): OriginSide => ({
      known: true,
      id: row.member_id && roster.some((one) => one.id === row.member_id) ? row.member_id : null,
      name: roster.find((one) => one.id === row.member_id)?.name ?? row.member_name ?? '',
      basis: row.basis as 'round' | 'group' | 'user',
      none: false,
      detail: [],
      at: row.at,
    });
    if (own) return known(own);
    const named = trailers.map((name) => roster.find((one) => one.name === name)).find((one) => one !== undefined);
    if (named) return { known: true, id: named.id, name: named.name, basis: 'trailer', none: false, detail: [named.name], at: null };
    const group = mine.find((row) => row.basis === 'group');
    if (group) return known(group);
    const round = mine.find((row) => row.basis === 'round');
    if (round) return known(round);
    const running = mine.find((row) => row.basis === 'running');
    if (running) {
      // An array: who was running then; an object: a merge or a commit made again from the member's own terminal.
      const detail = JSON.parse(running.detail) as string[] | { names: string[]; from: 'replayed' };
      return Array.isArray(detail) ? { known: false, reason: 'maybe', names: detail } : { known: false, reason: 'replayed', names: detail.names };
    }
    if (mine.some((row) => row.basis === 'page')) return { known: false, reason: 'page', names: [] };
    // Something is recorded about the commit (its quest), only not who made it.
    if (rows.length > 0) return { known: false, reason: 'no-member-record', names: [] };
    return { known: false, reason: 'before-record', names: [] };
  }

  #quest(projectId: string, rows: Row[]): OriginSide {
    const mine = rows.filter((row) => row.side === 'quest');
    const known = (row: Row): OriginSide => {
      const none = row.basis === 'user' && row.quest_id === null;
      const now = row.quest_id ? this.#o.mainQuest(projectId, row.quest_id) : undefined;
      return {
        known: true,
        id: now ? now.id : null,
        name: none ? '' : (now?.title ?? row.quest_title ?? ''),
        basis: row.basis as 'quest-branch' | 'group-quests' | 'user',
        none,
        detail: row.basis === 'quest-branch' ? (JSON.parse(row.detail) as string[]) : [],
        at: row.at,
      };
    };
    const own = mine.filter((row) => row.basis === 'user').at(-1);
    if (own) return known(own);
    const branch = mine.find((row) => row.basis === 'quest-branch');
    if (branch) return known(branch);
    const group = mine.find((row) => row.basis === 'group-quests');
    if (group && group.quest_id) return known(group);
    if (group) return { known: false, reason: 'two-quests', names: JSON.parse(group.detail) as string[] };
    if (rows.length > 0) return { known: false, reason: 'no-quest-record', names: [] };
    return { known: false, reason: 'before-record', names: [] };
  }

  /** "Changed lately": the files of the newest commits, each with the members of those commits (or "not sure"). */
  async recent(projectId: string): Promise<RecentOrigins> {
    const folder = this.#folder(projectId);
    await this.#repository(folder);
    const result = await read(folder, ['log', '-n', '200', '--relative', '--no-color', '--name-only', `--format=%x1e%H%x1f%(trailers:key=${MEMBER_TRAILER},valueonly,separator=%x1d)`]);
    // A repository with no commit yet: nothing changed lately.
    if (result.code !== 0) return { files: [] };
    const roster = this.#o.rosterOf(projectId);
    const files = new Map<string, { members: Map<string, { id: string | null; name: string }>; unsure: boolean }>();
    for (const record of decode(result.stdout).split('\x1e')) {
      const [head = '', ...names] = record.split('\n');
      const [sha = '', values = ''] = head.split('\x1f');
      if (!/^[0-9a-f]{40}$/.test(sha.trim())) continue;
      const member = this.#member(this.#rows(projectId, [sha.trim()]), values.split('\x1d').map((one) => one.trim()).filter(Boolean), roster);
      for (const name of names.map((one) => one.trim()).filter(Boolean)) {
        let entry = files.get(name);
        if (!entry) {
          if (files.size >= RECENT_FILES) continue;
          if (!existsSync(path.join(folder, name))) continue;
          files.set(name, (entry = { members: new Map(), unsure: false }));
        }
        if (member.known) entry.members.set(member.id ?? `name:${member.name}`, { id: member.id, name: member.name });
        else entry.unsure = true;
      }
    }
    return { files: [...files].map(([file, entry]) => ({ path: file, members: [...entry.members.values()], unsure: entry.unsure })) };
  }
}

/** The reflog mark of what is done from a member's terminal (GIT_REFLOG_ACTION; git writes it in place of "commit"). */
export const reflogMarker = (memberId: string) => `ludyn-${memberId}`;

/**
 * The commits made between two times (milliseconds), from HEAD's reflog:
 * - marked: under the member's own mark, the commit itself made in that time (its committer time), so a pull or a
 *   merge that only moved HEAD to an older commit is left out, and a plain commit: one parent, the HEAD before it,
 *   the same author and committer time, and no line saying it reverts or was cherry-picked from another;
 * - replayed: under the member's own mark and made in that time, but not plain: a merge (two parents), a rebase's
 *   entries (the mark with "(pick)" and the like), a cherry-pick or rebase (they keep the first author time), an amend
 *   of a commit that was not itself plain, a revert. With the mark set git writes no "commit (merge)" and the like, so
 *   what the commit is tells, not the reflog's words. An amend of the member's own plain commit (the same parents and
 *   author time as the HEAD before it) is still the member's;
 * - never the member's: HEAD only moved to a commit under the mark ("Fast-forward" of a pull or merge, "updating HEAD"
 *   of a reset), and any commit that remote-tracking refs could already reach when the turn began;
 * - unmarked: made with `git commit` (commit, commit (initial), commit (amend), commit (merge)) with no mark.
 * Other entries (pull, merge, checkout, rebase, reset, cherry-pick, revert, other members' marks) are left out. The
 * reflog keeps whole seconds: an entry in the second the turn began is left out (it may be from just before), one in
 * the second it ended is taken (a member often commits just before its turn ends).
 */
export async function commitsMadeBetween(folder: string, from: number, to: number, marker: string): Promise<{ marked: string[]; unmarked: string[]; replayed: string[] }> {
  const found = { marked: [] as string[], unmarked: [] as string[], replayed: [] as string[] };
  const result = await read(folder, ['log', '-g', '--no-color', '--date=unix', `-n`, String(REFLOG_ENTRIES), '--format=%gd%x1f%H%x1f%ct%x1f%at%x1f%P%x1f%gs', 'HEAD']);
  if (result.code !== 0) return found;
  const within = (seconds: number) => seconds * SECOND >= from && seconds * SECOND <= to;
  // Newest first: the entry after one is the HEAD before it.
  const entries = decode(result.stdout).split('\n').map((line) => {
    const [selector = '', sha = '', committed = '', authored = '', parents = '', subject = ''] = line.split('\x1f');
    return { when: /\{(\d+)\}$/.exec(selector), sha, committed, authored, parents, subject };
  });
  const moved = new Set([`${marker}: Fast-forward`, `${marker}: updating HEAD`]);
  // A plain commit under the mark: one parent, the HEAD before it, the same author and committer time; or an amend of
  // such a commit (the same parents and author time as the HEAD before it, which was plain itself).
  const plainAt = (index: number, depth = 0): boolean => {
    const entry = entries[index];
    if (!entry || depth > 20 || !entry.subject.startsWith(`${marker}: `) || moved.has(entry.subject)) return false;
    const before = entries[index + 1];
    const parentList = entry.parents.split(' ').filter((one) => one !== '');
    if (entry.authored === entry.committed && (parentList.length === 0 ? !before : parentList.length === 1 && parentList[0] === before?.sha)) return true;
    return before !== undefined && before.parents === entry.parents && before.authored === entry.authored && plainAt(index + 1, depth + 1);
  };
  const plain: Array<{ sha: string }> = [];
  entries.forEach((entry, index) => {
    const { when, sha, committed, subject } = entry;
    if (!when || !/^[0-9a-f]{40}$/.test(sha) || !within(Number(when[1]))) return;
    if (moved.has(subject)) return;
    if (subject.startsWith(`${marker}: `) || subject.startsWith(`${marker} (`)) {
      if (!within(Number(committed))) return;
      if (plainAt(index)) plain.push({ sha });
      else if (!found.replayed.includes(sha)) found.replayed.push(sha);
    } else if (/^commit( \((initial|amend|merge)\))?:/.test(subject) && !found.unmarked.includes(sha)) found.unmarked.push(sha);
  });
  // A revert, and a cherry-pick with -x, say so in their message (their author time is new).
  if (plain.length > 0) {
    const shown = await read(folder, ['show', '-s', '--no-color', '--format=%H%x1f%B%x1e', ...new Set(plain.map((one) => one.sha))]);
    const told = new Set<string>();
    if (shown.code === 0) {
      for (const block of decode(shown.stdout).split('\x1e')) {
        const [sha = '', body = ''] = block.replace(/^\s+/, '').split('\x1f');
        if (/^This reverts commit [0-9a-f]{7,40}/m.test(body) || /^\(cherry picked from commit [0-9a-f]{7,40}\)$/m.test(body)) told.add(sha);
      }
    }
    for (const { sha } of plain) {
      const list = shown.code !== 0 || told.has(sha) ? found.replayed : found.marked;
      if (!list.includes(sha)) list.push(sha);
    }
  }
  for (const sha of found.marked) if (found.replayed.includes(sha)) found.marked.splice(found.marked.indexOf(sha), 1);
  // Someone else's commit already there before the turn (fetched earlier, then reset or merged to): not the member's.
  const tips = await remoteTipsAt(folder, from);
  if (tips.length > 0) {
    for (const list of [found.marked, found.replayed, found.unmarked]) {
      for (const sha of [...list]) {
        for (const tip of tips) {
          if ((await read(folder, ['merge-base', '--is-ancestor', sha, tip])).code === 0) {
            list.splice(list.indexOf(sha), 1);
            break;
          }
        }
      }
    }
  }
  return found;
}

/** Where the remote-tracking refs pointed at a time (milliseconds), read from their reflogs; their present tip when none. */
async function remoteTipsAt(folder: string, at: number): Promise<string[]> {
  const refs = await read(folder, ['for-each-ref', '--format=%(refname)', 'refs/remotes']);
  if (refs.code !== 0) return [];
  const tips = new Set<string>();
  for (const ref of decode(refs.stdout).split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.endsWith('/HEAD'))) {
    const log = await read(folder, ['log', '-g', '--no-color', '--date=unix', '-n', String(REFLOG_ENTRIES), '--format=%gd%x1f%H', ref]);
    const entries = log.code === 0 ? decode(log.stdout).split('\n').map((line) => line.split('\x1f')).map(([selector = '', sha = '']) => ({ when: Number(/\{(\d+)\}$/.exec(selector)?.[1] ?? NaN), sha })).filter((entry) => /^[0-9a-f]{40}$/.test(entry.sha)) : [];
    // Newest first: the first entry at or before the time is where the ref pointed then.
    const then = entries.find((entry) => entry.when * SECOND < at);
    if (then) tips.add(then.sha);
    else if (entries.length === 0) {
      const now = await read(folder, ['rev-parse', '--verify', '-q', ref]);
      const sha = decode(now.stdout).trim();
      if (now.code === 0 && /^[0-9a-f]{40}$/.test(sha)) tips.add(sha);
    }
  }
  return [...tips];
}
