import type { Migration } from '../migrate.ts';

// Art references, second version: a member's suggestion waits beside a board until the user takes it (then it is a
// reference, in 還沒分組) or not (then it never is). It keeps the picture the member took with play_screenshot (its
// shot), the page that picture is of, why, and the sites the member's round had read.
export const artSuggestions: Migration = {
  version: 49,
  name: 'art-suggestions',
  sql: `
    CREATE TABLE art_suggestions (
      id            TEXT PRIMARY KEY,
      board_id      TEXT NOT NULL REFERENCES art_boards (id) ON DELETE CASCADE,
      member_id     TEXT NOT NULL,
      member_name   TEXT NOT NULL,
      quest_id      TEXT,
      quest_title   TEXT,
      shot_id       TEXT NOT NULL,
      url           TEXT NOT NULL,
      site          TEXT NOT NULL DEFAULT '',
      author        TEXT NOT NULL DEFAULT '',
      license       TEXT NOT NULL DEFAULT 'unknown',
      why           TEXT NOT NULL,
      read_sites    TEXT NOT NULL DEFAULT '[]',
      state         TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'taken', 'refused')),
      created_at    TEXT NOT NULL,
      decided_at    TEXT,
      ref_id        TEXT
    ) STRICT;
    CREATE INDEX art_suggestions_board ON art_suggestions (board_id, state);
  `,
};
