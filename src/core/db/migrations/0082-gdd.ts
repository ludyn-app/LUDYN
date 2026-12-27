import type { Migration } from '../migrate.ts';

// The GDD area: the folder a project's GDD is written to, and for each page what LUDYN last wrote or read back (its
// file, the hash of that text, the names it had), so a page changed in the folder is never written over before it is
// looked at.
export const gdd: Migration = {
  version: 82,
  name: 'gdd',
  sql: `
    CREATE TABLE gdd_folders (
      project_id TEXT PRIMARY KEY,
      folder TEXT NOT NULL,
      language TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE gdd_pages (
      project_id TEXT NOT NULL,
      page_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      file TEXT NOT NULL,
      hash TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '[]',
      updated TEXT NOT NULL,
      PRIMARY KEY (project_id, page_id)
    );
  `,
};
