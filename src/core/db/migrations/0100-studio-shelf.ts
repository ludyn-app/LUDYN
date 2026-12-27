import type { Migration } from '../migrate.ts';

// The studio shelf: lessons that reach other projects, as the user placed them, kept apart from any project so that
// removing or deleting the project they came from leaves them. Only new tables: nothing the user has is rewritten.
//
// studio_lessons: snapshot is the lesson as placed (claim, detail, fields, anchors, sources with file and commit
// sources turned into "the origin's path@commit" and the quoted text). snapshot_version is the original's version the
// snapshot was taken from; decided_version the original's latest version the user decided on (follow or not): an
// original newer than that shows "原專案改過了". source_lesson_id is emptied when the origin project is deleted with what it
// learned. studio_doubts: a member's doubt is the project's: the lesson stops reaching that project only.
export const studioShelf: Migration = {
  version: 100,
  name: 'studio-shelf',
  sql: `
    CREATE TABLE studio_lessons (
      id                 TEXT PRIMARY KEY,
      source_lesson_id   TEXT NOT NULL DEFAULT '',
      origin_project_id  TEXT NOT NULL,
      origin_name        TEXT NOT NULL,
      origin_removed     INTEGER NOT NULL DEFAULT 0,
      reach              TEXT NOT NULL CHECK (reach IN ('engine', 'all')),
      engine             TEXT NOT NULL DEFAULT '',
      snapshot           TEXT NOT NULL,
      snapshot_version   INTEGER NOT NULL,
      decided_version    INTEGER NOT NULL,
      state              TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'retired')),
      placed_at          TEXT NOT NULL
    );
    CREATE INDEX studio_lessons_by_source ON studio_lessons (source_lesson_id);
    CREATE INDEX studio_lessons_by_origin ON studio_lessons (origin_project_id);
    CREATE TABLE studio_doubts (
      id                 TEXT PRIMARY KEY,
      studio_lesson_id   TEXT NOT NULL REFERENCES studio_lessons (id) ON DELETE CASCADE,
      project_id         TEXT NOT NULL,
      member_id          TEXT NOT NULL,
      reason             TEXT NOT NULL,
      at                 TEXT NOT NULL
    );
    CREATE INDEX studio_doubts_by_lesson ON studio_doubts (studio_lesson_id, project_id);
  `,
};
