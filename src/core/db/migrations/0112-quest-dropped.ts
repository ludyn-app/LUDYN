import type { Migration } from '../migrate.ts';

// 「不做了」: the user decides a quest will not be done. quests.accepted_at says when a quest was over, and stays the one
// question "is it over?" asks. dropped_at is filled, with the same time, only when it was over because it will not be
// done: whatever asks "was it taken in?" must look at both.
export const questDropped: Migration = {
  version: 112,
  name: 'quest-dropped',
  sql: `
    ALTER TABLE quests ADD COLUMN dropped_at TEXT CHECK (dropped_at IS NULL OR accepted_at IS NOT NULL);
  `,
};
