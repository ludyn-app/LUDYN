import type { Migration } from '../migrate.ts';

// The style book, batch 3: what the member said about an art quest's work against a style book version: the two
// references it compared with, and do / don't ticked yes or no (its own word, shown as such). One a quest and book;
// given again, it replaces the earlier.
export const questStyleChecks: Migration = {
  version: 54,
  name: 'quest-style-checks',
  sql: `
    CREATE TABLE quest_style_checks (
      quest_id    TEXT NOT NULL,
      book_id     TEXT NOT NULL REFERENCES style_books(id) ON DELETE CASCADE,
      version     INTEGER NOT NULL,
      member_id   TEXT NOT NULL,
      member_name TEXT NOT NULL,
      refs        TEXT NOT NULL DEFAULT '[]',
      ticks       TEXT NOT NULL DEFAULT '[]',
      created_at  TEXT NOT NULL,
      PRIMARY KEY (quest_id, book_id)
    );
  `,
};
