import type { Migration } from '../migrate.ts';

// The round table point by point: which steps it has and how far it is, what was said as points with where each comes
// from, what the user pinned, and the slips that wait for the user's stamp after it was closed.
export const roundTablePoints: Migration = {
  version: 67,
  name: 'round-table-points',
  sql: `
    ALTER TABLE round_tables ADD COLUMN steps TEXT NOT NULL DEFAULT '["draft","critique","rebuttal","verdict"]';
    ALTER TABLE round_tables ADD COLUMN steps_done INTEGER NOT NULL DEFAULT 0;
    -- Waits for the user to say "next".
    ALTER TABLE round_tables ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
    -- How long its steps have run: waiting for the user is not counted.
    ALTER TABLE round_tables ADD COLUMN spent_ms INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE round_tables ADD COLUMN outside_cli TEXT NOT NULL DEFAULT '';
    ALTER TABLE round_tables ADD COLUMN closed_at TEXT;
    ALTER TABLE round_tables ADD COLUMN wiki_page_id TEXT;
    UPDATE round_tables SET steps_done = CASE WHEN state = 'running' THEN MAX(MIN(round, 4) - 1, 0) ELSE 4 END;

    CREATE TABLE round_table_points (
      id       TEXT PRIMARY KEY,
      table_id TEXT NOT NULL REFERENCES round_tables (id) ON DELETE CASCADE,
      turn_id  TEXT NOT NULL,
      position INTEGER NOT NULL,
      text     TEXT NOT NULL,
      -- what it answers or argues against
      about    TEXT,
      -- {ref, kind, title, text}, or empty: only a view
      source   TEXT NOT NULL DEFAULT '',
      pin      TEXT NOT NULL DEFAULT '' CHECK (pin IN ('', 'decided', 'todo')),
      vote     TEXT NOT NULL DEFAULT '' CHECK (vote IN ('', 'agree', 'disagree'))
    ) STRICT;
    CREATE INDEX round_table_points_by_table ON round_table_points (table_id);

    CREATE TABLE round_table_slips (
      id          TEXT PRIMARY KEY,
      table_id    TEXT NOT NULL REFERENCES round_tables (id) ON DELETE CASCADE,
      project_id  TEXT NOT NULL,
      text        TEXT NOT NULL,
      -- the quest that waits with it
      quest_id    TEXT,
      state       TEXT NOT NULL CHECK (state IN ('waiting', 'taken', 'dropped')),
      -- where the wiki page says it, and what LUDYN wrote there
      block_id    TEXT,
      block_text  TEXT NOT NULL DEFAULT '',
      language    TEXT NOT NULL,
      asked_at    TEXT NOT NULL,
      answered_at TEXT
    ) STRICT;
    CREATE INDEX round_table_slips_by_state ON round_table_slips (state);
  `,
};
