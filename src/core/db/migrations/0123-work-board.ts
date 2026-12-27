import type { Migration } from '../migrate.ts';

// The work board: what the user wrote down that no quest says, who waits for what, and what a member proposed. Only
// added: no quest is read or changed by this. A card's ID is the item's; a quest that was never an item is a card under
// its own ID, and has a row here only once the user put it somewhere.
export const workBoard: Migration = {
  version: 123,
  name: 'work-board',
  sql: `
    CREATE TABLE work_items (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      -- the card this one is a part of; a part a member gave out reads its quest instead
      parent_id     TEXT,
      -- while it is no quest; a quest's own title and words are the quest's
      title         TEXT NOT NULL DEFAULT '',
      about         TEXT NOT NULL DEFAULT '',
      -- whom the user means to give it to; 'boss': the user
      member_id     TEXT,
      place         TEXT NOT NULL CHECK (place IN ('wanted', 'linedUp')),
      -- the user's order, and the column the card stood in when that was set: one that came to another column since is on top
      position      INTEGER,
      placed_column TEXT,
      quest_id      TEXT UNIQUE,
      -- the note in the drawer it was made from: a chapter's link goes by the note
      note_id       TEXT,
      mine_since    TEXT,
      done_at       TEXT,
      created_at    TEXT NOT NULL
    ) STRICT;
    CREATE INDEX work_items_by_project ON work_items (project_id);

    -- Cards, not rows of work_items: a quest can be waited for without one.
    CREATE TABLE work_waits (
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      work_id    TEXT NOT NULL,
      waits_on   TEXT NOT NULL,
      PRIMARY KEY (work_id, waits_on)
    ) STRICT;
    CREATE INDEX work_waits_by_project ON work_waits (project_id);

    -- A member's proposal for splitting one card, until the user puts it in or puts it away.
    CREATE TABLE work_proposals (
      id         TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      work_id    TEXT NOT NULL,
      member_id  TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      state      TEXT NOT NULL CHECK (state IN ('working', 'ready')),
      parts      TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX work_proposals_by_project ON work_proposals (project_id);
  `,
};
