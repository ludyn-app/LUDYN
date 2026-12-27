import type { Migration } from '../migrate.ts';

// The quest order: one order per project, set only by the user by dragging in the Quest Log; the waiting tray follows
// it. Kept on this computer only, never synchronised. Quests that are already there keep the order they were made in.
export const questOrder: Migration = {
  version: 17,
  name: 'quest-order',
  sql: `
    ALTER TABLE quests ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
    UPDATE quests SET position = sequence;
    CREATE INDEX quests_by_position ON quests(project_id, position);
  `,
};
