import type { Migration } from '../migrate.ts';

// License keys and the trial: one row. Kept in the profile only (the trial is recorded here and nowhere else).
// last_seen_at keeps the clock from going back for the trial and the 7 days.
export const license: Migration = {
  version: 22,
  name: 'license',
  sql: `
    CREATE TABLE license (
      singleton        INTEGER PRIMARY KEY CHECK (singleton = 1),
      key_text         TEXT,
      license_id       TEXT,
      seats            INTEGER,
      activated_at     TEXT,
      slip             TEXT,                 -- the activation slip the server signed, as JSON
      register_by      TEXT,                 -- a key not registered yet: the last day to do it
      trial_started_at TEXT,
      last_seen_at     TEXT
    );
  `,
};
