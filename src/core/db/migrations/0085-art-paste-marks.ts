import type { Migration } from '../migrate.ts';

// Art references, fourth version, part one. A pasted picture keeps how it came (via 'clipboard'), the picture's own
// address and the page title when the clipboard carried them; marks on a picture are kept apart from its file, in
// shares of the picture (marks, JSON), their numbers never reused (mark_next). A style book's citation of a reference
// may point at one of its marks (cite_marks on the version, the user's choice).
export const artPasteMarks: Migration = {
  version: 85,
  name: 'art-paste-marks',
  sql: `
    ALTER TABLE art_refs ADD COLUMN via TEXT NOT NULL DEFAULT '';
    ALTER TABLE art_refs ADD COLUMN picture_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE art_refs ADD COLUMN page_title TEXT NOT NULL DEFAULT '';
    ALTER TABLE art_refs ADD COLUMN marks TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE art_refs ADD COLUMN mark_next INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE style_book_versions ADD COLUMN cite_marks TEXT NOT NULL DEFAULT '{}';
  `,
};
