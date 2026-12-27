import type { Migration } from '../migrate.ts';

// Whether LUDYN started a CLI again that had begun nothing, to give it its first words on the command line: the talk page
// says so in one line. Only added.
export const begunAgain: Migration = {
  version: 132,
  name: 'begun-again',
  sql: 'ALTER TABLE sessions ADD COLUMN begun_again INTEGER NOT NULL DEFAULT 0 CHECK (begun_again IN (0, 1));',
};
