import type { Migration } from '../migrate.ts';

// Tags on scraps: one list per project (its order gives each its colour), and which scrap has which; a suggested one is
// the scrap's only once the user keeps it.
export const scrapTags: Migration = {
  version: 65,
  name: 'scrap-tags',
  sql: `
    CREATE TABLE bench_tags (
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      position   INTEGER NOT NULL,
      PRIMARY KEY (project_id, name)
    ) STRICT;
    CREATE TABLE scrap_tags (
      sequence   INTEGER PRIMARY KEY AUTOINCREMENT,
      scrap_id   TEXT NOT NULL REFERENCES scraps (id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      suggested  INTEGER NOT NULL DEFAULT 0,
      UNIQUE (scrap_id, name)
    ) STRICT;
  `,
};
