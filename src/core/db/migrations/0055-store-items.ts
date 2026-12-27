import type { Migration } from '../migrate.ts';

// Store preparation, batch 1: each project's state of each checklist item, set only by the user (標成好了 / 改回草稿). An
// item with no row is 還沒.
export const storeItems: Migration = {
  version: 55,
  name: 'store-items',
  sql: `
    CREATE TABLE store_items (
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      item_id     TEXT NOT NULL,
      state       TEXT NOT NULL CHECK (state IN ('draft', 'done')),
      updated_at  TEXT NOT NULL,
      PRIMARY KEY (project_id, item_id)
    );
  `,
};
