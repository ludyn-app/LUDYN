import type { Migration } from '../migrate.ts';

// Which refusals were for a missing picture: kept as a fact of its own, so neither the waiver nor the screen has to
// recognise the refusal's sentence (a sentence can change, and a member's own note can contain the same words).
export const pictureRefusals: Migration = {
  version: 28,
  name: 'picture-refusals',
  sql: `
    CREATE TABLE picture_refusals (
      stamp_sequence INTEGER PRIMARY KEY,               -- the refused stamp
      quest_id       TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      why            TEXT NOT NULL CHECK (why IN ('none', 'not_picture', 'empty', 'not_found', 'outside', 'too_big', 'too_small'))
    ) STRICT;
    CREATE INDEX picture_refusals_by_quest ON picture_refusals (quest_id);
  `,
};
