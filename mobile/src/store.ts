// The notes on this phone, kept in SQLite: they are still there after the app is closed and
// opened again. The tables and everything done with them are in src/notes-db.ts; this opens them with expo-sqlite.
import { openDatabaseSync } from 'expo-sqlite';
import { NotesDb, type Sql } from './notes-db.ts';

export function openNotes(name = 'ludyn-notes.db'): NotesDb {
  const db = openDatabaseSync(name);
  db.execSync('PRAGMA journal_mode = WAL;');
  const sql: Sql = {
    exec: (text) => db.execSync(text),
    run: (text, params = []) => void db.runSync(text, params),
    all: <T>(text: string, params: (string | number | null)[] = []) => db.getAllSync<T>(text, params),
    tx: (work) => db.withTransactionSync(work),
  };
  return new NotesDb(sql);
}
