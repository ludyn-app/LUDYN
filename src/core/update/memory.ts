import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// What LUDYN remembers about updates between starts, beside the downloaded files: state/updates/memory.json. Versions and
// one time, nothing of the user's.

interface Remembered {
  /** When GitHub last said what the newest version is. */
  at: string | null;
  /** The version a Windows notification was sent for. */
  told: string | null;
  /** The version the user said yes to: an interrupted download of it goes on by itself. */
  wanted: string | null;
  /** The version 先不要 was pressed for. */
  later: string | null;
}
const FIELDS = ['at', 'told', 'wanted', 'later'] as const;

export class UpdateMemory {
  #file: string;
  #kept: Remembered = { at: null, told: null, wanted: null, later: null };

  constructor(home: string) {
    this.#file = path.join(home, 'state', 'updates', 'memory.json');
    try {
      const raw = JSON.parse(readFileSync(this.#file, 'utf8')) as Record<string, unknown>;
      for (const field of FIELDS) if (typeof raw[field] === 'string') this.#kept[field] = raw[field];
    } catch {
      // None yet, or not readable: the worst that follows is one question and one notification again.
    }
  }

  get now(): Readonly<Remembered> {
    return this.#kept;
  }

  set(change: Partial<Remembered>): void {
    this.#kept = { ...this.#kept, ...change };
    mkdirSync(path.dirname(this.#file), { recursive: true });
    writeFileSync(`${this.#file}.tmp`, JSON.stringify(this.#kept));
    renameSync(`${this.#file}.tmp`, this.#file);
  }
}

/**
 * Versions before this one asked the user to sign in to GitHub for updates. What that left on this computer goes at the
 * first start: the sign-in itself, kept encrypted under this name, and whose it was.
 */
export function removeOldSignIn(home: string): void {
  const kept = `${Buffer.from('github:updates', 'utf8').toString('hex')}.bin`;
  for (const file of [path.join(home, 'state', 'secrets', kept), path.join(home, 'state', 'updates', 'github.json')]) {
    try {
      rmSync(file, { force: true });
    } catch {
      // Held by another program for a moment: tried again at the next start.
    }
  }
}
