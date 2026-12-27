import type { Migration } from '../migrate.ts';

// A member's own Claude Code settings blocked LUDYN's tools: the tool's name, shown on the member's
// pane until the user dismisses it.
export const toolsBlocked: Migration = {
  version: 11,
  name: 'tools-blocked',
  sql: `
    ALTER TABLE sessions ADD COLUMN tools_blocked TEXT NOT NULL DEFAULT '';
  `,
};
