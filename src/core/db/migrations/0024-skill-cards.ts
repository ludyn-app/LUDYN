import type { Migration } from '../migrate.ts';

// The skill cabinet: skill cards are folders (card.md plus attachments) in LUDYN's own read-only folder (built in),
// the project's .ludyn/skills/ or the profile's skills/. These tables index them, record who has which card, every
// time one is opened, and members' proposals.
export const skillCards: Migration = {
  version: 24,
  name: 'skill-cards',
  sql: `
    CREATE TABLE skill_cards (
      id                TEXT PRIMARY KEY,
      code              TEXT NOT NULL,                  -- the folder name
      layer             TEXT NOT NULL CHECK (layer IN ('builtin', 'project', 'personal')),
      project_id        TEXT REFERENCES projects (id) ON DELETE CASCADE,
      name              TEXT NOT NULL,
      when_to_use       TEXT NOT NULL,
      version           TEXT NOT NULL,                  -- content hash of card.md and every attachment
      roles             TEXT NOT NULL DEFAULT '[]',     -- JSON: the jobs it suits
      status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
      author            TEXT NOT NULL DEFAULT '',
      confirmed_version TEXT,                           -- project cards: the version the user read in full here
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      UNIQUE (layer, project_id, code)
    ) STRICT;

    CREATE TABLE skill_card_sources (
      card_id        TEXT NOT NULL REFERENCES skill_cards (id) ON DELETE CASCADE,
      lesson_id      TEXT NOT NULL,
      lesson_version INTEGER NOT NULL,                  -- the lesson's version when the card was drafted from it
      PRIMARY KEY (card_id, lesson_id)
    ) STRICT;

    CREATE TABLE skill_mounts (
      id         TEXT PRIMARY KEY,
      card_code  TEXT NOT NULL,                         -- by name/code, so the project > personal > built-in choice applies
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      target     TEXT NOT NULL CHECK (target IN ('role', 'member')),
      target_id  TEXT NOT NULL,
      take       INTEGER NOT NULL DEFAULT 0,            -- 1: taken from this member
      mounted_by TEXT NOT NULL,
      mounted_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE skill_opens (
      id         TEXT PRIMARY KEY,
      card_id    TEXT NOT NULL,
      version    TEXT NOT NULL,
      member_id  TEXT NOT NULL,
      session_id TEXT,
      at         TEXT NOT NULL,
      outcome    TEXT CHECK (outcome IN ('followed', 'deviated', 'unused')),
      note       TEXT
    ) STRICT;
    CREATE INDEX skill_opens_by_card ON skill_opens (card_id, at);

    CREATE TABLE skill_proposals (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id   TEXT NOT NULL,
      session_id  TEXT,
      from_web    INTEGER NOT NULL DEFAULT 0,          -- that turn read a web page
      card_code   TEXT,                                -- a change to this card, or NULL for a new one
      name        TEXT NOT NULL,
      when_to_use TEXT NOT NULL,
      body        TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'stamped', 'declined')),
      decided_at  TEXT,
      created_at  TEXT NOT NULL
    ) STRICT;
  `,
};
