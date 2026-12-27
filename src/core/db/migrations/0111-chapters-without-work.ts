import type { Migration } from '../migrate.ts';

// Two things the progress page needs after its review. chapters_without_work: chapters of the design doc the user said
// need no quest of their own (a one-line pitch, works to look at). A decision of theirs, taken back by deleting the
// row. run_sheet_entries.last_success_at: when a command last ended well by itself. A later run that fails does not
// undo that the game was built; and each milestone asks for a build made after it was reached.
export const chaptersWithoutWork: Migration = {
  version: 111,
  name: 'chapters-without-work',
  sql: `
    CREATE TABLE chapters_without_work (
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      at         TEXT NOT NULL,
      PRIMARY KEY (project_id, chapter_id)
    ) STRICT;
    ALTER TABLE run_sheet_entries ADD COLUMN last_success_at TEXT;
    UPDATE run_sheet_entries SET last_success_at = last_ended_at WHERE last_exit_code = 0;
  `,
};
