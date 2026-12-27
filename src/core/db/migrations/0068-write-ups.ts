import type { Migration } from '../migrate.ts';

// Quests accepted after being sent back: whether the user was asked for a skill card about it, and what they said (priority 10).
export const writeUps: Migration = {
  version: 68,
  name: 'write-ups',
  sql: `
    CREATE TABLE write_ups (
      id         TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      quest_id   TEXT NOT NULL UNIQUE,
      member_id  TEXT NOT NULL,
      times      INTEGER NOT NULL,
      state      TEXT NOT NULL CHECK (state IN ('waiting', 'asked', 'left')),
      asked_at   TEXT NOT NULL
    ) STRICT;
  `,
};
