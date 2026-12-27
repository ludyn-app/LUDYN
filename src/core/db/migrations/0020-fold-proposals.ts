import type { Migration } from '../migrate.ts';

// "Ask crew to fold these together" (請隊員整併). A side seat proposes groups of lessons that say the same thing; nothing
// on the Shelf changes until the user applies groups, each of which becomes a new lesson, and the applied batch can be
// undone.
export const foldProposals: Migration = {
  version: 20,
  name: 'fold-proposals',
  sql: `
    CREATE TABLE fold_proposals (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      -- running | ready | applied | undone | dismissed | failed
      state       TEXT NOT NULL,
      cli         TEXT NOT NULL,
      picked      TEXT NOT NULL,                  -- the lesson ids sent, in order
      snapshot    TEXT NOT NULL,                  -- {lessonId: {version, trust, state}} when it was sent
      groups      TEXT NOT NULL DEFAULT '[]',
      apart       TEXT NOT NULL DEFAULT '[]',
      dropped     INTEGER NOT NULL DEFAULT 0,
      applied     TEXT NOT NULL DEFAULT '[]',     -- [{group, lessonId}]
      undo        TEXT NOT NULL DEFAULT '[]',     -- what puts each applied group back
      notes       TEXT NOT NULL DEFAULT '[]',
      error       TEXT NOT NULL DEFAULT '',
      touched     INTEGER NOT NULL DEFAULT 0,     -- the side seat changed the project's files
      seen        INTEGER NOT NULL DEFAULT 0,     -- the "proposal ready" line was opened
      created_at  TEXT NOT NULL
    );
  `,
};
