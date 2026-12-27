import type { Migration } from '../migrate.ts';

// What the boss said to each member: a quest assigned, an answer, a reason for sending work back, what the boss sent
// from the message box, and what the boss typed into the member's terminal (the prompt a CLI's hook carries, or the
// line LUDYN's terminal saw before Enter). A rule a member writes counts as the boss's only when its quote is part of
// one of these. Kept 7 days, on this computer only, never in the project folder.
// - source: assigned | replied | sent-back | box (the message box) | prompt | typed
// A lesson's state may now also be `awaiting`: a member's rule said to be the boss's that LUDYN could not match.
export const bossWords: Migration = {
  version: 96,
  name: 'boss-words',
  sql: `
    CREATE TABLE boss_words (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id   TEXT NOT NULL,
      source      TEXT NOT NULL,
      text        TEXT NOT NULL,
      at          TEXT NOT NULL
    );
    CREATE INDEX boss_words_by_member ON boss_words (member_id, at);
    -- A member's rule the boss's words confirmed: those words, their source and time ({text, source, at} as JSON), kept with
    -- the lesson after the 7 days are over, so the Shelf can show what the boss said and when.
    ALTER TABLE lessons ADD COLUMN boss_words TEXT;
  `,
};
