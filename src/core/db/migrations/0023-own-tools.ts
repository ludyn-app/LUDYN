import type { Migration } from '../migrate.ts';

// Own tools: the user's own MCP servers relayed to members. Registered field by field; no secret value is ever stored
// here (only its name and last 4 characters; the value is in the vault).
export const ownTools: Migration = {
  version: 23,
  name: 'own-tools',
  sql: `
    CREATE TABLE own_tool_servers (
      id             TEXT PRIMARY KEY,
      code           TEXT NOT NULL,                 -- short, in the member-facing tool names (own_<code>_<tool>)
      name           TEXT NOT NULL,
      description    TEXT NOT NULL DEFAULT '',
      scope          TEXT NOT NULL CHECK (scope IN ('personal', 'project')),
      project_id     TEXT REFERENCES projects (id) ON DELETE CASCADE,
      kind           TEXT NOT NULL CHECK (kind IN ('command', 'url')),
      connection     TEXT NOT NULL,                 -- JSON: command, args, cwd, env / url, headers; secret fields empty
      secret_fields  TEXT NOT NULL DEFAULT '{}',    -- JSON: field name -> secret name
      origin         TEXT NOT NULL CHECK (origin IN ('registered', 'project-file')),
      confirmed_hash TEXT,                          -- the command the user saw in full on this computer
      state          TEXT NOT NULL DEFAULT 'unchecked',
      checked_at     TEXT,
      last_error     TEXT,                          -- masked
      recalled       INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL,
      UNIQUE (project_id, code)
    ) STRICT;

    CREATE TABLE own_tools (
      server_id        TEXT NOT NULL REFERENCES own_tool_servers (id) ON DELETE CASCADE,
      name             TEXT NOT NULL,
      description      TEXT NOT NULL,
      input_schema     TEXT NOT NULL,
      mark             TEXT CHECK (mark IN ('read_only', 'changes', 'heavy')),  -- the user's own; NULL until looked at
      suggested        TEXT NOT NULL,              -- what the server says about itself, a suggestion only
      description_hash TEXT NOT NULL,
      is_new           INTEGER NOT NULL DEFAULT 1,
      first_seen_at    TEXT NOT NULL,
      PRIMARY KEY (server_id, name)
    ) STRICT;

    CREATE TABLE own_tool_grants (
      id         TEXT PRIMARY KEY,
      server_id  TEXT NOT NULL REFERENCES own_tool_servers (id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      target     TEXT NOT NULL CHECK (target IN ('team', 'role', 'member')),
      target_id  TEXT,
      tools      TEXT,                              -- JSON list, NULL for all
      take       INTEGER NOT NULL DEFAULT 0,        -- 1: taken from this member
      granted_by TEXT NOT NULL,
      granted_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE own_tool_secrets (
      name       TEXT PRIMARY KEY,
      last4      TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE own_tool_calls (
      at        TEXT NOT NULL,
      member_id TEXT NOT NULL,
      ticket    TEXT,
      server_id TEXT NOT NULL,
      tool      TEXT NOT NULL,
      ok        INTEGER NOT NULL,
      took_ms   INTEGER NOT NULL,
      error     TEXT                              -- masked
    ) STRICT;
  `,
};
