import type { Migration } from '../migrate.ts';

// Service members. A service member is not a CLI: it is one of the user's own tools (server_id, an own_tool_servers
// row, whose key stays in LUDYN's vault) that takes one call at a time. It has a name and a role in one project, which
// tool of that server makes the work (call_tool) and, if the server has them, which tools give an estimate and the
// balance. The user agreed to the service's terms themselves (terms_agreed_at); cost_each is the user's own figure for
// one call ('' when none). service_calls holds each send card from the draft on: who wrote it (a member id; NULL is the
// user), what it sends, the estimate shown before sending, and after the call what came back (kept in LUDYN's holding
// folder until accepted). Nothing here is ever sent without the user's press: only the window may send, one call per
// press.
export const service: Migration = {
  version: 79,
  name: 'service',
  sql: `
    CREATE TABLE service_members (
      id              TEXT PRIMARY KEY,
      project_id      TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name            TEXT NOT NULL,
      role            TEXT NOT NULL,
      server_id       TEXT NOT NULL,
      call_tool       TEXT NOT NULL,
      estimate_tool   TEXT,
      balance_tool    TEXT,
      cost_mode       TEXT NOT NULL CHECK (cost_mode IN ('service', 'own')),
      cost_each       TEXT NOT NULL DEFAULT '',
      terms_url       TEXT NOT NULL DEFAULT '',
      terms_agreed_at TEXT NOT NULL,
      -- where accepted files go, relative to the project folder
      out_folder      TEXT NOT NULL,
      position        INTEGER NOT NULL,
      created_at      TEXT NOT NULL
    ) STRICT;
    CREATE INDEX service_members_by_project ON service_members (project_id, position);

    CREATE TABLE service_calls (
      id            TEXT PRIMARY KEY,
      service_id    TEXT NOT NULL REFERENCES service_members (id) ON DELETE CASCADE,
      quest_id      TEXT REFERENCES quests (id) ON DELETE SET NULL,
      title         TEXT NOT NULL,
      written_by    TEXT,
      text          TEXT NOT NULL,
      -- project-relative paths of the pictures to send (JSON array)
      pictures      TEXT NOT NULL DEFAULT '[]',
      state         TEXT NOT NULL CHECK (state IN ('draft', 'running', 'handed_in', 'accepted', 'returned', 'failed', 'dropped')),
      estimate      TEXT,
      estimate_from TEXT CHECK (estimate_from IN ('service', 'own')),
      cost          TEXT,
      report        TEXT NOT NULL DEFAULT '',
      -- what came back, in the holding folder: [{ name, size }] (JSON) and which of them is the picture
      files         TEXT NOT NULL DEFAULT '[]',
      picture       TEXT,
      error         TEXT,
      -- the call this one follows: a next step the service asked for, or one sent back and sent again
      follows       TEXT,
      moved_to      TEXT,
      created_at    TEXT NOT NULL,
      sent_at       TEXT,
      done_at       TEXT,
      settled_at    TEXT
    ) STRICT;
    CREATE INDEX service_calls_by_service ON service_calls (service_id, created_at);
  `,
};
