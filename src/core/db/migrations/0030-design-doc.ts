import type { Migration } from '../migrate.ts';

// The game design doc. The chapters themselves live in the project's design-doc folder; what is kept here is only
// this computer's side: which doc, which chapters, the versions the user accepted (in the existing append-only
// revisions table, entity 'design_chapter'), rounds of questions, questions, redrafts, links from passages to
// quests, scraps sent in, members' reports, and the user's own templates. design_editing is for later.
export const designDoc: Migration = {
  version: 30,
  name: 'design-doc',
  sql: `
    CREATE TABLE design_docs (
      project_id    TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
      folder        TEXT NOT NULL,                       -- relative to the project folder; 'design-doc' by default
      confirmed_at  TEXT,                                -- the user confirmed the whole doc on this computer
      created_at    TEXT NOT NULL
    ) STRICT;

    CREATE TABLE design_chapters (
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      chapter_id    TEXT NOT NULL,                       -- the 6-character id in the file's front matter
      file          TEXT NOT NULL,                       -- its file name now
      revision      INTEGER NOT NULL DEFAULT 0,          -- the accepted version now (revisions.version)
      deleted_at    TEXT,
      PRIMARY KEY (project_id, chapter_id)
    ) STRICT;

    CREATE TABLE design_rounds (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      kind          TEXT NOT NULL CHECK (kind IN ('question', 'align')),
      member_id     TEXT NOT NULL,
      quest_id      TEXT,
      chapters      TEXT NOT NULL,                       -- JSON: [{ chapter, revision }] at the start
      created_at    TEXT NOT NULL
    ) STRICT;

    CREATE TABLE design_questions (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      chapter_id    TEXT NOT NULL,
      round_id      TEXT,
      kind          TEXT NOT NULL CHECK (kind IN ('unclear', 'missing', 'conflict', 'built_differently', 'user')),
      quote         TEXT NOT NULL DEFAULT '',
      other_quote   TEXT,                                -- JSON { chapter, quote }
      player_moment TEXT NOT NULL DEFAULT '',
      question      TEXT NOT NULL,
      answer_type   TEXT NOT NULL CHECK (answer_type IN ('choice', 'number', 'yes_no', 'free')),
      options       TEXT NOT NULL DEFAULT '[]',          -- JSON [{ answer, for_the_player }]
      view          TEXT NOT NULL DEFAULT '',
      math          TEXT,                                -- JSON { target, formula?, simulation? }
      asked_by      TEXT NOT NULL,                       -- a member id, 'user' or 'ludyn'
      state         TEXT NOT NULL CHECK (state IN ('open', 'answered', 'left_open', 'skipped', 'closed')),
      answer        TEXT,
      reason        TEXT,
      created_at    TEXT NOT NULL,
      answered_at   TEXT
    ) STRICT;
    CREATE INDEX design_questions_by_chapter ON design_questions (project_id, chapter_id, state);

    CREATE TABLE design_redrafts (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      round_id      TEXT NOT NULL,
      chapter_id    TEXT NOT NULL,
      member_id     TEXT NOT NULL,
      base_revision INTEGER NOT NULL,
      changes       TEXT NOT NULL,                       -- JSON as the member sent them
      text          TEXT NOT NULL,                       -- the whole chapter after the changes
      based_on      TEXT NOT NULL DEFAULT '[]',          -- JSON question ids
      why           TEXT NOT NULL DEFAULT '',
      math          TEXT,
      state         TEXT NOT NULL CHECK (state IN ('waiting', 'accepted', 'edited_then_accepted', 'not_taken', 'replaced')),
      created_at    TEXT NOT NULL,
      decided_at    TEXT
    ) STRICT;

    CREATE TABLE design_links (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      chapter_id    TEXT NOT NULL,
      heading_path  TEXT NOT NULL DEFAULT '',            -- e.g. "核心循環 › 失敗時"
      passage       TEXT NOT NULL,
      passage_hash  TEXT NOT NULL,
      revision      INTEGER NOT NULL,                    -- the accepted version when the work started
      quest_id      TEXT,
      drawer_note_id TEXT,
      created_at    TEXT NOT NULL
    ) STRICT;

    CREATE TABLE design_scrap_sources (
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      chapter_id    TEXT NOT NULL,
      scrap_id      TEXT NOT NULL,
      scrap_version INTEGER NOT NULL,
      text          TEXT NOT NULL,
      text_hash     TEXT NOT NULL,
      at            TEXT NOT NULL
    ) STRICT;

    CREATE TABLE design_reports (
      link_id       TEXT NOT NULL,
      quest_id      TEXT NOT NULL,
      outcome       TEXT NOT NULL CHECK (outcome IN ('as_written', 'differs', 'not_used')),
      note          TEXT NOT NULL DEFAULT '',
      at            TEXT NOT NULL
    ) STRICT;

    -- The user's own templates: personal, shared by every project.
    CREATE TABLE design_templates (
      name          TEXT PRIMARY KEY,
      chapters      TEXT NOT NULL,                       -- JSON [{ title, english, numbers, hint }] in order
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    ) STRICT;
  `,
};
