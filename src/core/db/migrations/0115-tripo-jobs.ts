import type { Migration } from '../migrate.ts';

// Orders sent to Tripo, so that LUDYN closed in the middle goes on asking about the same job and never sends it
// again.
// state: preparing (nothing sent that costs) -> sending (written before the request goes) -> waiting (Tripo's
// job ID is known) -> saving (done, files being downloaded) -> done | failed. unsure: sent, and no clear answer came.
// why: a word of LUDYN's own. No key, no address of a file and no words of Tripo's are ever kept here.
export const tripoJobs: Migration = {
  version: 115,
  name: 'tripo-jobs',
  sql: `
    CREATE TABLE tripo_jobs (
      work_id    TEXT PRIMARY KEY,
      service_id TEXT NOT NULL REFERENCES service_members (id) ON DELETE CASCADE,
      quest_id   TEXT REFERENCES quests (id) ON DELETE SET NULL,
      state      TEXT NOT NULL CHECK (state IN ('preparing', 'sending', 'unsure', 'waiting', 'saving', 'done', 'failed')),
      task_id    TEXT,
      why        TEXT,
      progress   INTEGER,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      sent_at    TEXT
    ) STRICT;
    CREATE INDEX tripo_jobs_by_service ON tripo_jobs (service_id, created_at);
  `,
};
