// Where the phone keeps its link to the computer: one row in the link table of its own
// SQLite file, the record sealed with the Keystore key (LinkVault.kt) so no key is on the disk in the clear. It is
// opened once when the app starts and kept in memory (src/link/link.ts). Written synchronously: a save has happened
// when it returns, which the write-ahead counter relies on (counter.ts).
import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
import { vault } from '../../modules/ludyn-android';
import { fromHex, fromUtf8, hex, utf8 } from './bytes.ts';
import type { LinkRecord, LinkStore } from './link.ts';

export class SqliteLinkStore implements LinkStore {
  readonly #db: SQLiteDatabase;
  readonly #vault: NonNullable<ReturnType<typeof vault>>;

  constructor(name = 'ludyn-link.db') {
    const sealer = vault();
    if (!sealer) throw new Error('No Keystore in this build.');
    this.#vault = sealer;
    this.#db = openDatabaseSync(name);
    this.#db.execSync('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.#db.execSync('CREATE TABLE IF NOT EXISTS link (id INTEGER PRIMARY KEY CHECK (id = 1), sealed TEXT NOT NULL);');
  }

  load(): LinkRecord | null {
    const row = this.#db.getFirstSync<{ sealed: string }>('SELECT sealed FROM link WHERE id = 1');
    if (!row) return null;
    const opened = this.#vault.open(fromHex(row.sealed));
    if (!opened) {
      // The Keystore key is gone (data restored elsewhere, or the key was wiped): nothing can be read; start unpaired.
      this.clear();
      return null;
    }
    return JSON.parse(fromUtf8(opened)) as LinkRecord;
  }

  save(record: LinkRecord): void {
    const sealed = hex(this.#vault.seal(utf8(JSON.stringify(record))));
    this.#db.runSync('INSERT INTO link (id, sealed) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET sealed = excluded.sealed', sealed);
  }

  clear(): void {
    this.#db.runSync('DELETE FROM link');
  }
}
