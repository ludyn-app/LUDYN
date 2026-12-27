import type { Migration } from '../migrate.ts';

// The member outside every project. Her row is a member with no project: the column only stops being NOT NULL (SQLite's
// own ALTER COLUMN; nothing is rebuilt or moved), and there is at most one such row (a plain UNIQUE would let any
// number of NULLs in). Core copies the database first (backup).
//   quest_drafts: what she hands to a project. Not a quest until the user makes it one, in that project's quest log.
//   outside_cards: what she did, shown in the conversation at that point (a scrap, the projects' state, a draft, a
//   request to read).
export const outside: Migration = {
  version: 60,
  name: 'outside',
  backup: true,
  sql: `
    ALTER TABLE members ALTER COLUMN project_id DROP NOT NULL;
    CREATE UNIQUE INDEX members_outside ON members ((project_id IS NULL)) WHERE project_id IS NULL;
    ALTER TABLE usage_turns ALTER COLUMN project_id DROP NOT NULL;
    CREATE TABLE quest_drafts (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id    TEXT NOT NULL,
      member_name  TEXT NOT NULL,
      -- who it is meant for; the user may choose someone else
      assignee_id  TEXT REFERENCES members (id) ON DELETE SET NULL,
      title        TEXT NOT NULL,
      text         TEXT NOT NULL,
      state        TEXT NOT NULL CHECK (state IN ('waiting', 'made', 'dropped')),
      quest_id     TEXT,
      created_at   TEXT NOT NULL,
      settled_at   TEXT
    ) STRICT;
    CREATE INDEX quest_drafts_by_project ON quest_drafts (project_id, state);
    CREATE TABLE outside_cards (
      sequence     INTEGER PRIMARY KEY AUTOINCREMENT,
      id           TEXT NOT NULL UNIQUE,
      -- the worksheet turn it belongs to
      turn_id      TEXT,
      kind         TEXT NOT NULL CHECK (kind IN ('jotted', 'projects', 'draft', 'read')),
      project_id   TEXT REFERENCES projects (id) ON DELETE SET NULL,
      -- the scrap or the draft
      ref          TEXT,
      -- JSON, by kind
      data         TEXT NOT NULL DEFAULT '{}',
      -- jotted: kept | taken_back; read: waiting | allowed | refused | closed
      state        TEXT NOT NULL DEFAULT '',
      created_at   TEXT NOT NULL
    ) STRICT;
  `,
};
