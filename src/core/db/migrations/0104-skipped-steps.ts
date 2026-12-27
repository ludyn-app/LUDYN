import type { Migration } from '../migrate.ts';

// "This game does not need it" on the progress page: a step of the whole round the user put away for a project. A
// decision of theirs, not a state of the work; taken back by deleting the row.
export const skippedSteps: Migration = {
  version: 104,
  name: 'skipped-steps',
  sql: `
    CREATE TABLE skipped_steps (
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      rule       TEXT NOT NULL,
      at         TEXT NOT NULL,
      PRIMARY KEY (project_id, rule)
    ) STRICT;
  `,
};
