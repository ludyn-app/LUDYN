import type { Migration } from '../migrate.ts';

// LUDYN is open source: no license keys, no trial. What was kept about them goes, and its place in the file is written
// over. The copy made before the upgrade does not carry it either (NOT_COPIED_TABLES).
export const noLicense: Migration = {
  version: 124,
  name: 'no-license',
  sql: `
    PRAGMA secure_delete = ON;
    DROP TABLE license;
    PRAGMA secure_delete = OFF;
  `,
};
