import type { Migration } from '../migrate.ts';

// Cast presets: a custom role carries the same fields as a preset. One made by "adjust" without "save as my preset" is
// not listed (listed = 0); the member that uses it still points at it.
export const cast: Migration = {
  version: 15,
  name: 'cast',
  sql: `
    ALTER TABLE custom_roles ADD COLUMN member_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE custom_roles ADD COLUMN personality TEXT NOT NULL DEFAULT '';
    ALTER TABLE custom_roles ADD COLUMN scope TEXT NOT NULL DEFAULT '';
    ALTER TABLE custom_roles ADD COLUMN delivery TEXT NOT NULL DEFAULT '';
    ALTER TABLE custom_roles ADD COLUMN ludyn_use TEXT NOT NULL DEFAULT '';
    -- [{ "name": ..., "purpose": ... }] as JSON
    ALTER TABLE custom_roles ADD COLUMN skills TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE custom_roles ADD COLUMN suggested_cli TEXT NOT NULL DEFAULT '';
    ALTER TABLE custom_roles ADD COLUMN suggested_model TEXT NOT NULL DEFAULT '';
    ALTER TABLE custom_roles ADD COLUMN suggested_effort TEXT NOT NULL DEFAULT '';
    -- the preset it was adjusted from, or '' for one written from scratch
    ALTER TABLE custom_roles ADD COLUMN based_on TEXT NOT NULL DEFAULT '';
    ALTER TABLE custom_roles ADD COLUMN listed INTEGER NOT NULL DEFAULT 1;
  `,
};
