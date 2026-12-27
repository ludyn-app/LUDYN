import type { Migration } from '../migrate.ts';

// Lessons get more fields. The title, kind, situation, trigger and reach are part of a lesson's text, so they live in
// each version's body in `revisions`; a version written before them is read with the upgrade's defaults (unsorted, its
// title from the claim, this project only), and its stored text is not rewritten. What is not versioned is here: the
// project it was written in, kept when it later reaches other projects. The project's fingerprint comes with the
// studio shelf.
export const lessonFields: Migration = {
  version: 95,
  name: 'lesson-fields',
  // It rewrites every lesson row the user has (the origin columns): the database is copied first (studio-before-95).
  backup: true,
  sql: `
    ALTER TABLE lessons ADD COLUMN origin_project_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE lessons ADD COLUMN origin_name TEXT NOT NULL DEFAULT '';
    UPDATE lessons SET origin_project_id = project_id, origin_name = COALESCE((SELECT name FROM projects WHERE projects.id = lessons.project_id), '');
  `,
};
