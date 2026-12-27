import type { Migration } from '../migrate.ts';

// What opening brief a member's CLI conversation holds. The brief is the team data and the Shelf
// lessons appended to the role instructions at start-up. A conversation keeps the brief it got, so
// LUDYN remembers which one, to say when it is out of date.
export const sessionBrief: Migration = {
  version: 5,
  name: 'session-brief',
  sql: `
    -- A digest of the brief the conversation holds ('' = not known, sessions from before this).
    ALTER TABLE sessions ADD COLUMN brief_digest TEXT NOT NULL DEFAULT '';
    -- 1 when the brief LUDYN would give now differs from the one the conversation holds.
    ALTER TABLE sessions ADD COLUMN brief_stale INTEGER NOT NULL DEFAULT 0;
  `,
};
