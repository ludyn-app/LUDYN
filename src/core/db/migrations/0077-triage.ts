import type { Migration } from '../migrate.ts';

// The assistant's triage.
//
// 1. The decision wall takes a third source, a working rule the user took or left. Its CHECKs are rebuilt: a new table
//    with the wider CHECKs takes every row, then takes the old one's name. Nothing is updated, so the wall stays
//    insert-only. Dropping the old table deletes its rows first (and, by CASCADE, the overturn slips that point at
//    them), so the overturn slips are kept aside and put back as they were. The new table's self-reference names the
//    new table, so that dropping the old one touches none of its rows; the rename then points it at decision_wall.
// 2. triage_matters: one thing the user handed to the project's resident assistant, from a request slip or a scrap, and
//    what she made of it: a letter with one proposed working rule (small) or a suggested round table (big), with the four
//    points she weighed it on. Nothing in it takes effect until the user takes it.
// 3. triage_projects: "Send members' slips to the assistant first", per project (off unless set).
export const triage: Migration = {
  version: 77,
  name: 'triage',
  backup: true,
  sql: `
    CREATE TABLE decision_wall_rebuilt (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      source       TEXT NOT NULL CHECK (source IN ('slip', 'table', 'rule')),
      kind         TEXT NOT NULL CHECK (kind IN ('question', 'terminal', 'table', 'overturn', 'helper', 'write-up', 'rule')),
      ref          TEXT NOT NULL UNIQUE,
      question     TEXT NOT NULL,
      options      TEXT NOT NULL,
      chosen       INTEGER,
      chosen_text  TEXT NOT NULL DEFAULT '',
      raised_by    TEXT NOT NULL,
      raised_name  TEXT NOT NULL,
      quest_id     TEXT,
      quest_title  TEXT,
      table_id     TEXT,
      table_topic  TEXT,
      overturns    TEXT REFERENCES decision_wall_rebuilt (id) ON DELETE CASCADE,
      decided_at   TEXT NOT NULL
    ) STRICT;
    INSERT INTO decision_wall_rebuilt SELECT id, project_id, source, kind, ref, question, options, chosen, chosen_text, raised_by, raised_name, quest_id, quest_title, table_id, table_topic, overturns, decided_at FROM decision_wall ORDER BY rowid;
    CREATE TEMP TABLE overturn_slips_kept AS SELECT * FROM overturn_slips;
    DROP TABLE overturn_slips;
    DROP TABLE decision_wall;
    ALTER TABLE decision_wall_rebuilt RENAME TO decision_wall;
    CREATE INDEX decision_wall_by_project ON decision_wall (project_id, decided_at);
    CREATE TRIGGER decision_wall_only_added BEFORE UPDATE ON decision_wall BEGIN
      SELECT RAISE(ABORT, 'the decision wall is only ever added to');
    END;
    CREATE TABLE overturn_slips (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      entry_id    TEXT NOT NULL REFERENCES decision_wall (id) ON DELETE CASCADE,
      text        TEXT NOT NULL,
      why         TEXT NOT NULL DEFAULT '',
      state       TEXT NOT NULL CHECK (state IN ('waiting', 'taken', 'kept')),
      asked_at    TEXT NOT NULL,
      answered_at TEXT
    ) STRICT;
    INSERT INTO overturn_slips (id, project_id, entry_id, text, why, state, asked_at, answered_at)
      SELECT id, project_id, entry_id, text, why, state, asked_at, answered_at FROM overturn_slips_kept;
    DROP TABLE overturn_slips_kept;
    CREATE INDEX overturn_slips_by_state ON overturn_slips (state);

    CREATE TABLE triage_matters (
      id              TEXT PRIMARY KEY,
      project_id      TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      assistant_id    TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      assistant_name  TEXT NOT NULL,
      -- where it came from: a request slip (a worksheet card) or a scrap on the bench
      source          TEXT NOT NULL CHECK (source IN ('slip', 'scrap')),
      source_ref      TEXT NOT NULL,
      -- whose it was: the member who asked the slip, or '' (a scrap)
      raised_by       TEXT NOT NULL DEFAULT '',
      raised_name     TEXT NOT NULL DEFAULT '',
      quest_id        TEXT REFERENCES quests (id) ON DELETE SET NULL,
      quest_title     TEXT,
      -- what was handed to her, as it was then: the slip's questions and options, or the scrap's title and body (JSON)
      matter          TEXT NOT NULL,
      -- asking: she is weighing it (sent_at once the words went out); letter / table: what she handed in waits for the
      -- user; taken / left: the user's stamp; answered: the slip was answered first, so it was put away; opened: the
      -- round table was opened from it; withdrawn: the user took it back before she answered
      state           TEXT NOT NULL CHECK (state IN ('asking', 'letter', 'table', 'taken', 'left', 'answered', 'opened', 'withdrawn')),
      sent_at         TEXT,
      impact          TEXT CHECK (impact IN ('small', 'big')),
      title           TEXT NOT NULL DEFAULT '',
      body            TEXT NOT NULL DEFAULT '',
      -- {files: {paths, note, missing}, members: {names, note}, undo: {easy, note}, cost: {note}}
      points          TEXT NOT NULL DEFAULT '{}',
      rule            TEXT NOT NULL DEFAULT '',
      scope           TEXT NOT NULL DEFAULT '',
      -- the options she would pick on the slip: {question: label}
      answers         TEXT NOT NULL DEFAULT '{}',
      -- the rule as the user changed it before taking it, or null
      rule_edited     TEXT,
      table_topic     TEXT NOT NULL DEFAULT '',
      -- [{memberId, name}]
      table_seats     TEXT NOT NULL DEFAULT '[]',
      -- the user weighed it the other way (你改判過), and why
      rejudged        INTEGER NOT NULL DEFAULT 0,
      why             TEXT NOT NULL DEFAULT '',
      lesson_id       TEXT,
      lesson_title    TEXT,
      table_id        TEXT,
      asked_at        TEXT NOT NULL,
      written_at      TEXT,
      settled_at      TEXT
    ) STRICT;
    CREATE INDEX triage_by_state ON triage_matters (state);
    CREATE INDEX triage_by_source ON triage_matters (source, source_ref);

    CREATE TABLE triage_projects (
      project_id   TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
      slips_first  INTEGER NOT NULL DEFAULT 0
    ) STRICT;
  `,
};
