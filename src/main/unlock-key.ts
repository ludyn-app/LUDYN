import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// What LUDYN locks with safeStorage opens with one key, and that key is not LUDYN's: Chromium makes it at the first
// start, keeps it in memory and writes it to <home>/browser/Local State only some ten seconds later, or while closing.
// Whatever is locked and written before that cannot be opened again if LUDYN is ended in between. So nothing is written
// until the key is known to be on disk, by what is in the files and never by the time that went by:
//
// - something an earlier run locked opens now: the key came from the disk; or
// - the key in the file is another one than when this run began: only this run writes there, and it writes the key it has.
//
// A key that is there unchanged proves nothing by itself: one Windows cannot open looks the same until Chromium replaces it.

/** As much of Electron's safeStorage as is needed here (windows-lock.ts); tests give their own. */
export interface Lock {
  available(): Promise<boolean>;
  lock(text: string): Promise<Buffer>;
  open(data: Buffer): Promise<string>;
}

const LOOK_EVERY_MS = 250;
/** How long something waits for the key to be on disk before the user is told it was not kept. */
const GIVE_UP_MS = 30_000;
/** Locked at every start that cannot open it, so that the next start has something of an earlier run to open. Holds nothing. */
const CHECK_TEXT = 'LUDYN';

/** All of it or nothing: written beside the file, put on the disk, then moved over it. */
export function writeWhole(file: string, data: Buffer | string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const beside = `${file}.part`;
  const handle = openSync(beside, 'w');
  try {
    writeFileSync(handle, data);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(beside, file);
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'unknown';

export class UnlockKey {
  #file: string;
  #checkFile: string;
  #nextFile: string;
  #giveUpMs: number;
  /** The file as this run found it; null when there was none. */
  #found: Buffer | null = null;
  #foundKey: string | null;
  #proven = false;
  /** The file was there and could not be read (in use, not allowed): Chromium could not read it either. */
  readonly unreadable: boolean = false;

  /** Made before Electron is ready: after that Chromium may have written already. */
  constructor(home: string, giveUpMs = GIVE_UP_MS) {
    this.#file = path.join(home, 'browser', 'Local State');
    this.#checkFile = path.join(home, 'state', 'unlock-check.bin');
    this.#giveUpMs = giveUpMs;
    this.#nextFile = path.join(home, 'state', 'unlock-key.next');
    try {
      writeWhole(this.#file, readFileSync(this.#nextFile));
      rmSync(this.#nextFile, { force: true });
    } catch {
      // Nothing was kept for this start (keepForNextStart), or it cannot be put there now.
    }
    try {
      this.#found = readFileSync(this.#file);
    } catch (error) {
      this.unreadable = codeOf(error) !== 'ENOENT';
    }
    this.#foundKey = this.#found ? keyIn(this.#found) : null;
  }

  /** Once Electron is ready: opens what the last run left, or leaves something for the next. */
  async begin(lock: Lock): Promise<void> {
    if (!(await lock.available())) return;
    try {
      if ((await lock.open(readFileSync(this.#checkFile))) === CHECK_TEXT) return this.opened();
    } catch {
      // None yet, or locked with a key that is gone.
    }
    try {
      writeWhole(this.#checkFile, await lock.lock(CHECK_TEXT));
    } catch {
      // Then the next start has to wait for the file again.
    }
  }

  /** Something an earlier run locked was opened. */
  opened(): void {
    this.#proven = true;
  }

  /** The key this run locks with is on disk. */
  onDisk(): boolean {
    if (this.#proven) return true;
    // What was in the file is not known, so a change cannot be told.
    if (this.unreadable) return false;
    try {
      const now = keyIn(readFileSync(this.#file));
      if (now !== null && now !== this.#foundKey) this.#proven = true;
    } catch {
      // Not there yet, or being written.
    }
    return this.#proven;
  }

  /** Waits until the key is on disk; false when it still is not after a while, and then nothing may be written. */
  async waitForDisk(): Promise<boolean> {
    if (this.onDisk()) return true;
    for (const until = Date.now() + this.#giveUpMs; Date.now() < until; ) {
      await new Promise((done) => setTimeout(done, LOOK_EVERY_MS));
      if (this.onDisk()) return true;
    }
    return false;
  }

  /** Keeps the file as this run found it under another name. Nothing promises that it helps later. */
  keepCopy(to: string): void {
    if (this.#found) writeWhole(to, this.#found);
  }

  /**
   * The file could not be read when this run began, so Chromium runs with a key of its own and will write that one over the
   * one in it, which is as good as ever. A copy is taken as soon as it can be read, and the next start puts it back before
   * Chromium looks. Nothing is lost by that: without proof (onDisk) this run locks nothing it keeps.
   */
  keepForNextStart(): void {
    const look = () => {
      try {
        const now = readFileSync(this.#file);
        if (keyIn(now) === null) return;
        clearInterval(timer);
        writeWhole(this.#nextFile, now);
      } catch {
        // Still in use: the next look.
      }
    };
    const timer = setInterval(look, LOOK_EVERY_MS);
    timer.unref();
    look();
  }

  /** The file is of no use to Chromium, which would not replace it by itself: out of the way, for the next start. */
  setAside(): void {
    rmSync(this.#file, { force: true });
  }
}

/** The (protected) key in the file's content; null when there is none. */
function keyIn(content: Buffer): string | null {
  try {
    const key = (JSON.parse(content.toString('utf8')) as { os_crypt?: { encrypted_key?: unknown } }).os_crypt?.encrypted_key;
    return typeof key === 'string' && key !== '' ? key : null;
  } catch {
    return null;
  }
}
