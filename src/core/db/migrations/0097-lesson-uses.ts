import type { Migration } from '../migrate.ts';

// Every time a lesson was put in front of a member, and what the member said about it when turning work
// in. One row each time:
// - way: rule (given in full in the rules at start) | catalog (listed in the catalog at start) | search (in ask_shelf's
//   results) | warning (named by a warning before a command; not written yet) | pull (pulled in full) | report (what
//   the member said when turning the quest in)
// - report: for way = report only: followed | deviated | unused | none (the member said nothing about it)
// - reason: the member's own words when it deviated
// What came of the quest is not stored: it is read from the quest as it stands (accepted, or sent back and not accepted
// since), the same way as knowledge_uses. Only adds a table: nothing the user has is changed.
export const lessonUses: Migration = {
  version: 97,
  name: 'lesson-uses',
  sql: `
    CREATE TABLE lesson_uses (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  TEXT NOT NULL,
      lesson_id   TEXT NOT NULL,
      member_id   TEXT NOT NULL,
      quest_id    TEXT,
      way         TEXT NOT NULL,
      report      TEXT,
      reason      TEXT NOT NULL DEFAULT '',
      at          TEXT NOT NULL
    );
    CREATE INDEX lesson_uses_by_lesson ON lesson_uses (lesson_id, at);
    CREATE INDEX lesson_uses_by_quest ON lesson_uses (quest_id, member_id);
  `,
};
