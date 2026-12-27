import type { Migration } from '../migrate.ts';

// LUDYN's own skill cards a role begins with (#27): which were handed out in a project. One the user took back is not handed again.
export const defaultMounts: Migration = {
  version: 69,
  name: 'default-mounts',
  sql: `
    CREATE TABLE skill_defaults (
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      role_id    TEXT NOT NULL,
      card_code  TEXT NOT NULL,
      PRIMARY KEY (project_id, role_id, card_code)
    ) STRICT;
  `,
};
