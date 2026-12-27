import type { Migration } from '../migrate.ts';

// "請老闆登入": a member's typing was refused at a password or payment field, or a site asked for HTTP sign-in while a
// member worked; the user's desk shows one line per member and tab until the user deals with it. A table of its own,
// so the desk's existing kinds stay as they are.
export const playSignIns: Migration = {
  version: 39,
  name: 'play-sign-ins',
  sql: `
    CREATE TABLE play_sign_ins (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id   TEXT NOT NULL,
      tab_id      TEXT NOT NULL,
      url         TEXT NOT NULL,                       -- without the query string or fragment
      why         TEXT NOT NULL CHECK (why IN ('password_field', 'http_auth')),
      created_at  TEXT NOT NULL,
      asked_at    TEXT NOT NULL,                       -- the last time it was asked again (same member and tab)
      handled_at  TEXT
    ) STRICT;
    CREATE INDEX play_sign_ins_open ON play_sign_ins (handled_at);
  `,
};
