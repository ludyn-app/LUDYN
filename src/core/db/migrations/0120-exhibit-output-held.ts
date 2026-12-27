import type { Migration } from '../migrate.ts';

// The command had ended, but something it left running still held its output: what came later is not in the
// exhibit. Only added.
export const exhibitOutputHeld: Migration = {
  version: 120,
  name: 'exhibit-output-held',
  sql: `
    ALTER TABLE proof_exhibits ADD COLUMN output_held INTEGER NOT NULL DEFAULT 0;
  `,
};
