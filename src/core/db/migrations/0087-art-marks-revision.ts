import type { Migration } from '../migrate.ts';

// Art references, fourth version, part one: a picture's marks carry a revision, so a save from an older copy of the
// list (a second window, a late request) is refused instead of writing over newer marks. The marks deleted from a
// picture are remembered (their number and shape) so a number already given is never given to another mark, while
// undoing a delete still brings it back.
export const artMarksRevision: Migration = {
  version: 87,
  name: 'art-marks-revision',
  sql: `
    ALTER TABLE art_refs ADD COLUMN marks_revision INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE art_refs ADD COLUMN marks_gone TEXT NOT NULL DEFAULT '[]';
  `,
};
