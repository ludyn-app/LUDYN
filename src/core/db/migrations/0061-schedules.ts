import type { Migration } from '../migrate.ts';

// Scheduled things: a quest for a member, or a run sheet entry, that comes round by itself while LUDYN is open. One
// that came round while it was closed is kept as missed until the user has seen it.
export const schedules: Migration = {
  version: 61,
  name: 'schedules',
  sql: `
    CREATE TABLE schedules (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      kind         TEXT NOT NULL CHECK (kind IN ('quest', 'command')),
      member_id    TEXT REFERENCES members (id) ON DELETE SET NULL,
      command_id   TEXT,
      title        TEXT NOT NULL,
      -- the rule, as JSON (shared/schedule.ts)
      rule         TEXT NOT NULL,
      -- null: it does not come round again
      next_at      TEXT,
      missed_at    TEXT,
      last_at      TEXT,
      -- null: not run yet; '': ran; else why it could not
      last_problem TEXT,
      created_at   TEXT NOT NULL
    ) STRICT;
    CREATE INDEX schedules_by_time ON schedules (next_at);
  `,
};
