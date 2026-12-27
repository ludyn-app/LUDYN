import type { Migration } from '../migrate.ts';

// Number simulation. Only new tables, and columns that may be empty on quest_estimates: nothing the user has is
// rewritten. Like the estimates (0101) none of it is kept in a removed project's archive: what is carried on is the
// lesson made from a gap.
//
// number_goals: what the user wants a number to be; low and high, either may be empty, are what is still fine. Only the
// user writes here. removed_at: taken away by the user, and can be brought back.
// simulations: one file of one project ('' for LUDYN's own example); goals maps its outputs to goals.
// simulation_sources: a file's text as it was when it ran, by its hash, so any run can be played again.
// simulation_runs: one run with everything that decides its numbers. result is the summary (definition.ts, summary.ts),
// result_hash of every run's outputs at nine significant digits.
// quest_simulations: the runs a turn-in carried, on the stamp it left; run_id empty: one was expected and none came (kept
// then, so a turn-in from before this migration never says so).
// quest_estimates: run_id, output_key, low and high when the estimate is a simulation's; goal_id the goal it answers.
export const simulations: Migration = {
  version: 107,
  name: 'simulations',
  sql: `
    CREATE TABLE number_goals (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      value       REAL NOT NULL,
      low         REAL,
      high        REAL,
      unit        TEXT NOT NULL,
      chapter_id  TEXT,
      chapter_title TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      removed_at  TEXT
    );
    CREATE INDEX number_goals_by_project ON number_goals (project_id, created_at);
    CREATE TABLE simulations (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      script_key  TEXT NOT NULL,
      script_path TEXT NOT NULL,
      name        TEXT NOT NULL,
      goals       TEXT NOT NULL DEFAULT '{}',
      created_at  TEXT NOT NULL,
      UNIQUE (project_id, script_key)
    );
    CREATE TABLE simulation_sources (
      hash        TEXT PRIMARY KEY,
      text        TEXT NOT NULL
    );
    CREATE TABLE simulation_runs (
      id             TEXT PRIMARY KEY,
      project_id     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
      simulation_id  TEXT NOT NULL REFERENCES simulations (id) ON DELETE CASCADE,
      source_hash    TEXT NOT NULL REFERENCES simulation_sources (hash),
      change         TEXT NOT NULL,
      definition     TEXT,
      seed           INTEGER NOT NULL,
      runs           INTEGER NOT NULL,
      rng_version    INTEGER NOT NULL,
      engine         TEXT NOT NULL,
      goals          TEXT NOT NULL DEFAULT '{}',
      result         TEXT,
      result_hash    TEXT,
      problem        TEXT,
      from_run_id    TEXT,
      by_kind        TEXT NOT NULL CHECK (by_kind IN ('member', 'boss')),
      by_id          TEXT NOT NULL,
      chart          TEXT,
      ms             INTEGER NOT NULL,
      at             TEXT NOT NULL
    );
    CREATE INDEX simulation_runs_by_simulation ON simulation_runs (simulation_id, at);
    CREATE TABLE quest_simulations (
      quest_id       TEXT NOT NULL REFERENCES quests (id) ON DELETE CASCADE,
      stamp_sequence INTEGER NOT NULL,
      run_id         TEXT REFERENCES simulation_runs (id) ON DELETE CASCADE
    );
    CREATE INDEX quest_simulations_by_quest ON quest_simulations (quest_id, stamp_sequence);
    ALTER TABLE quest_estimates ADD COLUMN run_id TEXT;
    ALTER TABLE quest_estimates ADD COLUMN output_key TEXT;
    ALTER TABLE quest_estimates ADD COLUMN goal_id TEXT;
    ALTER TABLE quest_estimates ADD COLUMN low REAL;
    ALTER TABLE quest_estimates ADD COLUMN high REAL;
  `,
};
