import type { Migration } from '../migrate.ts';

// Art references, third version: the style book. One style book a board; its versions, each a draft until the user
// takes it, one in effect at a time. Content is JSON (src/core/art/style-book.ts).
export const styleBooks: Migration = {
  version: 52,
  name: 'style-books',
  sql: `
    CREATE TABLE style_books (
      id          TEXT PRIMARY KEY,
      board_id    TEXT NOT NULL UNIQUE REFERENCES art_boards(id) ON DELETE CASCADE,
      lesson_id   TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE style_book_versions (
      id          TEXT PRIMARY KEY,
      book_id     TEXT NOT NULL REFERENCES style_books(id) ON DELETE CASCADE,
      number      INTEGER NOT NULL,
      state       TEXT NOT NULL CHECK (state IN ('drafting', 'draft', 'live', 'old', 'sent_back')),
      member_id   TEXT,
      quest_id    TEXT,
      direction_id TEXT,
      given       TEXT NOT NULL DEFAULT '{}',
      content     TEXT,
      created_at  TEXT NOT NULL,
      drafted_at  TEXT,
      taken_at    TEXT,
      UNIQUE (book_id, number)
    );
    CREATE INDEX style_book_versions_quest ON style_book_versions (quest_id);
  `,
};
