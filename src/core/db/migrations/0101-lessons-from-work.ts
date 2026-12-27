import type { Migration } from '../migrate.ts';

// What the work itself teaches: a reason for sending work back, a problem a member found, a note from the user's own
// play, and an estimate against what it really came to, each one able to become a lesson. Only new tables: nothing the
// user has is rewritten.
//
// None of these is kept in a project's archive (src/core/projects/archive.ts): they hang on quests, which are not kept
// either, and an archive brought back must find every table it keeps made exactly as here. What is kept with the lessons
// is the lessons themselves, their doubts and their use rows (the boss's "this lesson did it" is a use row, way 'blame').
//
// lesson_shape_asks: a member LUDYN asked to fill in a lesson's title, situation and trigger (shape_lesson); only that
// member may, once. what 'fields' or, for an estimate against the actual, 'estimate' (the detail may be written too).
// quest_findings: the problems a member listed when turning a quest in (hand_over findings), kept until the user takes or
// sends back the turn-in; lesson_id once the user kept one as a lesson.
// quest_estimates: the estimates a member gave when turning a quest in; decided_actual is the actual the user last said
// 記住 or 不用 to (a later actual that is again far off asks again).
// estimate_actuals: what an estimate really came to, measured by a member (hand_over measured) or typed by the user; in
// the estimate's unit.
export const lessonsFromWork: Migration = {
  version: 101,
  name: 'lessons-from-work',
  sql: `
    CREATE TABLE lesson_shape_asks (
      lesson_id   TEXT NOT NULL,
      member_id   TEXT NOT NULL,
      what        TEXT NOT NULL CHECK (what IN ('fields', 'estimate')),
      asked_at    TEXT NOT NULL,
      done_at     TEXT,
      PRIMARY KEY (lesson_id, member_id)
    );
    CREATE TABLE quest_findings (
      id              TEXT PRIMARY KEY,
      quest_id        TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      member_id       TEXT NOT NULL,
      stamp_sequence  INTEGER NOT NULL,
      number          INTEGER NOT NULL,
      what            TEXT NOT NULL,
      steps           TEXT NOT NULL DEFAULT '',
      expected        TEXT NOT NULL DEFAULT '',
      actual          TEXT NOT NULL DEFAULT '',
      lesson_id       TEXT,
      UNIQUE (quest_id, stamp_sequence, number)
    );
    CREATE TABLE quest_estimates (
      id              TEXT PRIMARY KEY,
      project_id      TEXT NOT NULL,
      quest_id        TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      member_id       TEXT NOT NULL,
      stamp_sequence  INTEGER NOT NULL,
      what            TEXT NOT NULL,
      value           REAL NOT NULL,
      unit            TEXT NOT NULL,
      at              TEXT NOT NULL,
      decided_actual  INTEGER,
      decision        TEXT CHECK (decision IN ('kept', 'dismissed')),
      lesson_id       TEXT
    );
    CREATE INDEX quest_estimates_by_project ON quest_estimates (project_id, at);
    CREATE TABLE estimate_actuals (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      estimate_id  TEXT NOT NULL REFERENCES quest_estimates (id) ON DELETE CASCADE,
      value        REAL NOT NULL,
      how          TEXT NOT NULL DEFAULT '',
      by_kind      TEXT NOT NULL CHECK (by_kind IN ('member', 'boss')),
      by_id        TEXT NOT NULL,
      quest_id     TEXT,
      stamp_sequence INTEGER,
      at           TEXT NOT NULL
    );
    CREATE INDEX estimate_actuals_by_estimate ON estimate_actuals (estimate_id, id);
  `,
};
