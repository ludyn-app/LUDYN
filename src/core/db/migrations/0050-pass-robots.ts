import type { Migration } from '../migrate.ts';

// robots.txt on a window pass: what each site's robots.txt said for the asking member's CLI, and when it was read, as
// JSON (src/core/play/robots.ts).
export const passRobots: Migration = {
  version: 50,
  name: 'pass-robots',
  sql: `
    ALTER TABLE window_passes ADD COLUMN robots TEXT NOT NULL DEFAULT '[]';
  `,
};
