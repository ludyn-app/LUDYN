import type { Migration } from '../migrate.ts';

// Art references, first version, part 2: a 3D reference keeps one saved angle, a PNG in the art-reference
// folder (relative to it), shown on its card; NULL until one is saved.
export const artRefAngle: Migration = {
  version: 43,
  name: 'art-ref-angle',
  sql: `
    ALTER TABLE art_refs ADD COLUMN angle_file TEXT;
  `,
};
