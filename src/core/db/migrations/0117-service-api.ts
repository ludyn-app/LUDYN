import type { Migration } from '../migrate.ts';

// Service members LUDYN calls through a service's official API; Tripo is the only one. After 0116, which adds the
// column.
//
// service_members.way gets 'api'. Its words are checked by the column, and SQLite cannot change a check, so the column is
// made again beside the old one.
//
// tripo_keys: for which service members the vault keeps a key, so a key whose member is gone (also with its project) can be
// found and removed. No part of a key is here, and service_id refers to nothing on purpose.
export const serviceApi: Migration = {
  version: 117,
  name: 'service-api',
  sql: `
    ALTER TABLE service_members ADD COLUMN way_next TEXT NOT NULL DEFAULT 'own_tool' CHECK (way_next IN ('own_tool', 'by_hand', 'api'));
    UPDATE service_members SET way_next = way;
    ALTER TABLE service_members DROP COLUMN way;
    ALTER TABLE service_members RENAME COLUMN way_next TO way;

    CREATE TABLE tripo_keys (service_id TEXT PRIMARY KEY) STRICT;
  `,
};
