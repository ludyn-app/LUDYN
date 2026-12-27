import type { Migration } from '../migrate.ts';

// Round tables and tidying on the Bench. Both run on side seats.
export const roundTablesAndTidy: Migration = {
  version: 8,
  name: 'round-tables-and-tidy',
  sql: `
    CREATE TABLE round_tables (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      topic         TEXT NOT NULL,
      materials     TEXT NOT NULL DEFAULT '[]',
      budget        TEXT NOT NULL,               -- {rounds, minutes, words}
      moderator_cli TEXT NOT NULL,
      -- running | done | failed
      state         TEXT NOT NULL,
      round         INTEGER NOT NULL DEFAULT 0,  -- the round under way, or the last one
      ended_early   INTEGER,                     -- the round "wrap up now" stopped
      verdict       TEXT,
      error         TEXT NOT NULL DEFAULT '',
      touched       INTEGER NOT NULL DEFAULT 0,  -- a side seat changed the project's files
      seen          INTEGER NOT NULL DEFAULT 0,  -- the "verdict is in" line was opened
      started_at    TEXT NOT NULL,
      ended_at      TEXT
    );
    CREATE TABLE round_table_seats (
      id        TEXT PRIMARY KEY,
      table_id  TEXT NOT NULL REFERENCES round_tables (id) ON DELETE CASCADE,
      position  INTEGER NOT NULL,
      name      TEXT NOT NULL,
      cli       TEXT NOT NULL,
      stance    TEXT NOT NULL,
      absent    TEXT NOT NULL DEFAULT ''          -- why, when a seat dropped out
    );
    CREATE TABLE round_table_turns (
      id        TEXT PRIMARY KEY,
      table_id  TEXT NOT NULL REFERENCES round_tables (id) ON DELETE CASCADE,
      seat_id   TEXT,                             -- NULL: the moderator's verdict
      round     INTEGER NOT NULL,                 -- 1 draft, 2 critique, 3 rebuttal, 4 verdict
      text      TEXT NOT NULL DEFAULT '',
      data      TEXT NOT NULL DEFAULT '{}',       -- the JSON answer
      prompts   TEXT NOT NULL DEFAULT '[]',       -- every prompt sent (the debug view)
      note      TEXT NOT NULL DEFAULT '',         -- a quote sent back, a retry, an error
      at        TEXT NOT NULL
    );
    CREATE TABLE round_table_chimes (
      id        TEXT PRIMARY KEY,
      table_id  TEXT NOT NULL REFERENCES round_tables (id) ON DELETE CASCADE,
      for_round INTEGER NOT NULL,
      seat_id   TEXT,                             -- NULL: everyone
      text      TEXT NOT NULL,
      at        TEXT NOT NULL
    );

    CREATE TABLE tidy_proposals (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      scope       TEXT NOT NULL,                  -- {pileIds, wants}
      -- running | ready | applied | undone | failed
      state       TEXT NOT NULL,
      items       TEXT NOT NULL DEFAULT '[]',
      applied     TEXT NOT NULL DEFAULT '[]',     -- item indexes applied
      undo        TEXT NOT NULL DEFAULT '[]',     -- what puts the board back
      error       TEXT NOT NULL DEFAULT '',
      touched     INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL
    );
  `,
};
