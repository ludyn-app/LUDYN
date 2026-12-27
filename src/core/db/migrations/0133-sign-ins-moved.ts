import type { Migration } from '../migrate.ts';

// Claude Code and Codex run on sign-ins made in LUDYN only. The members that had worked on the user's own before are named
// here once, for the card on the desk that says so; `seen`: the user has read it, or there were none. Only added.
export const signInsMoved: Migration = {
  version: 133,
  name: 'sign-ins-moved',
  sql: `
    CREATE TABLE sign_ins_moved (
      one   INTEGER PRIMARY KEY CHECK (one = 1),
      names TEXT NOT NULL,
      seen  INTEGER NOT NULL CHECK (seen IN (0, 1))
    ) STRICT;
  `,
};
