import type { Migration } from '../migrate.ts';

// Store preparation, batch 3: the text in use for a text item (name, descriptions, tags), and the quests that give an
// item to a member, with the member's text draft waiting to be seen. A draft takes effect only when the user uses it
// after seeing the difference.
export const storeDrafts: Migration = {
  version: 58,
  name: 'store-drafts',
  sql: `
    CREATE TABLE store_texts (
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      item_id     TEXT NOT NULL,
      text        TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      PRIMARY KEY (project_id, item_id)
    );
    CREATE TABLE store_drafts (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      item_id     TEXT NOT NULL,
      member_id   TEXT NOT NULL,
      member_name TEXT NOT NULL,
      quest_id    TEXT NOT NULL,
      text        TEXT,
      state       TEXT NOT NULL CHECK (state IN ('asked', 'waiting', 'used', 'void')),
      created_at  TEXT NOT NULL,
      drafted_at  TEXT
    );
    CREATE INDEX store_drafts_quest ON store_drafts (quest_id);
  `,
};
