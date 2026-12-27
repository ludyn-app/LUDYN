import type { Migration } from '../migrate.ts';

// The decision wall: one row for each decision the user stamped, written at the moment of the stamp as it was then (the
// question, the options and who raised them, the quest's title, the round table's topic), so later renames do not
// change the wall. Only ever added to, as the stamps are: an overturn is a newer row that names the older one
// (overturns), never a change to the older one. question and options are JSON: {"text"} for words someone wrote, or
// {"key","params"} for LUDYN's own words, said in the user's language when shown.
export const decisionWall: Migration = {
  version: 75,
  name: 'decision-wall',
  sql: `
    CREATE TABLE decision_wall (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      -- where it was decided: a request slip or a round table
      source       TEXT NOT NULL CHECK (source IN ('slip', 'table')),
      kind         TEXT NOT NULL CHECK (kind IN ('question', 'terminal', 'table', 'overturn', 'helper', 'write-up')),
      -- what it came from: a worksheet card and its question's place (itm_…#0), a round table's slip, an overturn slip, a
      -- helper request, a skill card request; written once
      ref          TEXT NOT NULL UNIQUE,
      question     TEXT NOT NULL,
      -- [{text|key, params?, by}]: by is the name of whoever proposed it, or null
      options      TEXT NOT NULL,
      -- the option taken; -1: none of them (不算); null: not known (answered in the terminal) or words of the user's own
      chosen       INTEGER,
      -- what was answered, as it was handed on (the option, or the user's own words)
      chosen_text  TEXT NOT NULL DEFAULT '',
      -- a member's ID, or '' for the user
      raised_by    TEXT NOT NULL,
      raised_name  TEXT NOT NULL,
      quest_id     TEXT,
      quest_title  TEXT,
      table_id     TEXT,
      table_topic  TEXT,
      -- this decision overturns that one (taken on an overturn slip)
      -- (a project deleted takes all of its rows; CASCADE, because SET NULL would be an update)
      overturns    TEXT REFERENCES decision_wall (id) ON DELETE CASCADE,
      decided_at   TEXT NOT NULL
    ) STRICT;
    CREATE INDEX decision_wall_by_project ON decision_wall (project_id, decided_at);
    CREATE TRIGGER decision_wall_only_added BEFORE UPDATE ON decision_wall BEGIN
      SELECT RAISE(ABORT, 'the decision wall is only ever added to');
    END;

    -- An overturn the user asked for from the wall: a request slip on My Desk, "go with the new one" or "keep it".
    CREATE TABLE overturn_slips (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      entry_id    TEXT NOT NULL REFERENCES decision_wall (id) ON DELETE CASCADE,
      text        TEXT NOT NULL,
      why         TEXT NOT NULL DEFAULT '',
      state       TEXT NOT NULL CHECK (state IN ('waiting', 'taken', 'kept')),
      asked_at    TEXT NOT NULL,
      answered_at TEXT
    ) STRICT;
    CREATE INDEX overturn_slips_by_state ON overturn_slips (state);
  `,
};
