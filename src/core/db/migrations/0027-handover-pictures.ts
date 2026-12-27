import type { Migration } from '../migrate.ts';

// A quest turned in must carry a picture. When it is turned in, LUDYN keeps a copy of each picture in the profile
// (handover-pictures/<quest>/<n>.<ext>) and shows only that copy; this table says which turn-in each copy belongs to,
// where the member had it, and its hash.
export const handoverPictures: Migration = {
  version: 27,
  name: 'handover-pictures',
  sql: `
    CREATE TABLE handover_pictures (
      id             TEXT PRIMARY KEY,
      quest_id       TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      stamp_sequence INTEGER NOT NULL,                  -- the turned-in (or part-back, or held at the gate) stamp
      number         INTEGER NOT NULL,                  -- 1, 2, ... per quest, across its turn-ins
      source         TEXT NOT NULL,                     -- the path as the member listed it
      format         TEXT NOT NULL CHECK (format IN ('png', 'jpeg', 'gif', 'webp')),
      width          INTEGER NOT NULL,
      height         INTEGER NOT NULL,
      bytes          INTEGER NOT NULL,
      sha256         TEXT NOT NULL,
      stored         TEXT NOT NULL,                     -- relative to the profile folder
      created_at     TEXT NOT NULL,
      UNIQUE (quest_id, number)
    ) STRICT;
    CREATE INDEX handover_pictures_by_stamp ON handover_pictures (stamp_sequence);
  `,
};
