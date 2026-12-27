import type { Migration } from '../migrate.ts';

// The chapter's accepted version when a redraft was not taken: "重新打開" is allowed only while the chapter has not
// changed since, compared by version number (not by time, which can tie).
export const designRedraftDecidedRevision: Migration = {
  version: 33,
  name: 'design-redraft-decided-revision',
  sql: `
    ALTER TABLE design_redrafts ADD COLUMN decided_revision INTEGER;
  `,
};
