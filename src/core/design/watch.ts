import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { sameContent, type DesignStore } from './store.ts';
import { normalize, sha256 } from './format.ts';

// When "changed outside" is looked for, and whether a change came from git (no git process every 5 seconds for
// every project).
// - Looked for: when the page asks (the overview reads the disk each time and looks at HEAD once), on the design
//   folder's change notifications, and when the repository's git folder changes. A newly changed chapter is announced
//   once with the event 'design.changed_outside'.
// - HEAD is read from the files, not with a git process: the last line of the git folder's logs/HEAD (the reflog)
//   names the commit HEAD is at. The git folder (and its logs folder) is watched; a change there is followed by one
//   read of that file. A worktree's ".git" file is followed to its own git folder. Only when there is no reflog (no
//   commit yet, or the user turned it off) is one `git rev-parse HEAD` run, and only after such a change.
// - The timer every 5 seconds runs only for the projects whose design doc page the window says it has open, and lapses
//   if the window does not renew it (VIEWING_LAPSE_MS).
// - From git: only when HEAD was seen to change in this run, after the chapter's accepted version, and the disk is the
//   version in that commit (newlines aside). Otherwise "not known who changed it".
// - git is only read (rev-parse, show, log), each with a time limit; no git, not a repository, a time limit or any
//   error gives "unknown". Nothing that changes the repository is run.

/** Where a change on disk came from. */
export type ChangeSource = { kind: 'git'; commit: string; author: string; at: string } | { kind: 'unknown' };

/** A chapter the upstream branch has a newer version of. */
export interface RemoteNewer {
  chapterId: string;
  commit: string;
  author: string;
  at: string;
  /** The upstream's whole file, newlines made "\n" ('' when the upstream has no such file). */
  text: string;
  /** The file as committed here (HEAD), the same way: what the remote changed is base → text. */
  base: string;
  /** The file has changes here that are not committed. */
  localChanged: boolean;
}

/** The git commands' time limit, in milliseconds. */
export const GIT_READ_TIMEOUT_MS = 5_000;
/** Change notifications are gathered for this long before acting on them. */
export const WATCH_SETTLE_MS = 300;
/** The page-open timer's interval, the same as the wiki's HEAD check. */
export const VIEWING_TICK_MS = 5_000;
/** "The page is open" lapses unless the window says it again within this time. */
export const VIEWING_LAPSE_MS = 120_000;

export interface WatchDeps {
  store: DesignStore;
  publish(topic: string, id: string, data: unknown): void;
  /** Read-only git (people/git.ts runGit): code 0 on success. */
  git(cwd: string, args: readonly string[], options: { timeoutMs: number }): Promise<{ code: number; stdout: Buffer }>;
  /** Projects that have a design doc on this computer. */
  projectsWithDoc(): string[];
  clock?: () => number;
  /** Test hook: the page-open timer's interval. */
  viewingTickMs?: number;
}

/** The git folder of the repository a folder is in: the nearest ".git" above it (a folder, or a worktree's file). */
export function gitFolderOf(folder: string): string | null {
  for (let up = path.resolve(folder); ; up = path.dirname(up)) {
    const dotGit = path.join(up, '.git');
    try {
      const stat = statSync(dotGit);
      if (stat.isDirectory()) return dotGit;
      if (stat.isFile()) {
        // A worktree's ".git" file: the line that starts with "gitdir:" names the git folder.
        const named = readFileSync(dotGit, 'utf8')
          .split('\n')
          .map((line) => line.trim())
          .find((line) => line.startsWith('gitdir:'));
        if (named === undefined) return null;
        const place = named.slice('gitdir:'.length).trim();
        if (place === '') return null;
        const target = path.resolve(up, place);
        return existsSync(target) ? target : null;
      }
    } catch {
      // not here: look further up
    }
    if (path.dirname(up) === up) return null;
  }
}

/**
 * What the git folder and its logs folder hold, one line per entry: name, size and modified time (not the access
 * time). Two equal shapes mean nothing in them was made, removed or written.
 */
