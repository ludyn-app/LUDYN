import type { Migration } from '../migrate.ts';

// Archived projects. A project's engine as recognised in its folder, or as the user chose it, and the first commit of
// its git (the folder's fingerprint, with its path). In lesson_uses, what came of a quest as it stood when the project
// was archived: the quest is gone once the project is, so a restored lesson's result is read from these. Only adds
// columns: nothing the user has is changed.
export const projectArchive: Migration = {
  version: 99,
  name: 'project-archive',
  sql: `
    ALTER TABLE projects ADD COLUMN engine TEXT NOT NULL DEFAULT '';
    -- 1 once the user chose the engine: what the folder says is no longer looked at
    ALTER TABLE projects ADD COLUMN engine_chosen INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE projects ADD COLUMN first_commit TEXT NOT NULL DEFAULT '';
    -- the whole quest, its title, accepted | sent-back | open, and the boss's reason when sent back
    ALTER TABLE lesson_uses ADD COLUMN kept_quest TEXT;
    ALTER TABLE lesson_uses ADD COLUMN kept_title TEXT;
    ALTER TABLE lesson_uses ADD COLUMN kept_outcome TEXT;
    ALTER TABLE lesson_uses ADD COLUMN kept_reason TEXT;
  `,
};
