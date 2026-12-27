import type { Migration } from '../migrate.ts';

// The always-allow list. On this computer only: never synchronised, never written into a project. allow_uses keeps
// every automatic allow and is never cleared, not even when its rule is removed (it keeps a copy of what the rule
// said).
export const alwaysAllow: Migration = {
  version: 19,
  name: 'always-allow',
  sql: `
    CREATE TABLE allow_rules (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('edit-folder', 'command')),
      folder_real TEXT,
      command TEXT,
      cwd_real TEXT,
      project_real TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE INDEX allow_rules_by_member ON allow_rules(member_id);
    CREATE TABLE allow_pauses (
      member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      since TEXT NOT NULL
    );
    CREATE TABLE allow_uses (
      id TEXT PRIMARY KEY,
      rule_id TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      member_id TEXT NOT NULL,
      -- The project, kept as an id: when the project is removed the uses stay, shown as "the project is gone".
      project_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX allow_uses_by_member ON allow_uses(member_id, at);
  `,
};
