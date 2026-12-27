import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FileGroups } from '../../shared/api-types.ts';
import { runGit } from '../people/git.ts';

// Who changed which file. LUDYN's own record, at the grain of one turn: when a member's turn begins and when it ends —
// the two moments LUDYN itself knows — the files git sees as changed are listed with a hash of their content, worked
// out here (never `git hash-object -w`, which would write into the repository). A file whose content differs between
// the two lists (the union of both: one changed back is in the first list only) is marked as touched by that member.
// Nothing is installed in or asked of the CLI. Two members whose turns overlap both get the marks of that time; a file
// touched by more than one, or by nobody LUDYN knows of, is "not sure" and the user assigns it.

/** Above this size a file's hash is its size and time, not its content (reading it would take too long). */
const HASH_FULL_UNDER = 32 * 1024 * 1024;
/** At most this many changed files are looked at in one list. */
const MAX_FILES = 5000;

type Snapshot = Map<string, string>;

export interface Roster {
  id: string;
  name: string;
  position: number;
}

export interface FileMarksOptions {
  db: DatabaseSync;
  folderOf(projectId: string): string | undefined;
  projectOf(memberId: string): string | undefined;
  rosterOf(projectId: string): Roster[];
  /** The one main quest a member has in hand, or null when there is none or more than one (a line's origin, 自研點子 2.6). */
  questOf?(memberId: string): string | null;
  /**
   * A file whose content is what LUDYN itself last wrote there (the GDD's pages): not marked as a member's even when
   * LUDYN wrote it during the member's turn. `file` as git lists it, `absolute` its place.
   */
  ludynsOwn?(projectId: string, file: string, absolute: string): boolean;
  clock?: () => number;
}

/** The files git sees as changed in a folder (both names of a rename), read without git's optional locks. */
export async function changedPaths(folder: string): Promise<string[]> {
  const result = await runGit(folder, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { profile: 'user', timeoutMs: 30_000 });
  if (result.code !== 0) return [];
  const parts = result.stdout.toString('utf8').split('\0');
  const out: string[] = [];
  for (let index = 0; index < parts.length && out.length < MAX_FILES; index++) {
    const entry = parts[index]!;
    if (entry.length < 4) continue;
    out.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') {
      index++;
      if (parts[index]) out.push(parts[index]!);
    }
  }
  return out;
}

