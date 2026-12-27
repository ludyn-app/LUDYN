import type { Migration } from '../migrate.ts';

// The system map, batch 2: a node's shape (a box, a rounded pill, a diamond) and how far an edge bends from the
// straight line between its ends. Both are how the person shows the map. Old rows: boxes, straight edges.
export const mapShapesBends: Migration = {
  version: 70,
  name: 'map-shapes-bends',
  sql: `
    ALTER TABLE map_nodes ADD COLUMN shape TEXT NOT NULL DEFAULT 'box';
    ALTER TABLE map_edges ADD COLUMN bend INTEGER NOT NULL DEFAULT 0;
  `,
};
