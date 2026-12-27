import type { Migration } from '../migrate.ts';

// The GDD area's reading back, second half: a page renamed in the folder (Obsidian renamed its file) remembers the name
// it took there until the boss confirms it; a page copied in the folder (two files with one id) becomes a new page of
// its own, `copy`, with the file it is in and the page it was copied from. The table is made again for the new state
// (SQLite keeps CHECK as it was made).
export const gddCopiesRenames: Migration = {
  version: 84,
  name: 'gdd-copies-renames',
  sql: `
    CREATE TABLE gdd_changes_new (
      project_id TEXT NOT NULL,
      page_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('wait', 'member', 'conflict', 'too_big', 'put_back', 'confirmed', 'copy')),
      disk_hash TEXT NOT NULL,
      member_id TEXT,
      draft_id TEXT,
      running TEXT NOT NULL DEFAULT '[]',
      ludyn_key TEXT,
      put_back TEXT,
      at TEXT NOT NULL,
      name TEXT,
      file TEXT,
      copy_of TEXT,
      PRIMARY KEY (project_id, page_id)
    );
    INSERT INTO gdd_changes_new (project_id, page_id, state, disk_hash, member_id, draft_id, running, ludyn_key, put_back, at)
      SELECT project_id, page_id, state, disk_hash, member_id, draft_id, running, ludyn_key, put_back, at FROM gdd_changes;
    DROP TABLE gdd_changes;
    ALTER TABLE gdd_changes_new RENAME TO gdd_changes;
  `,
};
