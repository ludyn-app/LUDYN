import type { Migration } from '../migrate.ts';

// The telephone on My Desk. What a call used is counted with the member's turns and can be told apart (kind 'call'). The IDs
// of copies that are not cleared away yet: nothing of what was said is kept. Only added.
export const calls: Migration = {
  version: 135,
  name: 'calls',
  sql: `
    ALTER TABLE usage_turns ADD COLUMN kind TEXT NOT NULL DEFAULT 'turn' CHECK (kind IN ('turn', 'call'));
    CREATE TABLE call_copies (
      id                     TEXT PRIMARY KEY,
      cli                    TEXT NOT NULL,
      sign_in                TEXT NOT NULL,
      member_conversation_id TEXT NOT NULL,
      made_at                TEXT NOT NULL
    ) STRICT;
  `,
};
