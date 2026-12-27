import type { Migration } from '../migrate.ts';

// The system map, the rest of batch 2: talk and votes on a node, a map's terms, a member's sticky as a suggestion
// until the person adopts it, and the icon card. Stickies members already put up were never adopted, so they
// become suggestions. Talk and votes stay when a node is removed (nodes are only marked removed) and show again
// when it is restored.
export const mapTalkTerms: Migration = {
  version: 72,
  name: 'map-talk-terms',
  sql: `
    ALTER TABLE map_nodes ADD COLUMN suggested INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE map_nodes ADD COLUMN icon TEXT;
    UPDATE map_nodes SET suggested = 1 WHERE kind = 'sticky' AND created_by_kind = 'member';
    CREATE TABLE map_node_talk (
      id           TEXT PRIMARY KEY,
      node_id      TEXT NOT NULL REFERENCES map_nodes (id) ON DELETE CASCADE,
      author_kind  TEXT NOT NULL,
      author_id    TEXT NOT NULL DEFAULT '',
      author_name  TEXT NOT NULL DEFAULT '',
      text         TEXT NOT NULL,
      created_at   TEXT NOT NULL
    );
    CREATE INDEX map_node_talk_node ON map_node_talk (node_id, created_at);
    CREATE TABLE map_node_votes (
      node_id     TEXT NOT NULL REFERENCES map_nodes (id) ON DELETE CASCADE,
      voter_kind  TEXT NOT NULL,
      voter_id    TEXT NOT NULL DEFAULT '',
      vote        TEXT NOT NULL,
      at          TEXT NOT NULL,
      PRIMARY KEY (node_id, voter_kind, voter_id)
    );
    CREATE TABLE map_terms (
      id               TEXT PRIMARY KEY,
      map_id           TEXT NOT NULL REFERENCES system_maps (id) ON DELETE CASCADE,
      word             TEXT NOT NULL,
      meaning          TEXT NOT NULL DEFAULT '',
      created_by_kind  TEXT NOT NULL,
      created_by_id    TEXT NOT NULL DEFAULT '',
      created_at       TEXT NOT NULL,
      removed          INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX map_terms_map ON map_terms (map_id);
  `,
};
