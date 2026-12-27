import type { Migration } from '../migrate.ts';

// The earlier folder's files LUDYN gave front matter, after a first confirmation was switched to another folder: kept
// until the user dismisses it, so a 500 the screen did not show does not lose it. JSON { folder, frontMatterAdded:
// [file] }, or NULL.
export const designEarlierFolder: Migration = {
  version: 32,
  name: 'design-earlier-folder',
  sql: `
    ALTER TABLE design_docs ADD COLUMN earlier_folder TEXT;
  `,
};
