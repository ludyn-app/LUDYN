import type { Migration } from '../migrate.ts';

// Development commands. Kept on this computer only: never synchronised. running_since is set while a command runs, so
// that after LUDYN ended without closing properly the next start can say which were still running. It is never used to
// end any process.
export const devCommands: Migration = {
  version: 16,
  name: 'dev-commands',
  sql: `
    CREATE TABLE dev_commands (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      folder TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL,
      running_since TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX dev_commands_by_project ON dev_commands(project_id, position);
  `,
};
