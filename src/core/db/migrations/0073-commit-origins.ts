import type { Migration } from '../migrate.ts';

// A line's origin. What LUDYN knew about a commit at the moment it happened: which member, which quest, and on what
// grounds. Only ever added to; the user's own answer is one more row and counts over the others, which stay. Names
// are kept too, because members leave and quests are deleted. A member's turn also keeps the quest it was for (one
// main quest in hand, or none known), so a commit of the files it touched can say which quest.
export const commitOrigins: Migration = {
  version: 73,
  name: 'commit-origins',
  sql: `
    CREATE TABLE commit_origins (
      id           INTEGER PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      sha          TEXT NOT NULL,
      -- which of the two the row is about
      side         TEXT NOT NULL CHECK (side IN ('member', 'quest')),
      -- round: made in this member's turn while only they were running; running: two or more were running;
      -- page: made from the Git page with no member chosen; group: "commit this group" for this member;
      -- quest-branch: on the quest's own branch, recorded when it was merged; group-quests: the files of the group
      -- all came from turns of this quest (quest NULL: from two or more); user: the user's own answer
      basis        TEXT NOT NULL CHECK (basis IN ('round', 'running', 'page', 'group', 'quest-branch', 'group-quests', 'user')),
      member_id    TEXT,
      member_name  TEXT,
      quest_id     TEXT,
      quest_title  TEXT,
      -- JSON array: the names behind a "not sure" (members running, quests the files came from), or the branch;
      -- ["none"] for the user's answer "not part of a quest"
      detail       TEXT NOT NULL DEFAULT '[]',
      at           TEXT NOT NULL
    ) STRICT;
    CREATE INDEX commit_origins_by_sha ON commit_origins (project_id, sha);
    ALTER TABLE member_file_marks ADD COLUMN quest_id TEXT;
  `,
};
