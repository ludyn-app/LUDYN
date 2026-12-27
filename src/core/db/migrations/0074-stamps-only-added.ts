import type { Migration } from '../migrate.ts';

// The stamps are only ever added to; until now only the code kept to that. The database itself now refuses a change
// to a stamp. Deleting is left alone: a project or a quest deleted takes its stamps along (ON DELETE CASCADE), and
// the project's delete box says so first. A later migration that rebuilds this table, or has to correct old stamps,
// must create this trigger again.
export const stampsOnlyAdded: Migration = {
  version: 74,
  name: 'stamps-only-added',
  sql: `
    CREATE TRIGGER stamps_only_added BEFORE UPDATE ON stamps BEGIN
      SELECT RAISE(ABORT, 'stamps are only ever added to');
    END;
  `,
};
