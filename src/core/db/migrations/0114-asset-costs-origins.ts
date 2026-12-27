import type { Migration } from '../migrate.ts';

// What finished work cost, and where accepted files came from.
//
// work_costs: one row per piece of work (a service_calls id, or an asset order's), sent back or not. Amounts are whole
// millionths of the unit, so adding many up stays exact; units are never converted. amount NULL is "not known", which is
// not zero. estimate stays beside the real amount, to show when the work cost more.
// spend_limits: the user's limits for a service member LUDYN can spend with. No row: never asked; NULL: no limit.
// asset_origins: one per accepted piece of work; asset_origin_files: the files it put in the project.
// service_name and quest_title are kept as they were then: both can be removed later, the record stays with the project.
export const assetCostsOrigins: Migration = {
  version: 114,
  name: 'asset-costs-origins',
  sql: `
    CREATE TABLE work_costs (
      work_id    TEXT PRIMARY KEY,
      quest_id   TEXT REFERENCES quests (id) ON DELETE SET NULL,
      service_id TEXT NOT NULL,
      source     TEXT NOT NULL CHECK (source IN ('typed', 'reported', 'estimated', 'unknown')),
      unit       TEXT NOT NULL,
      amount     INTEGER CHECK (amount >= 0),
      estimate   INTEGER CHECK (estimate >= 0),
      at         TEXT NOT NULL,
      CHECK ((source = 'unknown') = (amount IS NULL))
    ) STRICT;
    CREATE INDEX work_costs_by_quest ON work_costs (quest_id);
    CREATE INDEX work_costs_by_service ON work_costs (service_id, at);

    CREATE TABLE spend_limits (
      service_id TEXT PRIMARY KEY REFERENCES service_members (id) ON DELETE CASCADE,
      unit       TEXT NOT NULL,
      each       INTEGER CHECK (each >= 0),
      month      INTEGER CHECK (month >= 0)
    ) STRICT;

    CREATE TABLE asset_origins (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      work_id       TEXT NOT NULL UNIQUE,
      quest_id      TEXT REFERENCES quests (id) ON DELETE SET NULL,
      quest_title   TEXT NOT NULL,
      service_name  TEXT NOT NULL,
      received      TEXT NOT NULL CHECK (received IN ('folder', 'service')),
      tool          TEXT NOT NULL,
      model_version TEXT NOT NULL,
      job_id        TEXT NOT NULL,
      plan          TEXT NOT NULL CHECK (plan IN ('free', 'paid', 'unknown')),
      license       TEXT NOT NULL,
      license_note  TEXT NOT NULL,
      terms_url     TEXT NOT NULL,
      terms_on      TEXT,
      by_ai         TEXT NOT NULL CHECK (by_ai IN ('yes', 'no', 'unknown')),
      -- the pictures it was made after: [{ name, license, licenseNote, author, url }] (JSON)
      pictures      TEXT NOT NULL,
      accepted_at   TEXT NOT NULL
    ) STRICT;
    CREATE INDEX asset_origins_by_project ON asset_origins (project_id, accepted_at);

    CREATE TABLE asset_origin_files (
      origin_id TEXT NOT NULL REFERENCES asset_origins (id) ON DELETE CASCADE,
      path      TEXT NOT NULL,
      sha256    TEXT NOT NULL,
      size      INTEGER NOT NULL,
      PRIMARY KEY (origin_id, path)
    ) STRICT;
  `,
};
