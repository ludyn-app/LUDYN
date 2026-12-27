import type { Migration } from '../migrate.ts';

// Who changed which file, part 2: when LUDYN first records a project, the files already changed then are written down
// with their content hash (the user's own work from before). Such a file that a member touches later is "worked on by
// more than one" (you and that member), never that member's alone.
export const fileMarkBaseline: Migration = {
  version: 47,
  name: 'file-mark-baseline',
  sql: `
    CREATE TABLE file_mark_projects (
      project_id    TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
      started_at    TEXT NOT NULL
    ) STRICT;
    CREATE TABLE file_mark_baseline (
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      path          TEXT NOT NULL,
      hash          TEXT NOT NULL,
      PRIMARY KEY (project_id, path)
    ) STRICT;
  `,
};
