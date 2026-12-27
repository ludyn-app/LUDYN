import type { Migration } from '../migrate.ts';

// The system map filled in: a node's kind (a node, a sticky note, a text), the group it is framed in and the board
// under it; an edge's kind (flow, influence) and an influence edge's sign; groups (a titled frame that can be folded
// into one node). Old rows: nodes and flow edges.
export const mapKindsGroups: Migration = {
  version: 46,
  name: 'map-kinds-groups',
  sql: `
    ALTER TABLE map_nodes ADD COLUMN kind TEXT NOT NULL DEFAULT 'node';
    ALTER TABLE map_nodes ADD COLUMN group_id TEXT;
    ALTER TABLE map_nodes ADD COLUMN child_map_id TEXT;
    ALTER TABLE map_edges ADD COLUMN kind TEXT NOT NULL DEFAULT 'flow';
    ALTER TABLE map_edges ADD COLUMN sign TEXT NOT NULL DEFAULT '';
    CREATE TABLE map_groups (
      id          TEXT PRIMARY KEY,
      map_id      TEXT NOT NULL REFERENCES system_maps (id) ON DELETE CASCADE,
      label       TEXT NOT NULL,
      collapsed   INTEGER NOT NULL DEFAULT 0,
      removed     INTEGER NOT NULL DEFAULT 0
    );
  `,
};
