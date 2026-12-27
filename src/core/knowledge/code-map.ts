import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { runGit } from '../people/git.ts';
import { functionsOf, languageOf, read, typeIndex, usesIn, type CodeFile, type Known } from './code-read.ts';

// The project's program files, for the knowledge graph's code layer. Read only once the user asks, on this computer, a
// few at a time so nothing else waits, and stopped the moment they no longer want it. What git ignores is left out;
// with no git, the folders that hold what is made or downloaded are. Links are never followed. Nothing is written to
// the project.

export const CODE_LIMITS = { fileBytes: 512 * 1024, files: 5000, again: 30_000 };
const SKIPPED = new Set(['node_modules', 'bower_components', 'dist', 'build', 'out', 'target', 'obj', 'bin', 'library', 'temp', 'logs', 'usersettings', 'venv', 'env', '__pycache__', 'vendor', 'packages', 'deriveddatacache', 'intermediate', 'saved', 'binaries']);
/** How many files are read before anything else gets its turn. */
const AT_ONCE = 8;

export interface CodeMapState {
  state: 'reading' | 'ready' | 'failed';
  left: number;
  files: CodeFile[];
}

interface Work {
  state: CodeMapState;
  stopped: boolean;
  at: number;
}

async function walk(root: string, stopped: () => boolean): Promise<string[]> {
  const found: string[] = [];
  const folders = [''];
  while (folders.length > 0 && found.length < CODE_LIMITS.files && !stopped()) {
    const folder = folders.shift()!;
    let entries;
    try {
      entries = await readdir(path.join(root, folder), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = folder === '' ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !SKIPPED.has(entry.name.toLowerCase())) folders.push(name);
      } else if (entry.isFile() && languageOf(name)) found.push(name);
    }
  }
  return found;
}

/** The project's program files, with forward slashes. */
export async function listCode(root: string, stopped: () => boolean = () => false): Promise<string[]> {
  const git = await runGit(root, ['--no-optional-locks', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { timeoutMs: 30_000 }).catch(() => null);
  const names = git && git.code === 0 ? git.stdout.toString('utf8').split('\0').filter((name) => name !== '' && languageOf(name)) : await walk(root, stopped);
  return [...new Set(names)].sort().slice(0, CODE_LIMITS.files);
}

/** One file's text, or null when it is not for reading: gone, too big, not text, or a link to somewhere else. */
async function textOf(realRoot: string, name: string): Promise<string | null> {
  const file = path.join(realRoot, ...name.split('/'));
  try {
    const seen = await lstat(file);
    if (!seen.isFile() || seen.size > CODE_LIMITS.fileBytes) return null;
    // A folder on the way may be a link too.
    const real = await realpath(file);
    const within = path.relative(realRoot, real);
    if (within.startsWith('..') || path.isAbsolute(within) || within.toLowerCase() !== path.relative(realRoot, file).toLowerCase()) return null;
    const handle = await open(real, 'r');
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > CODE_LIMITS.fileBytes || opened.ino !== seen.ino) return null;
      const bytes = await handle.readFile();
      return bytes.includes(0) ? null : bytes.toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export class CodeMap {
  #folderOf: (projectId: string) => string | undefined;
  #changed: (projectId: string) => void;
  #work = new Map<string, Work>();

  constructor(folderOf: (projectId: string) => string | undefined, changed: (projectId: string) => void = () => {}) {
    this.#folderOf = folderOf;
    this.#changed = changed;
  }

  /** What is known now. Begins reading when nothing has been read yet, or it was a while ago. */
  look(projectId: string): CodeMapState {
    const before = this.#work.get(projectId);
    if (before && (before.state.state === 'reading' || Date.now() - before.at < CODE_LIMITS.again)) return before.state;
    const work: Work = { state: { state: 'reading', left: 0, files: before?.state.files ?? [] }, stopped: false, at: Date.now() };
    this.#work.set(projectId, work);
    void this.#read(projectId, work).catch(() => {
      if (!work.stopped) work.state = { state: 'failed', left: 0, files: [] };
      work.at = Date.now();
    });
    return work.state;
  }

  /** The files known now, without beginning anything. */
  files(projectId: string): CodeFile[] {
    return this.#work.get(projectId)?.state.files ?? [];
  }

  /** The user no longer wants it: what was begun stops, and nothing is kept. */
  stop(projectId: string): void {
    const work = this.#work.get(projectId);
    if (work) work.stopped = true;
    this.#work.delete(projectId);
  }

  stopAll(): void {
    for (const projectId of [...this.#work.keys()]) this.stop(projectId);
  }

  async #read(projectId: string, work: Work): Promise<void> {
    const folder = this.#folderOf(projectId);
    if (!folder) throw new Error('no folder');
    const root = await realpath(folder);
    const names = await listCode(root, () => work.stopped);
    // Twice over, so that no more than one file's text is held: what each declares, then what each uses of the others.
    const total = names.length * 2;
    let done = 0;
    work.state = { ...work.state, left: names.length };
    const each = async (visit: (name: string, text: string) => void) => {
      for (const name of names) {
        if (work.stopped) return;
        const found = await textOf(root, name);
        visit(name, found ?? '');
        done += 1;
        work.state = { ...work.state, left: Math.ceil((total - done) / 2) };
        // Everything else gets its turn.
        if (done % AT_ONCE === 0 || (found?.length ?? 0) > 50_000) await new Promise((resolve) => setImmediate(resolve));
      }
    };
    const known: Known[] = [];
    await each((name, text) => {
      const { types } = read(name, text)!;
      known.push({ path: name, language: languageOf(name)!, types });
    });
    const files = new Set(names);
    const types = typeIndex(known);
    const all: CodeFile[] = [];
    await each((name, text) => {
      const one = read(name, text)!;
      all.push({ path: name, functions: functionsOf(one.code, one.language), uses: usesIn(one, files, types) });
    });
    if (work.stopped) return;
    work.state = { state: 'ready', left: 0, files: all };
    work.at = Date.now();
    this.#changed(projectId);
  }
}
