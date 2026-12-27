import type { Migration } from '../migrate.ts';

// When an answer was sent back to the member: the line "N answers are ready" counts only the questions sent back
// this time, so a second send never repeats the first one's.
export const designAnswersSent: Migration = {
  version: 31,
  name: 'design-answers-sent',
  sql: `
    ALTER TABLE design_questions ADD COLUMN sent_at TEXT;
  `,
};
