import type { Migration } from '../migrate.ts';

// What an art quest cites and what the member said about it (0053, 0054) go when the quest goes. Neither table refers
// to quests, so this is a trigger; it also runs when a project takes its quests along.
export const questStyleCleanup: Migration = {
  version: 59,
  name: 'quest-style-cleanup',
  sql: `
    CREATE TRIGGER quest_style_cleanup AFTER DELETE ON quests BEGIN
      DELETE FROM quest_style_refs WHERE quest_id = OLD.id;
      DELETE FROM quest_style_checks WHERE quest_id = OLD.id;
    END;
  `,
};
