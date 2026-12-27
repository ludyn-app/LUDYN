import type { Migration } from '../migrate.ts';

// The worksheet: one row per turn of a member's CLI, and one per thing in that turn (a command, a changed file, a
// question card, a permission card). Details are JSON, because they are only shown, never searched.
export const worksheet: Migration = {
  version: 13,
  name: 'worksheet',
  sql: `
    CREATE TABLE sheet_turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      cli TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      prompt TEXT NOT NULL DEFAULT '',
      report TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX sheet_turns_by_member ON sheet_turns (member_id, started_at);
    CREATE TABLE sheet_items (
      id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX sheet_items_by_turn ON sheet_items (turn_id, created_at);
  `,
};
