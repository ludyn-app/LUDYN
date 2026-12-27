import type { Migration } from '../migrate.ts';

// Art references, fourth version, part three: the browser extension. Each paired browser is a row; only the hash of
// its key is kept, never the key. An unpaired row stays (unpaired_at set) so a cancelled key gets "the pairing was
// cancelled" instead of "pair first". A reference that came from the extension says so (via 'browser' and which
// browser). The board the user used last is remembered so an added picture lands there.
export const browserExtension: Migration = {
  version: 88,
  name: 'browser-extension',
  sql: `
    CREATE TABLE browser_pairings (
      id TEXT PRIMARY KEY,
      browser TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      paired_at TEXT NOT NULL,
      last_sent_at TEXT,
      unpaired_at TEXT
    );
    ALTER TABLE art_refs ADD COLUMN via_browser TEXT NOT NULL DEFAULT '';
    CREATE TABLE art_last_used (
      only INTEGER PRIMARY KEY CHECK (only = 1),
      board_id TEXT NOT NULL,
      used_at TEXT NOT NULL
    );
  `,
};
