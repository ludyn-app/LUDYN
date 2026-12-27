import type { Migration } from '../migrate.ts';

// Whether a session began a new conversation because the CLI no longer had the one it was to go on with: the talk page
// says so in one line. Only added.
export const conversationLost: Migration = {
  version: 131,
  name: 'conversation-lost',
  sql: 'ALTER TABLE sessions ADD COLUMN conversation_lost INTEGER NOT NULL DEFAULT 0 CHECK (conversation_lost IN (0, 1));',
};
