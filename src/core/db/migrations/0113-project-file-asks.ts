import type { Migration } from '../migrate.ts';

// LUDYN's files in a project, asked again when they change.
//
// asked_digest: which contents the user was last asked about, agreed to or not; '' for an answer from before this. Files
// that differ from it are shown on the card again, with what changed.
// made_folder: LUDYN made the folder the file is in, so removing the file removes the folder too once it is empty.
export const projectFileAsks: Migration = {
  version: 113,
  name: 'project-file-asks',
  sql: `
    ALTER TABLE project_file_consents ADD COLUMN asked_digest TEXT NOT NULL DEFAULT '';
    ALTER TABLE project_files ADD COLUMN made_folder INTEGER NOT NULL DEFAULT 0;
  `,
};
