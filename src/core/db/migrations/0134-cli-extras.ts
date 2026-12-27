import type { Migration } from '../migrate.ts';

// The MCP servers and skills members get besides LUDYN's own tools: what each is called and where it was copied from. What
// is in them, keys among it, stays in the folders of LUDYN's sign-ins and is never written here. Only added.
export const cliExtras: Migration = {
  version: 134,
  name: 'cli-extras',
  sql: `
    CREATE TABLE cli_servers (
      cli            TEXT NOT NULL,
      name           TEXT NOT NULL,
      origin         TEXT NOT NULL,
      file           TEXT NOT NULL,
      source_name    TEXT NOT NULL,
      project_folder TEXT NOT NULL,
      added_at       TEXT NOT NULL,
      PRIMARY KEY (cli, name)
    ) STRICT;
    CREATE TABLE cli_skills (
      cli      TEXT NOT NULL,
      folder   TEXT NOT NULL,
      origin   TEXT NOT NULL,
      file     TEXT NOT NULL,
      added_at TEXT NOT NULL,
      PRIMARY KEY (cli, folder)
    ) STRICT;
  `,
};
