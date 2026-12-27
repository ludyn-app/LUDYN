import type { Migration } from '../migrate.ts';

// The sign-in LUDYN made for its members (settings signIns.claudeCode): known by this mark, never by its name, which is
// written in the interface's language and may be changed. Only added.
export const ownSignIn: Migration = {
  version: 129,
  name: 'own-sign-in',
  sql: `
    ALTER TABLE sign_ins ADD COLUMN own INTEGER NOT NULL DEFAULT 0 CHECK (own IN (0, 1));
  `,
};