/** The content's hash, in Node; "gone" for a file that is not there. */
export function contentHash(file: string): string {
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return 'not-a-file';
    if (stat.size >= HASH_FULL_UNDER) return `size:${stat.size}:${stat.mtimeMs}`;
    const hash = createHash('sha256');
    const handle = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(1024 * 1024);
      let read = 0;
      while ((read = readSync(handle, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
    } finally {
      closeSync(handle);
    }
    return hash.digest('hex');
  } catch {
    return 'gone';
  }
}

export async function snapshotOf(folder: string): Promise<Snapshot> {
  const snapshot: Snapshot = new Map();
  for (const file of await changedPaths(folder)) snapshot.set(file, contentHash(path.join(folder, file)));
  return snapshot;
}

/** The files whose content differs between two lists: a file not in a list is as it was committed. */
export function touchedBetween(before: Snapshot, after: Snapshot): string[] {
  const all = new Set([...before.keys(), ...after.keys()]);
  return [...all].filter((file) => (before.get(file) ?? 'committed') !== (after.get(file) ?? 'committed')).sort();
}

export class FileMarks {
  #o: FileMarksOptions;
  /** The list taken when each member's turn began (a promise: the end waits for it). */
  #begun = new Map<string, { projectId: string; snapshot: Promise<Snapshot> }>();
  /** The first record of each project, taken once. */
  #baselines = new Map<string, Promise<void>>();

  constructor(options: FileMarksOptions) {
    this.#o = options;
  }

  #now(): string {
    return new Date((this.#o.clock ?? Date.now)()).toISOString();
  }

  /** Resolves once the list is taken (tests wait for it; a member writes seconds after its turn begins). */
  /**
   * When LUDYN first records a project: the files already changed then, with their content hash, are the user's
   * own work from before. Taken once per project, at the first turn or the first look at the groups.
   */
  baseline(projectId: string): Promise<void> {
    let taken = this.#baselines.get(projectId);
    if (taken) return taken;
    taken = (async () => {
      const db = this.#o.db;
      if (db.prepare('SELECT 1 FROM file_mark_projects WHERE project_id = ?').get(projectId)) return;
      const folder = this.#o.folderOf(projectId);
      if (!folder) return;
      const snapshot = await snapshotOf(folder).catch((): Snapshot => new Map());
      if (db.prepare('SELECT 1 FROM file_mark_projects WHERE project_id = ?').get(projectId)) return;
      const insert = db.prepare('INSERT OR REPLACE INTO file_mark_baseline (project_id, path, hash) VALUES (?, ?, ?)');
      for (const [file, hash] of snapshot) insert.run(projectId, file, hash);
      db.prepare('INSERT INTO file_mark_projects (project_id, started_at) VALUES (?, ?)').run(projectId, this.#now());
    })();
    this.#baselines.set(projectId, taken);
    return taken;
  }

  turnBegan(memberId: string): Promise<void> {
    const projectId = this.#o.projectOf(memberId);
    const folder = projectId ? this.#o.folderOf(projectId) : undefined;
    if (!projectId || !folder) return Promise.resolve();
    const snapshot = this.baseline(projectId).then(() => snapshotOf(folder)).catch((): Snapshot => new Map());
    this.#begun.set(memberId, { projectId, snapshot });
    return snapshot.then(() => undefined);
  }

  /** Resolves once the marks are written (tests wait for it). */
  async turnEnded(memberId: string): Promise<void> {
    const begun = this.#begun.get(memberId);
    if (!begun) return;
    this.#begun.delete(memberId);
    const folder = this.#o.folderOf(begun.projectId);
    if (!folder) return;
    const before = await begun.snapshot;
    const after = await snapshotOf(folder).catch(() => null);
    if (!after) return;
    const at = this.#now();
    const quest = this.#o.questOf?.(memberId) ?? null;
    const insert = this.#o.db.prepare("INSERT INTO member_file_marks (project_id, member_id, path, source, at, quest_id) VALUES (?, ?, ?, 'turn', ?, ?)");
    for (const file of touchedBetween(before, after)) if (!this.#o.ludynsOwn?.(begun.projectId, file, path.join(folder, file))) insert.run(begun.projectId, memberId, file, at, quest);
  }

  /**
   * Before any turn has ended (the GDD reading back a page): the members whose turn is running in the project now
   * (`running`, in the order their turns began) and those of them in whose turn this file changed, its content now
   * against the list taken when the turn began (`memberIds`). `file` relative to the project folder, with /.
   */
  async touchedNow(projectId: string, file: string): Promise<{ memberIds: string[]; running: string[] }> {
    const folder = this.#o.folderOf(projectId);
    const running: string[] = [];
    const memberIds: string[] = [];
    if (!folder) return { memberIds, running };
    const now = contentHash(path.join(folder, file));
    for (const [memberId, begun] of this.#begun) {
      if (begun.projectId !== projectId) continue;
      running.push(memberId);
      const before = await begun.snapshot;
      if ((before.get(file) ?? 'committed') !== now) memberIds.push(memberId);
    }
    return { memberIds, running };
  }

  /** The members whose turns touched a file and ended after `since` (ISO), from the marks (files, not lines). */
  touchedSince(projectId: string, file: string, since: string): string[] {
    const rows = this.#o.db.prepare("SELECT DISTINCT member_id FROM member_file_marks WHERE project_id = ? AND path = ? AND source = 'turn' AND at > ?").all(projectId, file, since) as Array<{ member_id: string }>;
    return rows.map((row) => row.member_id);
  }

  /**
   * The quests the turns that touched these files were for (a line's origin, 自研點子 2.6): one entry per turn mark,
   * null where the turn's quest was not known. Read before a commit, while the marks are still there.
   */
  questsFor(projectId: string, files: readonly string[]): Array<string | null> {
    const select = this.#o.db.prepare("SELECT quest_id FROM member_file_marks WHERE project_id = ? AND path = ? AND source = 'turn'");
    return files.flatMap((file) => (select.all(projectId, file) as Array<{ quest_id: string | null }>).map((row) => row.quest_id));
  }

  /**
   * Who changed a file not committed yet, as far as LUDYN knows (files, not lines): the members of the turns that
   * touched it and when the last did; the user's own answer, when there is one, alone.
   */
  ofFile(projectId: string, file: string): { memberIds: string[]; at: string | null; byUser: boolean } {
    const rows = this.#o.db
      .prepare('SELECT member_id, source, at FROM member_file_marks WHERE project_id = ? AND path = ? ORDER BY at, id')
      .all(projectId, file) as Array<{ member_id: string; source: string; at: string }>;
    const own = rows.filter((row) => row.source === 'user').at(-1);
    if (own) return { memberIds: [own.member_id], at: own.at, byUser: true };
    return { memberIds: [...new Set(rows.map((row) => row.member_id))], at: rows.at(-1)?.at ?? null, byUser: false };
  }

  /** The user's own answer for a file: it counts from then on, over the turns' marks. */
  assign(projectId: string, file: string, memberId: string): void {
    if (!this.#o.rosterOf(projectId).some((one) => one.id === memberId)) throw new Error('not on the roster');
    this.#o.db.prepare("INSERT INTO member_file_marks (project_id, member_id, path, source, at) VALUES (?, ?, ?, 'user', ?)").run(projectId, memberId, file, this.#now());
  }

  /**
   * The changed files of a project in groups:
   * - worked on by more than one: two or more members, or the user's own change from before recording and a member;
   * - one group per member who alone touched them, in lineup order;
   * - changes from before LUDYN was recording: no member's record at all (the user's own, or older than the record).
   * The user's own answer ("分給誰…") counts over all of that. Marks of files no longer changed (committed, or put back)
   * are forgotten first. `files` are the changed files as the Git page lists them (`from`: a rename's old name).
   */
  async groups(projectId: string, files: ReadonlyArray<{ path: string; from: string | null }>): Promise<FileGroups> {
    await this.baseline(projectId);
    const db = this.#o.db;
    const names = new Set(files.flatMap((file) => [file.path, ...(file.from ? [file.from] : [])]));
    const marks = db.prepare('SELECT id, member_id, path, source, at FROM member_file_marks WHERE project_id = ? ORDER BY at, id').all(projectId) as Array<{ id: number; member_id: string; path: string; source: string; at: string }>;
    const stale = marks.filter((mark) => !names.has(mark.path));
    if (stale.length > 0) {
      const remove = db.prepare('DELETE FROM member_file_marks WHERE id = ?');
      for (const mark of stale) remove.run(mark.id);
    }
    const before = new Set((db.prepare('SELECT path FROM file_mark_baseline WHERE project_id = ?').all(projectId) as Array<{ path: string }>).map((row) => row.path));
    for (const file of before) if (!names.has(file)) db.prepare('DELETE FROM file_mark_baseline WHERE project_id = ? AND path = ?').run(projectId, file);
    const roster = [...this.#o.rosterOf(projectId)].sort((a, b) => a.position - b.position);
    const onRoster = new Set(roster.map((one) => one.id));
    const byMember = new Map<string, string[]>();
    const several: FileGroups['several'] = [];
    const unrecorded: string[] = [];
    for (const file of files) {
      const own = marks.filter((mark) => (mark.path === file.path || mark.path === file.from) && onRoster.has(mark.member_id));
      const answered = own.filter((mark) => mark.source === 'user').at(-1);
      const touched = roster.filter((one) => own.some((mark) => mark.source === 'turn' && mark.member_id === one.id));
      const yours = before.has(file.path) || (file.from !== null && before.has(file.from));
      if (answered) byMember.set(answered.member_id, [...(byMember.get(answered.member_id) ?? []), file.path]);
      else if (touched.length >= 2 || (touched.length === 1 && yours)) several.push({ path: file.path, names: touched.map((one) => one.name), you: yours });
      else if (touched.length === 1) byMember.set(touched[0]!.id, [...(byMember.get(touched[0]!.id) ?? []), file.path]);
      else unrecorded.push(file.path);
    }
    return {
      several,
      unrecorded,
      members: roster.filter((one) => byMember.has(one.id)).map((one) => ({ memberId: one.id, name: one.name, paths: byMember.get(one.id)! })),
    };
  }
}
