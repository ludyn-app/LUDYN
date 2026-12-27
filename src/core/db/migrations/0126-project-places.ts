import type { Migration } from '../migrate.ts';

// Where the user keeps each thing LUDYN makes for a project: 1 in the project's folder, 0 in the profile. No row: not
// asked, and where it is decides. 'codex': whether copies for Codex members may be in the project. 'earlier': the project
// was here when an earlier LUDYN still wrote into it, so what is found there may be its doing, not a teammate's. Only added.
export const projectPlaces: Migration = {
  version: 126,
  name: 'project-places',
  sql: `
    CREATE TABLE project_places (
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      kind       TEXT NOT NULL,
      in_project INTEGER NOT NULL CHECK (in_project IN (0, 1)),
      PRIMARY KEY (project_id, kind)
    ) STRICT;
    INSERT INTO project_places (project_id, kind, in_project) SELECT id, 'earlier', 1 FROM projects;
  `,
};
