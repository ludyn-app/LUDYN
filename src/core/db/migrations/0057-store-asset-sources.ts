import type { Migration } from '../migrate.ts';

// Store preparation, batch 3: the source the user filled in for one of the project's asset files (補出處), with the same
// four fields as an art reference's source.
export const storeAssetSources: Migration = {
  version: 57,
  name: 'store-asset-sources',
  sql: `
    CREATE TABLE store_asset_sources (
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      path        TEXT NOT NULL,
      url         TEXT NOT NULL DEFAULT '',
      site        TEXT NOT NULL DEFAULT '',
      author      TEXT NOT NULL DEFAULT '',
      license     TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL,
      PRIMARY KEY (project_id, path)
    );
  `,
};
