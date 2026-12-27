import type { Migration } from '../migrate.ts';

// Art references, part 3: the hint that reference pictures might be packed into the game shows once per project;
// settled when the user adds the ignore file or says no ('done' or 'declined').
export const artIgnoreHint: Migration = {
  version: 44,
  name: 'art-ignore-hint',
  sql: `
    CREATE TABLE art_ignore_hints (
      project_id    TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
      how           TEXT NOT NULL CHECK (how IN ('done', 'declined')),
      settled_at    TEXT NOT NULL
    ) STRICT;
  `,
};
