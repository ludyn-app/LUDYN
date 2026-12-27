import type { Migration } from '../migrate.ts';

// How a command of the run sheet last ended, and which commands are the game's build: the user says which, LUDYN does
// not guess it from the command. A run the user stopped, or that LUDYN's closing ended, is not kept: it says nothing
// about the build.
export const runSheetBuilds: Migration = {
  version: 106,
  name: 'run sheet builds',
  sql: `
    ALTER TABLE run_sheet_entries ADD COLUMN is_build INTEGER NOT NULL DEFAULT 0 CHECK (is_build IN (0, 1));
    ALTER TABLE run_sheet_entries ADD COLUMN last_ended_at TEXT;
    ALTER TABLE run_sheet_entries ADD COLUMN last_exit_code INTEGER;
  `,
};
