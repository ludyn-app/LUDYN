import type { Migration } from '../migrate.ts';

// The play window's side column says how many characters a member typed ("在「{text}」輸入了 {count} 個字"). The action row
// kept the field but not the count: one column for it, empty for other actions.
export const playActionAmount: Migration = {
  version: 40,
  name: 'play-action-amount',
  sql: `
    ALTER TABLE play_actions ADD COLUMN amount INTEGER;
  `,
};
