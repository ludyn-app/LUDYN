import type { Migration } from '../migrate.ts';

// Who changed which file: the files a member's turn touched ('turn'), and the user's own answers ('user'). Marks of a
// file that is no longer changed are removed when the groups are read.
export const memberFileMarks: Migration = {
  version: 45,
  name: 'member-file-marks',
  sql: `
    CREATE TABLE member_file_marks (
      id            INTEGER PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      member_id     TEXT NOT NULL,
      path          TEXT NOT NULL,
      source        TEXT NOT NULL CHECK (source IN ('turn', 'user')),
      at            TEXT NOT NULL
    ) STRICT;
    CREATE INDEX member_file_marks_project ON member_file_marks (project_id, path);
  `,
};
