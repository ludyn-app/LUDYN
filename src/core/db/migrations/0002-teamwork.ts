import type { Migration } from '../migrate.ts';

// Teamwork: a quest is in exactly one pair of hands at a time, moves along lines the user
// opened, and every change of hands leaves a stamp.
export const teamwork: Migration = {
  version: 2,
  name: 'teamwork',
  sql: `
    CREATE TABLE quests (
      sequence        INTEGER PRIMARY KEY AUTOINCREMENT,
      id              TEXT NOT NULL UNIQUE,
      project_id      TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      title           TEXT NOT NULL,
      about           TEXT NOT NULL DEFAULT '',
      -- assigned (by the user) | opened (by a member) | handover (made when one was first handed on)
      -- | drawer (a note given to a member) | part (split off a main quest)
      origin          TEXT NOT NULL,
      -- Who holds it now: a member, or the user ("boss": holder_member_id is NULL). Never nobody.
      holder_member_id TEXT REFERENCES members (id) ON DELETE SET NULL,
      -- the main quest this is a part of
      parent_id       TEXT REFERENCES quests (id) ON DELETE CASCADE,
      -- Minutes of members' work this quest may use, in milliseconds. NULL: no limit.
      -- A part has neither of the two: it reads its main quest.
      stamina_ms      INTEGER,
      stamina_used_ms INTEGER NOT NULL DEFAULT 0,
      -- when its text was last put into the holder's terminal; NULL while it waits for that
      delivered_at    TEXT,
      held_since      TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      -- set when the user accepted it (or, for a part, when it came back): it is finished
      accepted_at     TEXT
    ) STRICT;
    CREATE INDEX quests_by_project ON quests (project_id, accepted_at);
    CREATE INDEX quests_by_holder ON quests (holder_member_id);
    CREATE INDEX quests_by_parent ON quests (parent_id);

    -- The trail: one row per thing that happened to a quest. Only ever added to.
    CREATE TABLE stamps (
      sequence   INTEGER PRIMARY KEY AUTOINCREMENT,
      quest_id   TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      at         TEXT NOT NULL,
      kind       TEXT NOT NULL,
      -- a member's ID, "boss" or "system"; names are kept too, because members can be removed
      actor      TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      -- a member's ID or "boss"
      from_holder TEXT,
      from_name   TEXT,
      to_holder   TEXT,
      to_name     TEXT,
      note       TEXT NOT NULL DEFAULT '',
      -- JSON array of file paths
      files      TEXT NOT NULL DEFAULT '[]',
      -- direct (went along an open line) | desk (the user let it through) | NULL (not a delivery)
      route      TEXT,
      reason     TEXT,
      -- where it was done: desktop | phone | terminal | tool | system
      via        TEXT NOT NULL
    ) STRICT;
    CREATE INDEX stamps_by_quest ON stamps (quest_id, sequence);
    CREATE INDEX stamps_by_time ON stamps (at);

    -- "A may hand quests straight to B". One direction per row.
    CREATE TABLE lines (
      from_member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      to_member_id   TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      -- direct | via-me
      mode           TEXT NOT NULL,
      opened_at      TEXT NOT NULL,
      last_used_at   TEXT,
      PRIMARY KEY (from_member_id, to_member_id)
    ) STRICT;

    -- Text waiting to be put into a member's terminal once they can take it. A quest with a
    -- row here is "up next" for that member.
    CREATE TABLE deliveries (
      sequence  INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
      quest_id  TEXT REFERENCES quests (id) ON DELETE CASCADE,
      -- quest (the hand-over itself) | notice (something about a quest already in hand)
      kind      TEXT NOT NULL,
      text      TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX deliveries_by_member ON deliveries (member_id, sequence);

    -- What waits for the user on "My Desk".
    CREATE TABLE desk_items (
      sequence     INTEGER PRIMARY KEY AUTOINCREMENT,
      id           TEXT NOT NULL UNIQUE,
      -- reply | stopped | gate | turned-in
      kind         TEXT NOT NULL,
      project_id   TEXT REFERENCES projects (id) ON DELETE CASCADE,
      quest_id     TEXT REFERENCES quests (id) ON DELETE CASCADE,
      -- the member who put it there (and, for most kinds, waits for it)
      member_id    TEXT REFERENCES members (id) ON DELETE SET NULL,
      member_name  TEXT NOT NULL DEFAULT '',
      -- the text shown: a hand-over note, or the last lines of a terminal
      snapshot     TEXT NOT NULL DEFAULT '',
      -- JSON array of file paths that came with it
      files        TEXT NOT NULL DEFAULT '[]',
      -- for a gate: where it was going and why it stopped here
      target_member_id TEXT REFERENCES members (id) ON DELETE SET NULL,
      hand_kind    TEXT,
      reason       TEXT,
      -- for a stopped member: 1 once they were asked to say it plainly and answered
      restated     INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL,
      handled_at   TEXT,
      handled_how  TEXT,
      -- desktop | phone | terminal | system
      handled_via  TEXT
    ) STRICT;
    CREATE INDEX desk_items_open ON desk_items (handled_at);

    -- Things thought of but not for now.
    CREATE TABLE drawer_notes (
      sequence         INTEGER PRIMARY KEY AUTOINCREMENT,
      id               TEXT NOT NULL UNIQUE,
      text             TEXT NOT NULL,
      project_id       TEXT REFERENCES projects (id) ON DELETE SET NULL,
      target_member_id TEXT REFERENCES members (id) ON DELETE SET NULL,
      -- "boss", or the ID of the member who dropped it (the name is kept as well)
      source           TEXT NOT NULL,
      source_name      TEXT NOT NULL DEFAULT '',
      remind_at        TEXT,
      reminded_at      TEXT,
      created_at       TEXT NOT NULL,
      -- reset by "keep for later": the two-week reminder counts from here
      kept_at          TEXT NOT NULL,
      quest_id         TEXT REFERENCES quests (id) ON DELETE SET NULL,
      tossed_at        TEXT
    ) STRICT;

    -- Every finished turn of a member and how long it took: what the journal's "minutes worked"
    -- is added up from.
    CREATE TABLE turns (
      sequence    INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id   TEXT NOT NULL,
      member_name TEXT NOT NULL,
      project_id  TEXT NOT NULL,
      ended_at    TEXT NOT NULL,
      duration_ms INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX turns_by_time ON turns (ended_at);

    -- "Hold all": while 1, every hand-over lands on the user's desk.
    ALTER TABLE workspace ADD COLUMN hold_all INTEGER NOT NULL DEFAULT 0;
  `,
};
