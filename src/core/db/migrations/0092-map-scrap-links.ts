import type { Migration } from '../migrate.ts';

// A whiteboard node's scrap link: who made the link, so a member taking away a link the person made becomes a proposal,
// and a member's links count towards the 50 things members may add to one whiteboard. scrap_id itself came with 0090.
// NOTE: the phone branch has a 0092 of its own; whichever lands second takes the next number.
export const mapScrapLinks: Migration = {
  version: 92,
  name: 'map-scrap-links',
  sql: `
    ALTER TABLE map_nodes ADD COLUMN scrap_by_kind TEXT;
    UPDATE map_nodes SET scrap_by_kind = 'user' WHERE scrap_id IS NOT NULL;
  `,
};
