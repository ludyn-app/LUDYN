import type { Migration } from '../migrate.ts';

// "本輪讀過" on what a member makes in a turn that read external sites in the play window: a skill card proposal, a note
// dropped in the drawer, a lesson put on the shelf keep the sites read, as a JSON array of origins in the order first
// read, when they were made. Rows made before: none.
export const readSites: Migration = {
  version: 38,
  name: 'read-sites',
  sql: `
    ALTER TABLE skill_proposals ADD COLUMN read_sites TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE drawer_notes ADD COLUMN read_sites TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE lessons ADD COLUMN read_sites TEXT NOT NULL DEFAULT '[]';
  `,
};
