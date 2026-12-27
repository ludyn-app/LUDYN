import { statSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { TEXT_FOLDER } from './format.ts';

// The game-text folder of every project, watched, so an open page follows a file changed in an editor or by git. A
// notification can be missed: every read looks at the files' times anyway.

/** Said once nothing more changed for this long (the design doc's value). */
export const TEXT_SETTLE_MS = 300;

interface Watched {
  watcher: FSWatcher;
  /** The folder it was put on: made again, it is another one. */
  id: string;
}

export class GameTextWatch {
  #projects: () => Array<{ id: string; folder: string }>;
  #changed: (projectId: string) => void;
  #watched = new Map<string, Watched>();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #closed = false;

  constructor(projects: () => Array<{ id: string; folder: string }>, changed: (projectId: string) => void) {
    this.#projects = projects;
    this.#changed = changed;
  }

  /** Puts a watcher on every folder that is there, and takes off those that are gone. Called at start and on a timer. */
  look(): void {
    if (this.#closed) return;
    const here = new Set<string>();
    for (const { id, folder } of this.#projects()) {
      here.add(id);
      const place = path.join(folder, TEXT_FOLDER);
      const now = identity(place);
      const before = this.#watched.get(id);
      if (before?.id === now) continue;
      if (before) this.#drop(id);
      if (now !== null) this.#watch(id, place, now);
      // Made, removed or replaced since the last look.
      if (before || now !== null) this.#say(id);
    }
    for (const id of [...this.#watched.keys()]) if (!here.has(id)) this.#drop(id);
  }

  #watch(projectId: string, place: string, id: string): void {
    try {
      const watcher = watch(place, { persistent: false, recursive: true }, () => this.#say(projectId));
      // The folder was deleted while watched: the next look sees it.
      watcher.on('error', () => this.#drop(projectId));
      this.#watched.set(projectId, { watcher, id });
    } catch {
      // Gone between the two calls: the next look tries again.
    }
  }

  #say(projectId: string): void {
    if (this.#closed) return;
    clearTimeout(this.#timers.get(projectId));
    const timer = setTimeout(() => {
      this.#timers.delete(projectId);
      this.#changed(projectId);
    }, TEXT_SETTLE_MS);
    timer.unref();
    this.#timers.set(projectId, timer);
  }

  #drop(projectId: string): void {
    this.#watched.get(projectId)?.watcher.close();
    this.#watched.delete(projectId);
  }

  close(): void {
    this.#closed = true;
    for (const id of [...this.#watched.keys()]) this.#drop(id);
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}

function identity(place: string): string | null {
  try {
    const stat = statSync(place, { bigint: true });
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}
