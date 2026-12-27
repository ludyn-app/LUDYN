import type { Migration } from '../migrate.ts';

// The user's mark belongs to one definition of a tool: what the server notes about it is kept too, and whether it
// became another tool since the user last looked. Only added; what was there before has no notes (NULL), and keeps its
// mark when everything that was kept is the same at the next listing.
export const ownToolDefinitions: Migration = {
  version: 121,
  name: 'own-tool-definitions',
  sql: `
    ALTER TABLE own_tools ADD COLUMN annotations TEXT;
    ALTER TABLE own_tools ADD COLUMN changed INTEGER NOT NULL DEFAULT 0;
  `,
};
