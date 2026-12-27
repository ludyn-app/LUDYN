import type { Migration } from '../migrate.ts';

// Game engines. Only new tables.
//
// engine_links: which own tool server is a project's line to its engine. On this computer only: never written to the
// project's files (the CLI's path and the user's consent belong to one computer).
export const engine: Migration = {
  version: 110,
  name: 'engine',
  sql: `
    CREATE TABLE engine_links (
      project_id  TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
      server_id   TEXT NOT NULL UNIQUE REFERENCES own_tool_servers (id) ON DELETE CASCADE,
      engine      TEXT NOT NULL CHECK (engine IN ('unity')),
      approved_at TEXT NOT NULL                    -- when the user read what it means and pressed connect
    ) STRICT;

    -- Who had the editor, when, and for which quest. At most one stands for a project.
    CREATE TABLE engine_turns (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id    TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      session_id   TEXT,
      quest_id     TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      taken_at     TEXT NOT NULL,
      last_at      TEXT NOT NULL,
      started_play INTEGER NOT NULL DEFAULT 0,     -- the run going on is the member's own
      ticking      INTEGER NOT NULL DEFAULT 0,     -- LUDYN switched the editor's auto tick on for it
      changed      INTEGER NOT NULL DEFAULT 0,
      ended_at     TEXT,
      ended_why    TEXT
    ) STRICT;
    CREATE UNIQUE INDEX engine_turns_one ON engine_turns (project_id) WHERE ended_at IS NULL;
    CREATE INDEX engine_turns_quest ON engine_turns (quest_id);

    -- The pictures LUDYN took of the running game; the file is <profile>/engine-shots/<quest>/<id>.png.
    CREATE TABLE engine_shots (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      quest_id      TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      member_id     TEXT NOT NULL,
      sha256        TEXT NOT NULL,
      frame_from    INTEGER NOT NULL,
      frame_to      INTEGER NOT NULL,
      scene         TEXT NOT NULL,
      unsaved       INTEGER,                       -- NULL: not known
      errors        INTEGER,                       -- in the console; NULL: not known
      changed_after INTEGER NOT NULL DEFAULT 0,    -- changed in the same quest after it was taken
      taken_at      TEXT NOT NULL
    ) STRICT;
    CREATE INDEX engine_shots_quest ON engine_shots (quest_id, sha256);
  `,
};
