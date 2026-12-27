import type { Migration } from '../migrate.ts';

// Public data on released games. Only adds tables. Reads are only added, never overwritten: a refresh is
// a new read. Only the fields LUDYN shows are kept.

export const market: Migration = {
  version: 109,
  name: 'market',
  sql: `
    CREATE TABLE market_games (
      id            TEXT PRIMARY KEY,
      wikidata_id   TEXT UNIQUE,                 -- 'Q123'
      steam_app_id  TEXT,
      name          TEXT NOT NULL,
      name_en       TEXT,
      asked_as      TEXT NOT NULL DEFAULT '',    -- the title typed when it was picked
      matched_by    TEXT NOT NULL CHECK (matched_by IN ('source', 'user')),  -- who tied it to its Steam number
      created_at    TEXT NOT NULL
    ) STRICT;
    CREATE INDEX market_games_steam ON market_games (steam_app_id);

    CREATE TABLE market_reads (
      cite          TEXT PRIMARY KEY,            -- the footnote: 'm' and seven letters or digits
      game_id       TEXT NOT NULL REFERENCES market_games (id) ON DELETE CASCADE,
      source        TEXT NOT NULL CHECK (source IN ('wikidata', 'cheapshark')),
      read_at       TEXT NOT NULL,
      url           TEXT NOT NULL,
      revision      TEXT,                        -- Wikidata: the version of the page that was read
      member_id     TEXT,                        -- NULL: the user
      member_name   TEXT
    ) STRICT;
    CREATE INDEX market_reads_game ON market_reads (game_id, source, read_at);

    CREATE TABLE market_values (
      cite          TEXT NOT NULL REFERENCES market_reads (cite) ON DELETE CASCADE,
      field         TEXT NOT NULL,
      position      INTEGER NOT NULL,
      value         TEXT,                        -- NULL: the source has no such value
      value_en      TEXT,
      raw_field     TEXT NOT NULL,
      raw           TEXT NOT NULL,
      PRIMARY KEY (cite, field, position)
    ) STRICT;

    CREATE TABLE market_names (
      wikidata_id   TEXT PRIMARY KEY,            -- a genre, platform, company or play mode
      name          TEXT NOT NULL,
      name_en       TEXT,
      read_at       TEXT NOT NULL
    ) STRICT;

    CREATE TABLE market_notes (
      cite          TEXT PRIMARY KEY,            -- the footnote: 'h' and seven letters or digits
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      game          TEXT NOT NULL,
      field         TEXT NOT NULL,
      value         TEXT NOT NULL,
      url           TEXT NOT NULL DEFAULT '',
      place         TEXT NOT NULL DEFAULT '',    -- where on the page, or how the user knows
      member_id     TEXT,                        -- NULL: the user
      member_name   TEXT,
      created_at    TEXT NOT NULL,
      seen_at       TEXT                         -- the user looked at a member's number
    ) STRICT;

    CREATE TABLE market_pauses (
      source        TEXT PRIMARY KEY CHECK (source IN ('wikidata', 'cheapshark')),
      until         TEXT NOT NULL,
      why           TEXT NOT NULL CHECK (why IN ('slow_down', 'hourly'))
    ) STRICT;
  `,
};
