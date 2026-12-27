import type { Migration } from '../migrate.ts';

// LUDYN's files in a user's project: whether the user agreed, per project and CLI, and which files LUDYN wrote with
// the sha256 of what it wrote. Only that sha256 tells a file is LUDYN's.
export const projectFiles: Migration = {
  version: 14,
  name: 'project-files',
  sql: `
    CREATE TABLE project_file_consents (
      project_id TEXT NOT NULL,
      cli TEXT NOT NULL,
      answer TEXT NOT NULL,
      answered_at TEXT NOT NULL,
      PRIMARY KEY (project_id, cli)
    );
    CREATE TABLE project_files (
      project_id TEXT NOT NULL,
      cli TEXT NOT NULL,
      path TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      written_at TEXT NOT NULL,
      PRIMARY KEY (project_id, path)
    );
  `,
};
