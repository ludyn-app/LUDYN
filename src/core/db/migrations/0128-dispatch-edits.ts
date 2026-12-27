import type { Migration } from '../migrate.ts';

// Agreeing to a plan can cover the file changes in the folders it names. Runs from before were not asked, so for them it
// does not. Only added.
export const dispatchEdits: Migration = {
  version: 128,
  name: 'dispatch-edits',
  sql: `
    ALTER TABLE work_runs ADD COLUMN edits_allowed INTEGER NOT NULL DEFAULT 0 CHECK (edits_allowed IN (0, 1));
  `,
};
