import type { Migration } from '../migrate.ts';

// Work handed out by role on its own. One run for one big card of the work board; what each of its parts has besides the
// card, the waits and the quest, which stay where they are; and a line for everything LUDYN did, with why. Only added:
// nothing that was there is read or changed by this.
export const dispatch: Migration = {
  version: 125,
  name: 'dispatch',
  sql: `
    CREATE TABLE work_runs (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      -- the big card
      work_id       TEXT NOT NULL,
      -- as the project's setting said when it began: plan (the user looks at it once) | auto
      mode          TEXT NOT NULL CHECK (mode IN ('plan', 'auto')),
      state         TEXT NOT NULL CHECK (state IN ('planning', 'plan', 'running', 'wrapUp', 'toCheck', 'done', 'stopped')),
      -- only the user lifts it: hold | usage | restart | user
      paused        TEXT,
      producer_id   TEXT,
      -- the producer brought it from a talk: its plan is looked at in both modes
      from_talk     INTEGER NOT NULL DEFAULT 0,
      limit_ms      INTEGER,
      told_near     INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL,
      started_at    TEXT,
      ended_at      TEXT
    ) STRICT;
    CREATE INDEX work_runs_by_project ON work_runs (project_id);

    CREATE TABLE work_run_items (
      work_id     TEXT PRIMARY KEY REFERENCES work_items (id) ON DELETE CASCADE,
      run_id      TEXT NOT NULL REFERENCES work_runs (id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('work', 'test', 'summary')),
      -- a preset's ID, or a custom role's
      role        TEXT NOT NULL,
      accept      TEXT NOT NULL DEFAULT '',
      -- JSON: folders of the project it changes; '' is the whole project
      folders     TEXT NOT NULL DEFAULT '[]',
      -- none | tester | user
      tested_by   TEXT NOT NULL DEFAULT 'none' CHECK (tested_by IN ('none', 'tester', 'user')),
      -- a test: the card it tests
      tests       TEXT,
      state       TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'noRole', 'handed', 'testing', 'parked', 'stuck', 'done')),
      -- failed | takenBack | gone | notReached
      stuck       TEXT,
      -- tested | handedIn | user
      taken_how   TEXT,
      returns     INTEGER NOT NULL DEFAULT 0,
      member_id   TEXT,
      handed_at   TEXT
    ) STRICT;
    CREATE INDEX work_run_items_by_run ON work_run_items (run_id);

    CREATE TABLE work_run_log (
      sequence    INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id      TEXT NOT NULL REFERENCES work_runs (id) ON DELETE CASCADE,
      work_id     TEXT,
      title       TEXT NOT NULL DEFAULT '',
      at          TEXT NOT NULL,
      what        TEXT NOT NULL,
      member_id   TEXT,
      member_name TEXT NOT NULL DEFAULT '',
      -- JSON: why it was them, or what stopped it
      why         TEXT NOT NULL DEFAULT '{}'
    ) STRICT;
    CREATE INDEX work_run_log_by_run ON work_run_log (run_id, sequence);
  `,
};
