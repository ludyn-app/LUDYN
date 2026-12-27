import type { Migration } from '../migrate.ts';

// The schema LUDYN is first released with. Everything that was tried and replaced before the
// first release is in the git history, not here.
export const firstRelease: Migration = {
  version: 1,
  name: 'first-release',
  sql: `
    CREATE TABLE projects (
      -- insertion order; lists are sorted by it
      sequence          INTEGER PRIMARY KEY AUTOINCREMENT,
      id                TEXT NOT NULL UNIQUE,
      name              TEXT NOT NULL,
      folder_path       TEXT NOT NULL,
      -- folder_path normalised for comparison (see projects/folder.ts)
      folder_key        TEXT NOT NULL UNIQUE,
      last_opened_at    TEXT,
      -- 1 while the project has a tab in the window
      is_open           INTEGER NOT NULL DEFAULT 0,
      -- the member who has the keyboard
      focused_member_id TEXT,
      -- which members are on screen together and how the space is divided, as JSON text
      -- (see shared/crew-view.ts). NULL: only the focused member.
      crew_view         TEXT,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL
    ) STRICT;

    -- Built-in roles live in data files; only the ones the user makes are stored here.
    CREATE TABLE custom_roles (
      sequence     INTEGER PRIMARY KEY AUTOINCREMENT,
      id           TEXT NOT NULL UNIQUE,
      name         TEXT NOT NULL,
      specialty    TEXT NOT NULL,
      instructions TEXT NOT NULL,
      -- a built-in portrait key, or an image as a data: URL
      avatar       TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    ) STRICT;

    CREATE TABLE members (
      id                 TEXT PRIMARY KEY,
      project_id         TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      role_id            TEXT NOT NULL,
      cli                TEXT NOT NULL,
      name               TEXT NOT NULL,
      model              TEXT NOT NULL DEFAULT '',
      extra_instructions TEXT NOT NULL DEFAULT '',
      -- order among the project's members, 0 first
      position           INTEGER NOT NULL,
      created_at         TEXT NOT NULL,
      updated_at         TEXT NOT NULL
    ) STRICT;
    CREATE INDEX members_by_project ON members (project_id, position);

    CREATE TABLE sessions (
      sequence        INTEGER PRIMARY KEY AUTOINCREMENT,
      id              TEXT NOT NULL UNIQUE,
      member_id       TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      -- running | exited | interrupted
      state           TEXT NOT NULL,
      -- fresh | resume
      launch_mode     TEXT NOT NULL,
      -- the CLI's own identifier for the conversation, used to resume it
      conversation_id TEXT,
      columns         INTEGER NOT NULL,
      rows            INTEGER NOT NULL,
      exit_code       INTEGER,
      started_at      TEXT NOT NULL,
      ended_at        TEXT
    ) STRICT;
    CREATE INDEX sessions_by_member ON sessions (member_id, sequence);

    -- One row: what the window looked like.
    CREATE TABLE workspace (
      singleton         INTEGER PRIMARY KEY CHECK (singleton = 1),
      active_project_id TEXT,
      window_x          INTEGER,
      window_y          INTEGER,
      window_width      INTEGER,
      window_height     INTEGER,
      window_maximized  INTEGER NOT NULL DEFAULT 0,
      updated_at        TEXT NOT NULL
    ) STRICT;

    -- What the user is writing to a member: one draft each.
    CREATE TABLE drafts (
      member_id       TEXT PRIMARY KEY REFERENCES members (id) ON DELETE CASCADE,
      text            TEXT NOT NULL,
      -- 1: goes out by itself when the member's current turn ends. Reset when LUDYN starts.
      send_after_turn INTEGER NOT NULL DEFAULT 0,
      updated_at      TEXT NOT NULL
    ) STRICT;

    -- Pictures attached to the draft. The files are in the project's message-pictures folder.
    CREATE TABLE draft_pictures (
      member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      position  INTEGER NOT NULL,
      path      TEXT NOT NULL,
      name      TEXT NOT NULL,
      PRIMARY KEY (member_id, position)
    ) STRICT;
  `,
};
