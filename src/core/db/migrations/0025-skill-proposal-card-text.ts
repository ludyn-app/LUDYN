import type { Migration } from '../migrate.ts';

// A proposal's card text has the same name inside as in the member tool's parameter (card_text), per the 38th review
// round. A new step rather than an edit of 24, so a profile that already ran 24 follows along.
export const skillProposalCardText: Migration = {
  version: 25,
  name: 'skill-proposal-card-text',
  sql: `
    ALTER TABLE skill_proposals RENAME COLUMN body TO card_text;
  `,
};
