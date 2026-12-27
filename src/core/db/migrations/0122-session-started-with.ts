import type { Migration } from '../migrate.ts';

// The model and effort a session was started with: the settings may change while it runs, and the member's head then
// says what the next start uses. Only added; a session from before has NULL, which means not known, and nothing is said
// of it.
export const sessionStartedWith: Migration = {
  version: 122,
  name: 'session-started-with',
  sql: `
    ALTER TABLE sessions ADD COLUMN started_model TEXT;
    ALTER TABLE sessions ADD COLUMN started_effort TEXT;
  `,
};
