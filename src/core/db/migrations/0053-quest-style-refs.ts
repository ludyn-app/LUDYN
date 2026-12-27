import type { Migration } from '../migrate.ts';

// The style book, batch 2: an art quest records which version of each style book in effect it was given when it was
// assigned, so a newer version shows on the quest ("風格書改版了"); the quest is never moved to the new version by
// itself. Also: who drafted each version, and each style book's file.
export const questStyleRefs: Migration = {
  version: 53,
  name: 'quest-style-refs',
  sql: `
    CREATE TABLE quest_style_refs (
      quest_id    TEXT NOT NULL,
      book_id     TEXT NOT NULL REFERENCES style_books(id) ON DELETE CASCADE,
      version     INTEGER NOT NULL,
      created_at  TEXT NOT NULL,
      PRIMARY KEY (quest_id, book_id)
    );
    -- Who drafted a version, kept as they were (a member removed later still has a name on the source lines), and the
    -- file a style book is written to, fixed the first time it is taken (two boards never share one).
    ALTER TABLE style_book_versions ADD COLUMN drafter TEXT;
    ALTER TABLE style_books ADD COLUMN file TEXT;
  `,
};
