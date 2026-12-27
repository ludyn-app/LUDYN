import type { Migration } from '../migrate.ts';

// Art references, first version: boards of a project (a kind of layout on the bench), their directions, and the
// references on them. Every reference keeps where it came from (origin, url, site, author), its licence and "what to
// take from it"; the picture or 3D file itself is the user's file in the project's art-reference folder (file,
// relative to it). Removing a reference or a board keeps the row (removed_at, deleted_at) so it can be undone; LUDYN
// never deletes the user's files.
export const artReferences: Migration = {
  version: 42,
  name: 'art-references',
  sql: `
    CREATE TABLE art_boards (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name          TEXT NOT NULL,
      chosen        TEXT,                                -- the chosen direction's id, or NULL
      position      INTEGER NOT NULL,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL,
      deleted_at    TEXT
    ) STRICT;

    CREATE TABLE art_directions (
      id            TEXT PRIMARY KEY,
      board_id      TEXT NOT NULL REFERENCES art_boards (id) ON DELETE CASCADE,
      letter        TEXT NOT NULL,                       -- A, B, C… ("方向 {letter}")
      position      INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE art_refs (
      id            TEXT PRIMARY KEY,
      board_id      TEXT NOT NULL REFERENCES art_boards (id) ON DELETE CASCADE,
      direction_id  TEXT,                                -- NULL: not grouped yet
      kind          TEXT NOT NULL CHECK (kind IN ('image', 'link', 'model')),
      file          TEXT,                                -- relative to the project's art-reference folder; NULL for a link
      origin        TEXT NOT NULL CHECK (origin IN ('computer', 'web')),
      url           TEXT NOT NULL DEFAULT '',            -- the address, or the file's own name for one from the computer
      site          TEXT NOT NULL DEFAULT '',
      author        TEXT NOT NULL DEFAULT '',
      license       TEXT NOT NULL DEFAULT 'unknown' CHECK (license IN ('unknown', 'own', 'cc0', 'ccby', 'ccbysa', 'ccbync', 'bought', 'custom')),
      license_note  TEXT NOT NULL DEFAULT '',
      usable        INTEGER NOT NULL DEFAULT 0,
      take          TEXT NOT NULL DEFAULT '',
      added_at      TEXT NOT NULL,
      added_by      TEXT NOT NULL,                       -- 'user' (members come in the second version)
      position      INTEGER NOT NULL,
      removed_at    TEXT
    ) STRICT;

    CREATE INDEX art_refs_board ON art_refs (board_id);
  `,
};
