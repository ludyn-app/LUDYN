import type { Migration } from '../migrate.ts';

// A member's fast mode (Claude Code only), what a session was started with, and what each of Claude Code's model names
// (opus, sonnet…) stood for when a member last reported it: `before` is the version before that, until the user saw it.
// Only added.
export const modelChoices: Migration = {
  version: 130,
  name: 'model-choices',
  sql: `
    ALTER TABLE members ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 0 CHECK (fast_mode IN (0, 1));
    ALTER TABLE sessions ADD COLUMN started_fast INTEGER CHECK (started_fast IN (0, 1));
    CREATE TABLE model_names (
      alias   TEXT PRIMARY KEY,
      name    TEXT NOT NULL,
      before  TEXT,
      at      TEXT NOT NULL
    ) STRICT;
  `,
};
