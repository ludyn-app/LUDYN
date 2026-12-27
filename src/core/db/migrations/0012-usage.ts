import type { Migration } from '../migrate.ts';

// Usage: a member's reasoning effort, and one row per finished turn so usage can be added up per project.
export const usage: Migration = {
  version: 12,
  name: 'usage',
  sql: `
    ALTER TABLE members ADD COLUMN effort TEXT NOT NULL DEFAULT '';
    CREATE TABLE usage_turns (
      id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      cli TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      cost_usd REAL,
      tokens INTEGER
    );
    CREATE INDEX usage_turns_by_time ON usage_turns (ended_at);
  `,
};
