import type { Migration } from '../migrate.ts';

// Store preparation, batch 2: the screenshots the user picked for the store page, from the play window's shots or from
// pictures handed in with a turn-in. The picture stays where it is (nothing is cropped or copied); its size is kept for
// the check, and whether the user ticked it as suitable for all ages (only a note: it is marked again on the Steam
// side).
export const storeShots: Migration = {
  version: 56,
  name: 'store-shots',
  sql: `
    CREATE TABLE store_shots (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      source      TEXT NOT NULL CHECK (source IN ('play', 'turnin')),
      source_id   TEXT NOT NULL,
      width       INTEGER NOT NULL,
      height      INTEGER NOT NULL,
      all_ages    INTEGER NOT NULL DEFAULT 0,
      position    INTEGER NOT NULL,
      added_at    TEXT NOT NULL,
      UNIQUE (project_id, source, source_id)
    );
  `,
};
