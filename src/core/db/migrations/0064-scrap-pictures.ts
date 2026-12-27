import type { Migration } from '../migrate.ts';

// Pictures on scraps. The files are in the profile, beside the database.
export const scrapPictures: Migration = {
  version: 64,
  name: 'scrap-pictures',
  sql: `
    CREATE TABLE scrap_pictures (
      sequence   INTEGER PRIMARY KEY AUTOINCREMENT,
      id         TEXT NOT NULL UNIQUE,
      scrap_id   TEXT NOT NULL REFERENCES scraps (id) ON DELETE CASCADE,
      format     TEXT NOT NULL,
      width      INTEGER NOT NULL,
      height     INTEGER NOT NULL,
      cover      INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX scrap_pictures_by_scrap ON scrap_pictures (scrap_id, sequence);
  `,
};
