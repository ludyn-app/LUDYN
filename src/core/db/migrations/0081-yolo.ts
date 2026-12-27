import type { Migration } from '../migrate.ts';

// YOLO: each time it was on, and on the decision wall whether LUDYN stamped an entry under YOLO and since when that
// YOLO was on. Which cards it picked, took back or left is kept on the cards themselves (sheet_items.data.yolo), so the
// summary is read from them.
export const yolo: Migration = {
  version: 81,
  name: 'yolo',
  sql: `
    CREATE TABLE yolo_runs (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      until_at TEXT NOT NULL,
      length TEXT NOT NULL,
      ended_at TEXT,
      ended_by TEXT,
      pauses TEXT NOT NULL DEFAULT '[]',
      wet_at_end INTEGER NOT NULL DEFAULT 0,
      summary_seen INTEGER NOT NULL DEFAULT 0
    );
    ALTER TABLE decision_wall ADD COLUMN stamped_by TEXT NOT NULL DEFAULT '';
    ALTER TABLE decision_wall ADD COLUMN yolo_since TEXT;
  `,
};
