import type { Migration } from '../migrate.ts';

// "I'm away for a while". One row each time the user marks themself away, for every project at once; at most one
// without an end. It always has an end time (until_at); ended_by says how it ended: the user came back, or the time ran
// out. What happened meanwhile is read from the tables that hold it (slips, the desk, round tables, drafts, letters,
// turns), not kept twice; only what nothing else records is kept here: the round tables a member asked for that were
// not opened (refused, JSON). quiet_kinds and quiet_members are "Don't tell me"; table_limit is how many round tables
// may open in all; tables lists those that did.
export const away: Migration = {
  version: 78,
  name: 'away',
  sql: `
    CREATE TABLE away_spells (
      id             TEXT PRIMARY KEY,
      started_at     TEXT NOT NULL,
      until_at       TEXT NOT NULL,
      ended_at       TEXT,
      ended_by       TEXT CHECK (ended_by IN ('back', 'time')),
      quiet_kinds    TEXT NOT NULL DEFAULT '[]',
      quiet_members  TEXT NOT NULL DEFAULT '[]',
      table_limit    INTEGER NOT NULL CHECK (table_limit BETWEEN 0 AND 5),
      tables         TEXT NOT NULL DEFAULT '[]',
      refused        TEXT NOT NULL DEFAULT '[]',
      -- the user opened the report at least once
      report_seen    INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE UNIQUE INDEX away_spells_one_open ON away_spells ((ended_at IS NULL)) WHERE ended_at IS NULL;
  `,
};
