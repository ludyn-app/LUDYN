import type { Migration } from '../migrate.ts';

// The stamps and the decision wall are only ever added to (0074, 0075, 0077 refuse an UPDATE). The adversarial review
// found two more ways around that: INSERT OR REPLACE with an existing key, and a plain DELETE. Both are refused now. A
// delete is refused only while the owner is still there, so deleting a quest or a project still takes its stamps along
// (ON DELETE CASCADE runs after the parent row is gone), and deleting a project takes its wall. A later migration that
// rebuilds either table must create these triggers again.
export const onlyAddedGuards: Migration = {
  version: 80,
  name: 'only-added-guards',
  sql: `
    CREATE TRIGGER stamps_not_deleted BEFORE DELETE ON stamps
      WHEN EXISTS (SELECT 1 FROM quests WHERE id = OLD.quest_id)
    BEGIN
      SELECT RAISE(ABORT, 'stamps are only ever added to');
    END;
    CREATE TRIGGER stamps_not_replaced BEFORE INSERT ON stamps
      WHEN EXISTS (SELECT 1 FROM stamps WHERE sequence = NEW.sequence)
    BEGIN
      SELECT RAISE(ABORT, 'stamps are only ever added to');
    END;
    CREATE TRIGGER decision_wall_not_deleted BEFORE DELETE ON decision_wall
      WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
    BEGIN
      SELECT RAISE(ABORT, 'the decision wall is only ever added to');
    END;
    CREATE TRIGGER decision_wall_not_replaced BEFORE INSERT ON decision_wall
      WHEN EXISTS (SELECT 1 FROM decision_wall WHERE id = NEW.id)
    BEGIN
      SELECT RAISE(ABORT, 'the decision wall is only ever added to');
    END;
  `,
};
