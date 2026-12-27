import type { Migration } from '../migrate.ts';

// The quest a schedule opened last: while it has not reached its member, no other is opened.
export const scheduleQuest: Migration = {
  version: 66,
  name: 'schedule-quest',
  sql: 'ALTER TABLE schedules ADD COLUMN last_quest_id TEXT',
};
