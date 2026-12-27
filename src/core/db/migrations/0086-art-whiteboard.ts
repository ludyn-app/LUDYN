import type { Migration } from '../migrate.ts';

// Art references, fourth version, part two. Each board keeps which view the user last had (cards or board, choice 5),
// whether the first-time line was put away, and the board's drawing: only the drawing package's elements (no picture
// data; a picture element only points at a reference), with a revision so an older window never writes over a newer
// drawing. A direction can be removed (choice 3) and brought back. Members leave suggestion notes beside things on the
// board; the user takes them (a sticky note on the board) or not (choice 4).
export const artWhiteboard: Migration = {
  version: 86,
  name: 'art-whiteboard',
  sql: `
    ALTER TABLE art_boards ADD COLUMN view TEXT NOT NULL DEFAULT 'cards';
    ALTER TABLE art_boards ADD COLUMN board_intro_seen INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE art_boards ADD COLUMN scene TEXT NOT NULL DEFAULT '';
    ALTER TABLE art_boards ADD COLUMN scene_revision INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE art_directions ADD COLUMN removed_at TEXT;

    CREATE TABLE art_board_notes (
      id            TEXT PRIMARY KEY,
      board_id      TEXT NOT NULL REFERENCES art_boards (id) ON DELETE CASCADE,
      member_id     TEXT NOT NULL,
      member_name   TEXT NOT NULL,
      anchor        TEXT NOT NULL,                       -- the element on the board it points at
      text          TEXT NOT NULL,
      state         TEXT NOT NULL DEFAULT 'open',        -- open, taken, refused
      created_at    TEXT NOT NULL,
      settled_at    TEXT
    ) STRICT;
    CREATE INDEX art_board_notes_board ON art_board_notes (board_id, state);
  `,
};
