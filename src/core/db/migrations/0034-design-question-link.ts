import type { Migration } from '../migrate.ts';

// The start link a "built differently" item is about: a second "differs" on the same link updates the open item
// instead of adding another. NULL for other questions.
export const designQuestionLink: Migration = {
  version: 34,
  name: 'design-question-link',
  sql: `
    ALTER TABLE design_questions ADD COLUMN link_id TEXT;
  `,
};
