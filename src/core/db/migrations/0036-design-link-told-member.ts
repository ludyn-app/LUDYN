import type { Migration } from '../migrate.ts';

// The members told about a link's chapter version (a JSON list): "told already" is kept per member and version, so
// after the quest passes to another member, the new holder can be told about the same version once.
export const designLinkToldMember: Migration = {
  version: 36,
  name: 'design-link-told-member',
  sql: `
    ALTER TABLE design_links ADD COLUMN told_member_id TEXT;
  `,
};
