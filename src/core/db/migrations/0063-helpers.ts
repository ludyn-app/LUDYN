import type { Migration } from '../migrate.ts';

// Temporary helpers: what a member asked for, what the user said, and the member LUDYN started for it.
export const helpers: Migration = {
  version: 63,
  name: 'helpers',
  sql: `
    CREATE TABLE helpers (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      -- who asked
      member_id   TEXT NOT NULL,
      task        TEXT NOT NULL,
      note        TEXT NOT NULL,
      state       TEXT NOT NULL CHECK (state IN ('waiting', 'refused', 'working', 'gone')),
      helper_id   TEXT,
      part_id     TEXT,
      asked_at    TEXT NOT NULL,
      answered_at TEXT
    ) STRICT;
    CREATE INDEX helpers_by_state ON helpers (state);
  `,
};
