import type { Migration } from '../migrate.ts';

// Carry-over notes: a member writes one for the next conversation before LUDYN starts a new one. One row each time
// LUDYN asks: asking (sent_at NULL until the round ends and it goes in), ready (handed in, waiting for the user),
// handed (a new conversation began with it), cancelled (the user stopped waiting), kept (handed in after the user
// stopped waiting; kept, nothing switched). The member's own four parts are kept as written; the user's changes are
// beside them (edited, JSON by part).
export const carryOver: Migration = {
  version: 76,
  name: 'carry-over',
  sql: `
    CREATE TABLE carry_over_notes (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id    TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      member_name  TEXT NOT NULL,
      -- the conversation it was asked in
      session_id   TEXT NOT NULL,
      quest_id     TEXT REFERENCES quests (id) ON DELETE SET NULL,
      quest_title  TEXT,
      state        TEXT NOT NULL CHECK (state IN ('asking', 'ready', 'handed', 'cancelled', 'kept')),
      -- LUDYN asked by itself (90%), not the user
      auto         INTEGER NOT NULL DEFAULT 0,
      asked_at     TEXT NOT NULL,
      sent_at      TEXT,
      -- what the user asked to add when asking again
      why          TEXT NOT NULL DEFAULT '',
      doing        TEXT NOT NULL DEFAULT '',
      progress     TEXT NOT NULL DEFAULT '',
      next_step    TEXT NOT NULL DEFAULT '',
      watch        TEXT NOT NULL DEFAULT '',
      edited       TEXT NOT NULL DEFAULT '{}',
      written_at   TEXT,
      settled_at   TEXT
    ) STRICT;
    CREATE INDEX carry_over_by_member ON carry_over_notes (member_id, asked_at);
    CREATE INDEX carry_over_by_quest ON carry_over_notes (quest_id);
  `,
};
