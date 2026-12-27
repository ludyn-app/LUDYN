import type { Migration } from '../migrate.ts';

// Milestones: a name and what has to be done for it, chapters of the design doc or single quests. Whether one is
// reached is worked out from the quests, never kept.
export const milestones: Migration = {
  version: 105,
  name: 'milestones',
  sql: `
    CREATE TABLE milestones (
      id         TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      position   INTEGER NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE milestone_items (
      milestone_id TEXT NOT NULL REFERENCES milestones (id) ON DELETE CASCADE,
      chapter_id   TEXT,
      quest_id     TEXT REFERENCES quests (id) ON DELETE CASCADE,
      CHECK ((chapter_id IS NULL) <> (quest_id IS NULL)),
      UNIQUE (milestone_id, chapter_id),
      UNIQUE (milestone_id, quest_id)
    ) STRICT;
  `,
};
