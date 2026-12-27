import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type Migration } from './migrate.ts';
import { migrations as shippedMigrations } from './migrations/index.ts';

/**
 * Tables no copy of the database carries:
 * A paired browser's key hash is as good as its key (the challenge is answered from the hash);
 * - the phone: this computer's phone key and mailbox box, the pairing codes' secrets, each phone's transport keys
 *   and the counters used as their nonces. A copy restored with them would seal new letters with a counter
 *   already used under the same key (a nonce used twice); without them, every phone pairs again.
 * A backup or any other copy leaves them out; a copy restored means pairing the browser and the phones again. The
 * phone's notes (drawer_notes, phone_drawer_notes) are the user's work and are copied.
 * - what the boss said to each member, 7 days: it may hold what the boss typed in a terminal.
 * - the license key of a LUDYN from before migration 124: the upgrade takes it away, so the copy made then has none.
 */
export const NOT_COPIED_TABLES = ['browser_pairings', 'phone_desk', 'phone_offers', 'phone_devices', 'phone_seen', 'phone_keys_to_remove', 'boss_words', 'license'] as const;

/**
 * Every copy of the database goes through here: consistent (VACUUM INTO, the write-ahead log included), then the tables
 * that are never copied are emptied in the copy, with secure_delete and a VACUUM so no freed page keeps their rows. The
 * copy is made under an unfinished name and takes its own name only once emptied (28-N1): a crash in between leaves an
 * unfinished file, which the next start deletes (removeUnfinishedCopies), never a copy with the hashes under a copy's
 * name.
 */
export function copyDatabase(db: DatabaseSync, copy: string): void {
  const unfinished = copy + UNFINISHED;
  rmSync(unfinished, { force: true });
  db.prepare('VACUUM INTO ?').run(unfinished);
  const copied = new DatabaseSync(unfinished);
  try {
    copied.exec('PRAGMA secure_delete = ON;');
    for (const table of NOT_COPIED_TABLES) {
      if (copied.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) copied.exec(`DELETE FROM ${table};`);
    }
    copied.exec('VACUUM;');
  } finally {
    copied.close();
  }
  renameSync(unfinished, copy);
}

/** What an unfinished copy's name ends with. */
export const UNFINISHED = '.unfinished';

/**
 * Deletes unfinished copies (and the journal SQLite may have left beside one) in a folder: what a crash in the middle of
 * copyDatabase leaves. Run at every start for the two folders copies go to: beside the database and state/backups.
 */
export function removeUnfinishedCopies(folder: string): void {
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) {
    if (/\.sqlite\.unfinished(-journal|-wal|-shm)?$/.test(name)) rmSync(path.join(folder, name), { force: true });
  }
}

/**
 * A copy beside the database, named for the migration it was made before: studio-before-60.sqlite, then -2, -3 …; an
 * earlier copy is never written over. VACUUM INTO, because the file alone misses what is still in the write-ahead log.
 * A copy that fails leaves nothing behind (on a full disk its part would be in the way) and throws CopyFailedError.
 */
function copyBefore(db: DatabaseSync, filePath: string, version: number): void {
  const { dir, name, ext } = path.parse(filePath);
  for (let number = 1; ; number++) {
    const copy = path.join(dir, `${name}-before-${version}${number === 1 ? '' : `-${number}`}${ext}`);
    if (existsSync(copy)) continue;
    try {
      copyDatabase(db, copy);
    } catch (cause) {
      removeUnfinishedCopies(dir);
      throw new CopyFailedError(dir, cause);
    }
    return;
  }
}

/** The copy before an upgrade could not be made, so the upgrade did not go on. */
export class CopyFailedError extends Error {
  readonly folder: string;
  readonly reason: string;

  constructor(folder: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`The database could not be copied before the upgrade: ${reason}`, { cause });
    this.name = 'CopyFailedError';
    this.folder = folder;
    this.reason = reason;
  }
}

/** Opens (creating if needed) the database file and migrates it to the newest schema. */
export function openDatabase(
  filePath: string,
  migrations: readonly Migration[] = shippedMigrations,
): DatabaseSync {
  mkdirSync(path.dirname(filePath), { recursive: true });
  // A copy a crash left unfinished still holds what copies leave out (28-N1): beside the database, and the update backups.
  removeUnfinishedCopies(path.dirname(filePath));
  removeUnfinishedCopies(path.join(path.dirname(filePath), 'backups'));
  // Extensions are allowed so that sqlite-vec can load; nothing else loads one.
  const db = new DatabaseSync(filePath, { allowExtension: true });
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    migrate(db, migrations, (version) => copyBefore(db, filePath, version));
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
