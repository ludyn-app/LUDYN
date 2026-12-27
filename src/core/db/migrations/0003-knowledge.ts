import type { Migration } from '../migrate.ts';

// Knowledge and ideas, first version. Everything is kept here, never as files in the
// project folder. Every change to a scrap (and later a lesson) is a new revision; old
// ones stay readable.
export const knowledge: Migration = {
  version: 3,
  name: 'knowledge',
  sql: `
    -- Topics: what scraps and lessons can be tagged with.
    CREATE TABLE topics (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name_zh     TEXT NOT NULL DEFAULT '',
      name_en     TEXT NOT NULL DEFAULT '',
      aliases     TEXT NOT NULL DEFAULT '[]',
      paths       TEXT NOT NULL DEFAULT '[]',
      color       TEXT NOT NULL DEFAULT '',
      created_by  TEXT NOT NULL DEFAULT 'user',
      created_at  TEXT NOT NULL
    );

    -- Every version of every knowledge object, append only.
    CREATE TABLE revisions (
      entity      TEXT NOT NULL,              -- scrap | lesson
      entity_id   TEXT NOT NULL,
      version     INTEGER NOT NULL,
      author_kind TEXT NOT NULL,              -- user | member | side-seat
      author_id   TEXT NOT NULL DEFAULT '',
      session_id  TEXT NOT NULL DEFAULT '',
      body        TEXT NOT NULL,              -- JSON of the object's content at this version
      reason      TEXT NOT NULL DEFAULT '',
      at          TEXT NOT NULL,
      PRIMARY KEY (entity, entity_id, version)
    );

    -- A change a member asked for that would overwrite a person's text.
    CREATE TABLE proposals (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      entity       TEXT NOT NULL,
      entity_id    TEXT NOT NULL,
      base_version INTEGER NOT NULL,
      ops          TEXT NOT NULL,
      rationale    TEXT NOT NULL DEFAULT '',
      author_id    TEXT NOT NULL DEFAULT '',
      state        TEXT NOT NULL DEFAULT 'open', -- open | applied | declined
      created_at   TEXT NOT NULL
    );

    -- The Bench: piles the user names, and the scraps on them.
    CREATE TABLE piles (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      color       TEXT NOT NULL DEFAULT '',
      position    INTEGER NOT NULL,
      -- 'picked-up': the one pile LUDYN makes ("picked up by crew"); NULL for the user's own
      system      TEXT,
      created_at  TEXT NOT NULL
    );

    CREATE TABLE scraps (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      pile_id     TEXT NOT NULL REFERENCES piles (id) ON DELETE CASCADE,
      position    INTEGER NOT NULL,
      version     INTEGER NOT NULL,
      origin_kind TEXT NOT NULL,              -- user | dump | member
      origin_ref  TEXT NOT NULL DEFAULT '',   -- intake id and sentences, or the member
      created_at  TEXT NOT NULL,
      -- Parked: folded at the bottom of its own pile; reason and wake date are optional
      parked_at   TEXT,
      park_reason TEXT NOT NULL DEFAULT '',
      wake_at     TEXT,
      -- when its wake date came and the desk line was shown; cleared when it is parked again
      woke_at     TEXT
    );
    CREATE INDEX scraps_by_pile ON scraps (pile_id, position);

    -- Started: one or more scraps made into one quest (or a drawer note), each at its version.
    CREATE TABLE launches (
      id             TEXT PRIMARY KEY,
      project_id     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      quest_id       TEXT,
      drawer_note_id TEXT,
      member_id      TEXT NOT NULL DEFAULT '',
      created_at     TEXT NOT NULL
    );
    CREATE TABLE launch_scraps (
      launch_id      TEXT NOT NULL REFERENCES launches (id) ON DELETE CASCADE,
      scrap_id       TEXT NOT NULL,
      scrap_version  INTEGER NOT NULL,
      PRIMARY KEY (launch_id, scrap_id)
    );

    -- A brain dump: the whole text as it was given, and how it was split.
    CREATE TABLE intakes (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      text        TEXT NOT NULL,
      sentences   TEXT NOT NULL,              -- JSON [{start, end}]
      result      TEXT NOT NULL DEFAULT '[]', -- JSON: where each item went
      created_at  TEXT NOT NULL
    );

    -- Words that mean the same in this project (HP = 血量), used to widen searches.
    CREATE TABLE synonyms (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      words       TEXT NOT NULL               -- JSON [string]
    );

    -- Full-text search over scraps (and later lessons). The text is stored already cut into
    -- pairs of Chinese characters and lower-case words.
    CREATE VIRTUAL TABLE search_index USING fts5 (entity UNINDEXED, entity_id UNINDEXED, project_id UNINDEXED, tokens, tokenize = 'unicode61');
  `,
};
