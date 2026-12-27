import type { Migration } from '../migrate.ts';

// Lessons on the Shelf. The text of every version is in `revisions` (entity 'lesson'); this
// table holds what is not versioned.
export const lessons: Migration = {
  version: 4,
  name: 'lessons',
  sql: `
    CREATE TABLE lessons (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      version       INTEGER NOT NULL,
      -- new | confirmed | disputed | retired (a level of trust, not a workflow)
      trust         TEXT NOT NULL DEFAULT 'new',
      -- active | backlog (over the hourly limit) | held (the instruction screen flagged it)
      state         TEXT NOT NULL DEFAULT 'active',
      author_kind   TEXT NOT NULL,            -- user | member
      author_id     TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL,
      hits          INTEGER NOT NULL DEFAULT 0,
      last_hit_at   TEXT,
      -- ok | changed (a quoted range changed) | missing (a quoted file is gone)
      sources_state TEXT NOT NULL DEFAULT 'ok'
    );
    CREATE INDEX lessons_by_project ON lessons (project_id, created_at);

    -- "Doubt this": a member says a lesson may be wrong, with its reason and sources.
    CREATE TABLE lesson_doubts (
      id          TEXT PRIMARY KEY,
      lesson_id   TEXT NOT NULL REFERENCES lessons (id) ON DELETE CASCADE,
      member_id   TEXT NOT NULL,
      reason      TEXT NOT NULL,
      sources     TEXT NOT NULL DEFAULT '[]',
      at          TEXT NOT NULL,
      seen_at     TEXT
    );

    -- Small things knowledge remembers between runs (for example the day of the last digest line).
    CREATE TABLE knowledge_marks (
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      value       TEXT NOT NULL,
      PRIMARY KEY (project_id, name)
    );
  `,
};
