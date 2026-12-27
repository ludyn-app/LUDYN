import type { Migration } from '../migrate.ts';

// The whiteboard page. A map's node may be a reference card (it only points at its art reference: ref_id, and src_text,
// the source kept for when the reference is deleted) or a napkin card (napkin_id); a node may link to a scrap of the
// Bench (scrap_id, second batch). A napkin made on the whiteboard page takes no pictures of its own (no_pictures). The
// art board used last is remembered per project too, so a file dropped on a whiteboard lands in that project.
export const whiteboardPage: Migration = {
  version: 90,
  name: 'whiteboard-page',
  sql: `
    ALTER TABLE map_nodes ADD COLUMN ref_id TEXT;
    ALTER TABLE map_nodes ADD COLUMN src_text TEXT NOT NULL DEFAULT '';
    ALTER TABLE map_nodes ADD COLUMN napkin_id TEXT;
    ALTER TABLE map_nodes ADD COLUMN scrap_id TEXT;
    ALTER TABLE napkins ADD COLUMN no_pictures INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE art_last_used_by_project (
      project_id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL,
      used_at TEXT NOT NULL
    );
  `,
};
