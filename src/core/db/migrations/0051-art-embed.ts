import type { Migration } from '../migrate.ts';

// Art references, second version, batch 3: a link to a Sketchfab work is shown with Sketchfab's own embed viewer; this
// is the work's ID (src/core/art/art.ts).
export const artEmbed: Migration = {
  version: 51,
  name: 'art-embed',
  sql: `
    ALTER TABLE art_refs ADD COLUMN embed_uid TEXT;
  `,
};
