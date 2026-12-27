import type { Migration } from '../migrate.ts';

// A quest on a branch of its own: which branch, and the working folder beside the project.
export const questBranches: Migration = {
  version: 62,
  name: 'quest-branches',
  sql: `
    CREATE TABLE quest_branches (
      quest_id   TEXT PRIMARY KEY REFERENCES quests (id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      branch     TEXT NOT NULL,
      worktree   TEXT NOT NULL,
      -- where in the worktree the project is ('' for its top)
      inside     TEXT NOT NULL,
      base       TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX quest_branches_by_project ON quest_branches (project_id);
  `,
};
