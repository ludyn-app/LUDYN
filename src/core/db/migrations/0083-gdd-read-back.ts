import type { Migration } from '../migrate.ts';

// The GDD area's reading-back side: for each page the text LUDYN last wrote or read back (the base a change in the
// folder is compared with, and for conflict markers) and when (ISO, to tell a member's turn after it); and for each
// page changed in the folder what LUDYN made of it: waiting for the boss, a member's draft in the waiting tray, both
// sides changed (conflict markers), over 1 MB, a read-only page put back (its text kept 7 days in the profile), or
// confirmed by the boss.
export const gddReadBack: Migration = {
  version: 83,
  name: 'gdd-read-back',
  sql: `
    ALTER TABLE gdd_pages ADD COLUMN text TEXT NOT NULL DEFAULT '';
    ALTER TABLE gdd_pages ADD COLUMN written_at TEXT NOT NULL DEFAULT '';
    CREATE TABLE gdd_changes (
      project_id TEXT NOT NULL,
      page_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('wait', 'member', 'conflict', 'too_big', 'put_back', 'confirmed')),
      disk_hash TEXT NOT NULL,
      member_id TEXT,
      draft_id TEXT,
      running TEXT NOT NULL DEFAULT '[]',
      ludyn_key TEXT,
      put_back TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (project_id, page_id)
    );
  `,
};
