import type { Migration } from '../migrate.ts';

// The napkin (手繪紙): a drawing on the Bench, kept as the drawing component's own scene JSON, only the latest. `revision`
// goes up on every save (an older window cannot write over a newer one); `version` goes up only when the last save is
// more than a minute old, so a stretch of drawing is one version. A member's suggestion is a note of its own, never
// part of the scene. A napkin made from a pile's "+" sits in the pile as a scrap showing its picture.
export const napkins: Migration = {
  version: 71,
  name: 'napkins',
  sql: `
    CREATE TABLE napkins (
      id                 TEXT PRIMARY KEY,
      project_id         TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      title              TEXT NOT NULL,
      scene              TEXT NOT NULL,
      revision           INTEGER NOT NULL DEFAULT 0,
      version            INTEGER NOT NULL DEFAULT 0,
      version_started_at TEXT,
      created_at         TEXT NOT NULL,
      saved_at           TEXT NOT NULL,
      has_picture        INTEGER NOT NULL DEFAULT 0,
      removed_at         TEXT
    ) STRICT;
    CREATE TABLE napkin_notes (
      id          TEXT PRIMARY KEY,
      napkin_id   TEXT NOT NULL REFERENCES napkins (id) ON DELETE CASCADE,
      member_id   TEXT NOT NULL,
      member_name TEXT NOT NULL,
      anchors     TEXT NOT NULL,
      text        TEXT NOT NULL,
      state       TEXT NOT NULL DEFAULT 'open',
      created_at  TEXT NOT NULL,
      settled_at  TEXT
    ) STRICT;
    CREATE INDEX napkin_notes_by_napkin ON napkin_notes (napkin_id, state);
    ALTER TABLE scraps ADD COLUMN napkin_id TEXT;
  `,
};
