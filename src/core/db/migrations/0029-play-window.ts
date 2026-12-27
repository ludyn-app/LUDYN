import type { Migration } from '../migrate.ts';

// #37 the play window: the allowed list per project, window passes, the tabs LUDYN reopens (not reloaded by
// themselves), the operation log, screenshots and taint marks. Only on this computer; nothing here is synced. The
// boss window keeps nothing here. (The proof exhibit kinds come with the exhibit slice.)
export const playWindow: Migration = {
  version: 29,
  name: 'play-window',
  sql: `
    CREATE TABLE play_allowed_sites (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      origin      TEXT NOT NULL,                       -- a local origin, or 'file:project'
      level       TEXT NOT NULL CHECK (level IN ('view', 'operate', 'script')),
      heavy       INTEGER NOT NULL DEFAULT 0,          -- the boss marked it heavy
      added_at    TEXT NOT NULL,
      UNIQUE (project_id, origin)
    ) STRICT;

    CREATE TABLE window_passes (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id     TEXT NOT NULL,
      quest_id      TEXT,
      turn_id       TEXT,
      sites         TEXT NOT NULL,                     -- JSON array of origins ('https://*.example.com' covers sub-domains)
      level_asked   TEXT NOT NULL CHECK (level_asked IN ('view', 'operate')),
      level_granted TEXT CHECK (level_granted IN ('view', 'operate')),
      expires       TEXT CHECK (expires IN ('quest_end', '30m', '2h')),
      expires_at    TEXT,
      state         TEXT NOT NULL CHECK (state IN ('waiting', 'granted', 'refused', 'expired', 'revoked')),
      ended_why     TEXT,                              -- refused: 'user' or 'no_answer'; revoked: 'stop', 'quest_end', 'user'
      asked_at      TEXT NOT NULL,
      answered_at   TEXT,
      taint         TEXT NOT NULL DEFAULT '[]'          -- the "read this round" sites when it was asked for
    ) STRICT;
    CREATE INDEX window_passes_by_member ON window_passes (member_id, state);

    CREATE TABLE play_tabs (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      url         TEXT NOT NULL,
      title       TEXT NOT NULL DEFAULT '',
      viewport    TEXT,
      created_at  TEXT NOT NULL,
      closed_at   TEXT
    ) STRICT;

    CREATE TABLE play_actions (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      tab_id      TEXT,
      member_id   TEXT,                                -- null: the page itself
      quest_id    TEXT,
      turn_id     TEXT,
      at          TEXT NOT NULL,
      action      TEXT NOT NULL,
      target      TEXT NOT NULL DEFAULT '',
      url         TEXT NOT NULL DEFAULT '',            -- without the query string
      result      TEXT NOT NULL CHECK (result IN ('ok', 'blocked', 'refused', 'taken_over', 'stopped', 'failed')),
      reason      TEXT,
      shot_id     TEXT
    ) STRICT;
    CREATE INDEX play_actions_by_tab ON play_actions (tab_id, at);

    CREATE TABLE play_shots (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      tab_id      TEXT,
      member_id   TEXT,
      file        TEXT NOT NULL,
      sha256      TEXT NOT NULL,
      width       INTEGER NOT NULL,
      height      INTEGER NOT NULL,
      url         TEXT NOT NULL DEFAULT '',
      at          TEXT NOT NULL
    ) STRICT;

    CREATE TABLE play_taints (
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id   TEXT NOT NULL,
      turn_id     TEXT NOT NULL,
      origin      TEXT NOT NULL,
      first_at    TEXT NOT NULL,
      PRIMARY KEY (member_id, turn_id, origin)
    ) STRICT;
  `,
};
