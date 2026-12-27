import type { Migration } from '../migrate.ts';

// Merging scraps and the rest of the tidy proposal. A merged scrap is kept, with its
// history, and leaves the board.
export const mergedScraps: Migration = {
  version: 9,
  name: 'merged-scraps',
  sql: `
    ALTER TABLE scraps ADD COLUMN merged_into TEXT;
    ALTER TABLE tidy_proposals ADD COLUMN cli TEXT NOT NULL DEFAULT '';
    ALTER TABLE tidy_proposals ADD COLUMN dropped INTEGER NOT NULL DEFAULT 0;   -- items LUDYN threw away
    ALTER TABLE tidy_proposals ADD COLUMN notes TEXT NOT NULL DEFAULT '[]';     -- what undo skipped, and why
    ALTER TABLE tidy_proposals ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;      -- the desk line was opened
  `,
};
