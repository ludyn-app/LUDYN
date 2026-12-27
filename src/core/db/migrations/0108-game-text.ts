import type { Migration } from '../migrate.ts';

// The game's own text. The text and where each line stands live in the project's game-text/ folder; losing all of
// these tables loses neither.
//
// game_text_history: pairs of source and translation LUDYN has seen, the last few of each line, for "this source's
//   translation before" when a source is changed back.
// game_text_source_edits: every source line added or changed through LUDYN, with the quest it was done in (null: the user).
// game_text_quests: quests given from the page, with the lines they were about at the start.
// game_text_exports: every text this computer exported to a file (newlines evened out); a file that still is one of them is
//   written over without asking, also in a quest's branch folder, where it may be an older one.
export const gameText: Migration = {
  version: 108,
  name: 'game-text',
  sql: `
    CREATE TABLE game_text_history (
      id          INTEGER PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      language    TEXT NOT NULL,
      key         TEXT NOT NULL,
      source      TEXT NOT NULL,
      text        TEXT NOT NULL,
      at          TEXT NOT NULL
    ) STRICT;
    CREATE INDEX game_text_history_line ON game_text_history (project_id, language, key, id);
    CREATE TABLE game_text_source_edits (
      id          INTEGER PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      quest_id    TEXT,
      member_id   TEXT,
      key         TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('added', 'changed')),
      before      TEXT NOT NULL,
      after       TEXT NOT NULL,
      at          TEXT NOT NULL
    ) STRICT;
    CREATE INDEX game_text_source_edits_quest ON game_text_source_edits (quest_id);
    CREATE TABLE game_text_quests (
      quest_id    TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      language    TEXT NOT NULL,
      keys        TEXT NOT NULL,
      created_at  TEXT NOT NULL
    ) STRICT;
    CREATE TABLE game_text_exports (
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      file        TEXT NOT NULL,
      sha256      TEXT NOT NULL,
      at          TEXT NOT NULL,
      PRIMARY KEY (project_id, file, sha256)
    ) STRICT;
  `,
};
