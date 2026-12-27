import type { Migration } from '../migrate.ts';

// "擱著" is "set aside" in English now, and "拿回來" "take back". The columns named after the
// old word are renamed; migration 3 stays as it shipped.
export const setAside: Migration = {
  version: 6,
  name: 'set-aside',
  sql: `
    ALTER TABLE scraps RENAME COLUMN parked_at TO aside_at;
    ALTER TABLE scraps RENAME COLUMN park_reason TO aside_reason;
  `,
};
