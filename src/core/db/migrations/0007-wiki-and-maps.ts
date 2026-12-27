import type { Migration } from '../migrate.ts';

// The system maps on the Shelf. Text of every version is in `revisions`, like lessons:
//   entity 'wiki_block'  body {kind, content, sources}
//   entity 'wiki_page'   body {titleZh, titleEn, topicId, blockIds}   (title and block order)
export const wikiAndMaps: Migration = {
  version: 7,
  name: 'wiki-and-maps',
  sql: `
    CREATE TABLE wiki_pages (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      position     REAL NOT NULL,
      version      INTEGER NOT NULL,
      author_kind  TEXT NOT NULL,             -- user | member: who made the page
      author_id    TEXT NOT NULL DEFAULT '',
      created_at   TEXT NOT NULL,
      removed_at   TEXT                      -- only the user removes a page
    );
    CREATE INDEX wiki_pages_by_project ON wiki_pages (project_id, position);

    CREATE TABLE wiki_blocks (
      id                TEXT PRIMARY KEY,
      page_id           TEXT NOT NULL REFERENCES wiki_pages (id) ON DELETE CASCADE,
      version           INTEGER NOT NULL,
      last_author_kind  TEXT NOT NULL,        -- user | member
      last_author_id    TEXT NOT NULL DEFAULT '',
      created_by_kind   TEXT NOT NULL,
      -- ok | changed (出處已變動) | missing (出處遺失) | none (無出處)
      sources_state     TEXT NOT NULL DEFAULT 'none',
      created_at        TEXT NOT NULL,
      removed_at        TEXT
    );
    CREATE INDEX wiki_blocks_by_page ON wiki_blocks (page_id);

    -- System maps (結構圖): nodes and edges are data members may change; positions are the user's.
    CREATE TABLE system_maps (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      version     INTEGER NOT NULL,
      created_at  TEXT NOT NULL,
      removed_at  TEXT
    );
    CREATE TABLE map_nodes (
      id               TEXT PRIMARY KEY,
      map_id           TEXT NOT NULL REFERENCES system_maps (id) ON DELETE CASCADE,
      label            TEXT NOT NULL,
      tag              TEXT NOT NULL DEFAULT '',
      topic_id         TEXT,
      paths            TEXT NOT NULL DEFAULT '[]',
      note             TEXT NOT NULL DEFAULT '',
      pinned           INTEGER NOT NULL DEFAULT 0,
      x                REAL,
      y                REAL,
      created_by_kind  TEXT NOT NULL,
      created_by_id    TEXT NOT NULL DEFAULT '',
      changed_by_member_at TEXT,             -- for the 24-hour glow
      removed          INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE map_edges (
      id               TEXT PRIMARY KEY,
      map_id           TEXT NOT NULL REFERENCES system_maps (id) ON DELETE CASCADE,
      from_id          TEXT NOT NULL,
      to_id            TEXT NOT NULL,
      label            TEXT NOT NULL DEFAULT '',
      tag              TEXT NOT NULL DEFAULT '',
      created_by_kind  TEXT NOT NULL,
      created_by_id    TEXT NOT NULL DEFAULT '',
      changed_by_member_at TEXT,
      removed          INTEGER NOT NULL DEFAULT 0
    );
    -- "Changes to this map": one row per change, with what undoes it.
    CREATE TABLE map_changes (
      id           TEXT PRIMARY KEY,
      map_id       TEXT NOT NULL REFERENCES system_maps (id) ON DELETE CASCADE,
      version      INTEGER NOT NULL,
      author_kind  TEXT NOT NULL,
      author_id    TEXT NOT NULL DEFAULT '',
      ops          TEXT NOT NULL,
      undo         TEXT NOT NULL,
      why          TEXT NOT NULL DEFAULT '',
      at           TEXT NOT NULL,
      reverted_at  TEXT
    );
    CREATE INDEX map_changes_by_map ON map_changes (map_id, version);

    -- The lesson map's places (心得地圖): islands by topic, houses by lesson. Kept so that
    -- opening the map again puts everything where it was.
    CREATE TABLE lesson_map_places (
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      kind        TEXT NOT NULL,              -- island | house
      key         TEXT NOT NULL,              -- topic id ('' = the sea), or lesson id
      x           REAL NOT NULL,
      y           REAL NOT NULL,
      PRIMARY KEY (project_id, kind, key)
    );
  `,
};