export function gitShapeOf(gitFolder: string): string {
  const lines: string[] = [];
  for (const place of [gitFolder, path.join(gitFolder, 'logs')]) {
    let names: string[];
    try {
      names = readdirSync(place).sort();
    } catch {
      lines.push(`${place}|missing`);
      continue;
    }
    for (const name of names) {
      try {
        const stat = statSync(path.join(place, name), { bigint: true });
        lines.push(`${place}|${name}|${stat.size}|${stat.mtimeNs}`);
      } catch {
        lines.push(`${place}|${name}|gone`);
      }
    }
  }
  return lines.join('\n');
}

/** The commit HEAD is at, from the last line of the reflog (logs/HEAD), or null when there is none. Reads the tail. */
export function headFromReflog(gitFolder: string): string | null {
  const file = path.join(gitFolder, 'logs', 'HEAD');
  let fd: number | null = null;
  try {
    const size = statSync(file).size;
    if (size === 0) return null;
    const length = Math.min(size, 8192);
    const buffer = Buffer.alloc(length);
    fd = openSync(file, 'r');
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n').filter((line) => line.trim() !== '');
    const last = lines[lines.length - 1];
    const sha = last?.split(' ')[1];
    return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export class DesignWatch {
  #deps: WatchDeps;
  /** The HEAD each project was last seen at, and when it was last seen to change (this run of LUDYN only). */
  #heads = new Map<string, { head: string; changedAt: number | null }>();
  /** The disk text hash already announced, per project and chapter. */
  #announced = new Map<string, string>();
  /** Per project: the watchers on its design folder and git folders. */
  #watchers = new Map<string, FSWatcher[]>();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** remoteNewer's last reads per project, kept while HEAD and the upstream stay the same. */
  #remote = new Map<string, { head: string; upstream: string; differ: Set<string>; read: Map<string, { commit: string; author: string; at: string; text: string; base: string } | null> }>();
  /** Projects whose page the window has open, until when. */
  #viewing = new Map<string, number>();
  #viewingTimer: ReturnType<typeof setInterval> | null = null;
  /** How many git processes this watch has asked for (for the measurement in the verification note). */
  gitRuns = 0;

  constructor(deps: WatchDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.clock ?? Date.now)();
  }

  #git(cwd: string, args: readonly string[]): Promise<{ code: number; stdout: Buffer }> {
    this.gitRuns += 1;
    return this.#deps.git(cwd, args, { timeoutMs: GIT_READ_TIMEOUT_MS }).catch(() => ({ code: 1, stdout: Buffer.alloc(0) }));
  }

  /**
   * Looks at every chapter of a project: the ones changed or missing on disk that were not announced with this disk
   * text yet are announced now. Returns all the chapters changed or missing on disk.
   */
  check(projectId: string): string[] {
    const changed: string[] = [];
    const fresh: string[] = [];
    let chapters: Array<{ chapterId: string }> = [];
    try {
      chapters = this.#deps.store.chapters(projectId);
    } catch {
      return [];
    }
    for (const { chapterId } of chapters) {
      let disk;
      try {
        disk = this.#deps.store.diskState(projectId, chapterId);
      } catch {
        continue; // the folder is refused now (outside the project): nothing to read
      }
      const key = `${projectId}:${chapterId}`;
      if (disk.state === 'same') {
        this.#announced.delete(key);
        continue;
      }
      changed.push(chapterId);
      const seen = disk.state === 'missing' ? 'missing' : sha256(normalize(disk.text));
      if (this.#announced.get(key) !== seen) {
        this.#announced.set(key, seen);
        fresh.push(chapterId);
      }
    }
    if (fresh.length > 0) this.#deps.publish('design.changed_outside', projectId, { projectId, chapters: fresh });
    return changed;
  }

  /**
   * HEAD now: from the reflog when there is one (no process). Without a reflog, one `git rev-parse` only when
   * `mayAskGit` (a change in the git folder); otherwise the HEAD seen last stays (without a reflog, the page-open
   * timer and reading the overview would have started a git process every time). null when unknown.
   */
  async #headOf(projectId: string, mayAskGit: boolean): Promise<string | null> {
    const folder = this.#deps.store.docBase(projectId);
    const gitFolder = gitFolderOf(folder);
    if (!gitFolder) return '';
    const fromFile = headFromReflog(gitFolder);
    if (fromFile) return fromFile;
    if (!mayAskGit) return null;
    const result = await this.#git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return result.code === 0 ? result.stdout.toString('utf8').trim() : '';
  }

  /** How many times HEAD was looked at (for the tests of the page-open timer). */
  looks = 0;

  /**
   * Looks at HEAD once (a new HEAD is noted with the time it was seen), then checks the project. `mayAskGit`: this
   * look follows a change in the git folder, so without a reflog git may be asked once.
   */
  async headTick(projectId: string, mayAskGit = false): Promise<void> {
    this.looks += 1;
    const seen = await this.#headOf(projectId, mayAskGit);
    if (seen === null) {
      this.check(projectId);
      return;
    }
    const head = seen;
    const before = this.#heads.get(projectId);
    // The first look only learns HEAD; a change is a different HEAD seen afterwards.
    if (!before) this.#heads.set(projectId, { head, changedAt: null });
    else if (before.head !== head) this.#heads.set(projectId, { head, changedAt: this.#now() });
    this.check(projectId);
  }

  /**
   * Where a chapter's change on disk came from. From git only when HEAD changed after the chapter's accepted version
   * was recorded and the file on disk is the new HEAD's version (newlines aside); otherwise unknown.
   */
  async sourceOf(projectId: string, chapterId: string): Promise<ChangeSource> {
    const unknown: ChangeSource = { kind: 'unknown' };
    const store = this.#deps.store;
    const accepted = store.accepted(projectId, chapterId);
    if (!accepted) return unknown;
    const seen = this.#heads.get(projectId);
    if (!seen || seen.changedAt === null || seen.changedAt <= Date.parse(accepted.at) || seen.head === '') return unknown;
    const disk = store.diskState(projectId, chapterId);
    if (disk.state !== 'changed') return unknown;
    const file = path.join(store.folderPath(projectId), accepted.file);
    // The reflog is only a file: a forged line could name any commit. HEAD is asked of git once here, and must be the
    // commit the reflog named.
    const actual = await this.#git(store.docBase(projectId), ['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (actual.code !== 0 || actual.stdout.toString('utf8').trim() !== seen.head) return unknown;
    const top = await this.#git(store.docBase(projectId), ['rev-parse', '--show-toplevel']);
    if (top.code !== 0) return unknown;
    const relative = path.relative(top.stdout.toString('utf8').trim(), file).split(path.sep).join('/');
    if (relative.startsWith('..')) return unknown;
    // The commit the HEAD look saw, not whatever HEAD is by now.
    const blob = await this.#git(store.docBase(projectId), ['show', `${seen.head}:${relative}`]);
    if (blob.code !== 0 || !sameContent(blob.stdout.toString('utf8'), disk.text)) return unknown;
    const log = await this.#git(store.docBase(projectId), ['log', '-1', '--format=%H%x00%an%x00%aI', seen.head]);
    if (log.code !== 0) return unknown;
    const [commit, author, at] = log.stdout.toString('utf8').trim().split(String.fromCharCode(0));
    if (!commit || author === undefined || !at) return unknown;
    return { kind: 'git', commit: commit.slice(0, 7), author, at };
  }

  /**
   * Newer on the remote: the chapters the upstream branch changed in commits this side does not have, each with the
   * newest such commit, the upstream's text (read only) and whether the file has changes not committed here. Only read
   * (rev-parse, log, show, status), from what the last fetch brought; nothing is fetched here. The caller asks only
   * after the user pressed Fetch on the Git page. No git, no upstream or any error gives an empty list.
   */
  async remoteNewer(projectId: string): Promise<RemoteNewer[]> {
    const store = this.#deps.store;
    const folder = store.docBase(projectId);
    const top = await this.#git(folder, ['rev-parse', '--show-toplevel']);
    if (top.code !== 0) return [];
    // HEAD and the upstream in one call; no upstream answers an error and nothing is compared.
    const ends = await this.#git(folder, ['rev-parse', 'HEAD', '@{upstream}']);
    if (ends.code !== 0) return [];
    const [head, upstream] = ends.stdout.toString('utf8').trim().split(/\r?\n/);
    if (!head || !upstream) return [];
    const root = top.stdout.toString('utf8').trim();
    // The same HEAD and upstream as last time: what the upstream brought is the same, so the git reads are kept.
    let kept = this.#remote.get(projectId);
    if (!kept || kept.head !== head || kept.upstream !== upstream) {
      // Only the files that differ between HEAD and the upstream can be newer there (one call for the whole doc).
      const names = await this.#git(folder, ['diff', '--name-only', '-z', 'HEAD..@{upstream}']);
      if (names.code !== 0) return [];
      kept = { head, upstream, differ: new Set(names.stdout.toString('utf8').split(String.fromCharCode(0)).filter((name) => name !== '')), read: new Map() };
      this.#remote.set(projectId, kept);
    }
    const found: RemoteNewer[] = [];
    for (const chapter of store.chapters(projectId)) {
      const relative = path.relative(root, path.join(store.folderPath(projectId), chapter.file)).split(path.sep).join('/');
      if (relative.startsWith('..') || !kept.differ.has(relative)) continue;
      let read = kept.read.get(relative);
      if (read === undefined) {
        const log = await this.#git(folder, ['log', '-1', '--format=%H%x00%an%x00%aI', 'HEAD..@{upstream}', '--', `:/${relative}`]);
        const [commit, author, at] = log.code === 0 ? log.stdout.toString('utf8').trim().split(String.fromCharCode(0)) : [];
        if (!commit || author === undefined || !at) {
          read = null;
        } else {
          const textOf = (result: { code: number; stdout: Buffer }) => (result.code === 0 ? normalize(result.stdout.toString('utf8')) : '');
          read = { commit: commit.slice(0, 7), author, at, text: textOf(await this.#git(folder, ['show', `@{upstream}:${relative}`])), base: textOf(await this.#git(folder, ['show', `HEAD:${relative}`])) };
        }
        kept.read.set(relative, read);
      }
      if (read === null) continue;
      // Uncommitted changes here come and go without a commit: asked every time, only for these chapters.
      const local = await this.#git(folder, ['status', '--porcelain', '--', `:/${relative}`]);
      found.push({ chapterId: chapter.chapterId, ...read, localChanged: local.code === 0 && local.stdout.toString('utf8').trim() !== '' });
    }
    return found;
  }

  #settle(key: string, run: () => void): void {
    const pending = this.#timers.get(key);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      this.#timers.delete(key);
      run();
    }, WATCH_SETTLE_MS);
    timer.unref?.();
    this.#timers.set(key, timer);
  }

  #watchOne(folder: string, onChange: () => void): FSWatcher | null {
    try {
      const watcher = watch(folder, { persistent: false }, onChange);
      watcher.on('error', () => watcher.close());
      return watcher;
    } catch {
      return null;
    }
  }

  /**
   * Watches a project (once): its design folder (a change checks the chapters) and its repository's git folder and
   * logs folder, not recursive (a change looks at HEAD from the reflog). HEAD is learnt now from the reflog, without a
   * process when there is one. A folder that cannot be watched is still looked at when the page asks.
   */
  /**
   * The folders a project's watchers are on, each with its identity on disk (volume and file index) or "missing":
   * a folder deleted and made again has another identity, so the watchers are put back on it.
   */
  #fingerprint(projectId: string): string {
    const places: string[] = [];
    try {
      places.push(this.#deps.store.folderPath(projectId));
    } catch {
      places.push('');
    }
    const gitFolder = gitFolderOf(this.#deps.store.docBase(projectId));
    if (gitFolder) places.push(gitFolder, path.join(gitFolder, 'logs'));
    return places
      .map((place) => {
        try {
          const stat = statSync(place, { bigint: true });
          return `${place}|${stat.dev}:${stat.ino}`;
        } catch {
          return `${place}|missing`;
        }
      })
      .join('\n');
  }

  #fingerprints = new Map<string, string>();
  #gitShapes = new Map<string, string>();

  watch(projectId: string): void {
    if (this.#watchers.has(projectId)) return;
    this.#fingerprints.set(projectId, this.#fingerprint(projectId));
    const watchers: FSWatcher[] = [];
    let folder: string | null = null;
    try {
      folder = this.#deps.store.folderPath(projectId);
    } catch {
      folder = null;
    }
    if (folder && existsSync(folder)) {
      const one = this.#watchOne(folder, () => this.#settle(`doc:${projectId}`, () => this.check(projectId)));
      if (one) watchers.push(one);
    }
    const gitFolder = gitFolderOf(this.#deps.store.docBase(projectId));
    if (gitFolder) {
      // A change in the git folder: the one time git may be asked when there is no reflog. On Windows, git reading
      // its objects folder changes only that folder's access time and still raises an event; the entries' names,
      // sizes and modified times are compared, so such an event asks nothing.
      this.#gitShapes.set(projectId, gitShapeOf(gitFolder));
      const onGit = () =>
        this.#settle(`git:${projectId}`, () => {
          const shape = gitShapeOf(gitFolder);
          if (shape === this.#gitShapes.get(projectId)) return;
          this.#gitShapes.set(projectId, shape);
          void this.headTick(projectId, true).catch(() => {});
        });
      for (const place of [gitFolder, path.join(gitFolder, 'logs')]) {
        if (!existsSync(place)) continue;
        const one = this.#watchOne(place, onGit);
        if (one) watchers.push(one);
      }
      // Learn HEAD now, from the reflog if there is one (no process); without one, at the first change.
      const head = headFromReflog(gitFolder);
      if (head && !this.#heads.has(projectId)) this.#heads.set(projectId, { head, changedAt: null });
    }
    this.#watchers.set(projectId, watchers);
  }

  /** How many watchers are open now (for the measurement in the verification note). */
  watcherCount(): number {
    let count = 0;
    for (const list of this.#watchers.values()) count += list.length;
    return count;
  }

  unwatch(projectId: string): void {
    for (const watcher of this.#watchers.get(projectId) ?? []) watcher.close();
    this.#watchers.delete(projectId);
    for (const key of [`doc:${projectId}`, `git:${projectId}`]) {
      const pending = this.#timers.get(key);
      if (pending) clearTimeout(pending);
      this.#timers.delete(key);
    }
  }

  /** Keeps watchers up for every project with a doc (no git process): called at start and when a doc is made. */
  watchAll(): void {
    for (const projectId of this.#deps.projectsWithDoc()) {
      // A watched folder deleted, or deleted and made again: put the watchers back on what is there now, and check.
      if (this.#watchers.has(projectId) && this.#fingerprints.get(projectId) !== this.#fingerprint(projectId)) {
        this.unwatch(projectId);
        this.watch(projectId);
        this.check(projectId);
        continue;
      }
      this.watch(projectId);
    }
  }

  /**
   * The window has (open: true) or no longer has (open: false) this project's design doc page open. While open, HEAD
   * is looked at every 5 seconds for that project only; "open" lapses after VIEWING_LAPSE_MS unless said again.
   */
  viewing(projectId: string, open: boolean): void {
    if (open) {
      this.#viewing.set(projectId, this.#now() + VIEWING_LAPSE_MS);
      this.watch(projectId);
      void this.headTick(projectId).catch(() => {});
    } else {
      this.#viewing.delete(projectId);
    }
    this.#syncTimer();
  }

  /** The projects whose page counts as open now (lapsed ones are dropped). */
  viewed(): string[] {
    const now = this.#now();
    for (const [projectId, until] of this.#viewing) if (until <= now) this.#viewing.delete(projectId);
    return [...this.#viewing.keys()];
  }

  #syncTimer(): void {
    if (this.#viewing.size > 0 && this.#viewingTimer === null) {
      this.#viewingTimer = setInterval(() => {
        const open = this.viewed();
        if (open.length === 0) this.#syncTimer();
        for (const projectId of open) void this.headTick(projectId).catch(() => {});
      }, this.#deps.viewingTickMs ?? VIEWING_TICK_MS);
      this.#viewingTimer.unref?.();
    } else if (this.viewed().length === 0 && this.#viewingTimer !== null) {
      clearInterval(this.#viewingTimer);
      this.#viewingTimer = null;
    }
  }

  close(): void {
    for (const projectId of [...this.#watchers.keys()]) this.unwatch(projectId);
    if (this.#viewingTimer !== null) clearInterval(this.#viewingTimer);
    this.#viewingTimer = null;
    this.#viewing.clear();
  }
}
