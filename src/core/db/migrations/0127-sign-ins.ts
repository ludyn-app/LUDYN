import type { Migration } from '../migrate.ts';

// More than one account of the same maker. A sign-in is a folder of its own under the profile, which that CLI keeps its
// sign-in, settings and conversations in; LUDYN keeps only its name. '' on a member or a session is the sign-in the CLI
// already uses on this computer. Only added.
export const signIns: Migration = {
  version: 127,
  name: 'sign-ins',
  sql: `
    CREATE TABLE sign_ins (
      id         TEXT PRIMARY KEY,
      cli        TEXT NOT NULL,
      name       TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    ALTER TABLE members ADD COLUMN sign_in TEXT NOT NULL DEFAULT '';
    ALTER TABLE sessions ADD COLUMN sign_in TEXT NOT NULL DEFAULT '';
  `,
};
