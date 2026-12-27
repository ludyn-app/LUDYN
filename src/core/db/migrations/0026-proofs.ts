import type { Migration } from '../migrate.ts';

// #19 sending for proof: the check recipes the user registers (only on this computer, never synced), the proof
// slips, their items with the rulings, and the exhibits LUDYN collected.
export const proofs: Migration = {
  version: 26,
  name: 'proofs',
  sql: `
    CREATE TABLE check_recipes (
      id             TEXT PRIMARY KEY,
      project_id     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name           TEXT NOT NULL,
      command        TEXT NOT NULL,                    -- exactly as the user typed it
      folder         TEXT NOT NULL DEFAULT '',          -- inside the project folder; '' is the folder itself
      timeout_s      INTEGER NOT NULL,                  -- the user's own number, at most 1800
      success_kind   TEXT NOT NULL CHECK (success_kind IN ('exit0', 'exit0_and_text')),
      success_text   TEXT NOT NULL DEFAULT '',
      approved_hash  TEXT,                              -- the hash of the full text the user looked at and approved
      approved_at    TEXT,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL,
      UNIQUE (project_id, name)
    );

    CREATE TABLE proof_slips (
      id             TEXT PRIMARY KEY,
      project_id     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id      TEXT,                              -- who changed the work (the sender, or the member the user sent it for)
      sent_by        TEXT NOT NULL CHECK (sent_by IN ('member', 'user')),
      subject        TEXT NOT NULL,                     -- what the rounds count against: the quest, or the member's conversation
      round          INTEGER NOT NULL,
      head           TEXT NOT NULL DEFAULT '',          -- the version when it was sent
      tree_hash      TEXT NOT NULL DEFAULT '',          -- hash of git status --porcelain when it was sent
      state          TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'judging', 'done')),
      result         TEXT,
      judge_member   TEXT,                              -- the test member the read-judged items went to
      judge_seat     TEXT,                              -- the CLI the judging seat used
      same_vendor    INTEGER NOT NULL DEFAULT 0,
      escalated      TEXT,                              -- why it is on the user's desk: 'rounds', 'blocked_twice', 'seat_touched'
      created_at     TEXT NOT NULL,
      finished_at    TEXT
    );
    CREATE INDEX proof_slips_subject ON proof_slips (subject, created_at);

    CREATE TABLE proof_items (
      slip_id        TEXT NOT NULL REFERENCES proof_slips (id) ON DELETE CASCADE,
      n              INTEGER NOT NULL,
      description    TEXT NOT NULL,
      kind           TEXT NOT NULL CHECK (kind IN ('machine', 'read', 'hands_on')),
      expected       TEXT NOT NULL,
      recipe_id      TEXT,
      recipe_name    TEXT,
      ruling        TEXT CHECK (ruling IN ('passed', 'failed', 'blocked', 'waived', 'awaiting_hands_on')),
      reason         TEXT,
      judged_by      TEXT,
      PRIMARY KEY (slip_id, n)
    );

    CREATE TABLE proof_exhibits (
      id             TEXT PRIMARY KEY,
      slip_id        TEXT NOT NULL REFERENCES proof_slips (id) ON DELETE CASCADE,
      item_n         INTEGER NOT NULL,
      kind           TEXT NOT NULL CHECK (kind IN ('log')),
      file           TEXT NOT NULL,                     -- under the profile's proofs folder
      sha256         TEXT NOT NULL,
      bytes          INTEGER NOT NULL,
      truncated      INTEGER NOT NULL DEFAULT 0,
      command        TEXT NOT NULL,
      exit_code      INTEGER,
      timed_out      INTEGER NOT NULL DEFAULT 0,
      ms             INTEGER NOT NULL,
      created_at     TEXT NOT NULL
    );
  `,
};
