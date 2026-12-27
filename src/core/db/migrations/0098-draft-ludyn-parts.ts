import type { Migration } from '../migrate.ts';

// What in a member's message box LUDYN put there, not the boss: a run sheet's output and other text LUDYN adds under
// the box while a turn runs. A JSON list of the pieces, as put in. When the box is sent, these pieces are taken out of
// what is kept as the boss's words. Only adds a column: nothing the user has is changed.
export const draftLudynParts: Migration = {
  version: 98,
  name: 'draft-ludyn-parts',
  sql: `
    ALTER TABLE drafts ADD COLUMN ludyn_parts TEXT NOT NULL DEFAULT '[]';
  `,
};
