import type { Migration } from '../migrate.ts';

// The Run Sheet's own name for its table: dev_commands, made by 0016, becomes run_sheet_entries. 0016 is left as it
// shipped; rows and their ids stay as they are.
export const runSheetTable: Migration = {
  version: 18,
  name: 'run-sheet',
  sql: `
    ALTER TABLE dev_commands RENAME TO run_sheet_entries;
    DROP INDEX dev_commands_by_project;
    CREATE INDEX run_sheet_entries_by_project ON run_sheet_entries(project_id, position);
  `,
};
