import type { Migration } from '../migrate.ts';

// Vectors for meaning-based search and the knowledge graph. The sqlite-vec index is a virtual
// table made at run time, when the extension loads; the raw vectors here are the copy for
// whole-table work.
export const embeddingsAndGraph: Migration = {
  version: 10,
  name: 'embeddings-and-graph',
  sql: `
    CREATE TABLE embeddings (
      id          INTEGER PRIMARY KEY,           -- the rowid the sqlite-vec index uses too
      entity      TEXT NOT NULL,
      entity_id   TEXT NOT NULL,
      project_id  TEXT NOT NULL,
      chunk       INTEGER NOT NULL,
      text        TEXT NOT NULL,                 -- the chunk, so a new model can embed it again
      text_hash   TEXT NOT NULL,
      space       TEXT NOT NULL,                 -- model | quantization | dimensions | how the vector is taken
      vector      BLOB NOT NULL                  -- float32, L2-normalized
    );
    CREATE INDEX embeddings_by_entity ON embeddings (entity, entity_id);
    CREATE INDEX embeddings_by_project ON embeddings (project_id, entity);

    -- What still needs a vector: the text to embed, kept until the worker gets to it.
    CREATE TABLE embedding_queue (
      entity      TEXT NOT NULL,
      entity_id   TEXT NOT NULL,
      project_id  TEXT NOT NULL,
      text        TEXT NOT NULL,
      text_hash   TEXT NOT NULL,
      queued_at   TEXT NOT NULL,
      PRIMARY KEY (entity, entity_id)
    );

    -- Knowledge a member pulled while holding a quest ("used in work").
    CREATE TABLE knowledge_uses (
      quest_id    TEXT NOT NULL,
      project_id  TEXT NOT NULL,
      entity      TEXT NOT NULL,
      entity_id   TEXT NOT NULL,
      at          TEXT NOT NULL,
      PRIMARY KEY (quest_id, entity, entity_id)
    );

    -- Where each node of the knowledge graph sits, once laid out.
    CREATE TABLE graph_positions (
      project_id  TEXT NOT NULL,
      node_id     TEXT NOT NULL,                 -- "<kind>:<id>"
      x           REAL NOT NULL,
      y           REAL NOT NULL,
      z           REAL NOT NULL,
      PRIMARY KEY (project_id, node_id)
    );
  `,
};
